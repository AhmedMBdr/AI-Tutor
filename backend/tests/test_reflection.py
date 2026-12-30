from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.api.system import get_provider_registry, get_settings_store
from app.config import SettingsStore
from app.main import app
from app.models.session import SessionHandoffMeta
from app.models.settings import AppSettings
from app.prep.token_budget import estimate_tokens
from app.providers.base import LLMProvider, LLMRequest, LLMResponse, LLMStreamChunk
from app.providers.errors import ProviderUnavailableError
from app.providers.registry import ProviderRegistry
from app.reflection.models import (
    ReflectSessionRequest,
    ReflectionFeedbackAnswer,
    SubmitReflectionFeedbackRequest,
)
from app.reflection.reflector import (
    MAX_LEARNING_PROFILE_TOKENS,
    fold_reflection_feedback,
    reflect_session,
)
from app.vault.manager import VaultManager
from app.vault.models import LectureIndex, ObjectiveChunk, ObjectiveSummary
from app.vault.parser_utils import dump_frontmatter, parse_frontmatter_tolerant


class _FakeReflectionLLM(LLMProvider):
    def __init__(
        self,
        outcomes: list[dict | str | Exception],
        *,
        provider_id: str = "local_llama",
    ) -> None:
        self._outcomes = list(outcomes)
        self._provider_id = provider_id
        self.calls: list[LLMRequest] = []

    @property
    def provider_id(self) -> str:
        return self._provider_id

    async def complete(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> LLMResponse:
        self.calls.append(request)
        outcome = self._outcomes[min(len(self.calls) - 1, len(self._outcomes) - 1)]
        if isinstance(outcome, Exception):
            raise outcome
        text = outcome if isinstance(outcome, str) else json.dumps(outcome)
        return LLMResponse(text=text, completion_tokens=128, model="fake-reflect")

    def stream(
        self, request: LLMRequest, cancel_event: asyncio.Event | None = None
    ) -> AsyncIterator[LLMStreamChunk]:
        raise NotImplementedError


def _seed_vault(tmp_path: Path, *, initial_profile: str = "") -> tuple[VaultManager, SettingsStore]:
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    vault = VaultManager(vault_dir)
    vault.ensure_structure()

    obj1 = ObjectiveChunk(
        number=1,
        slug="paging-basics",
        title="Paging & Address Translation",
        source_pages=[1, 2],
        concepts_md="Virtual memory maps virtual pages to physical frames via the page table.",
        code_and_equations=["physical_addr = (frame << offset_bits) | offset"],
        diagram_refs=[],
        visual_sequence=["Draw virtual address split.", "Trace page table lookup."],
        quiz_prompt="How many offset bits for a 4KB page?",
        quiz_rubric=["12 bits"],
        token_count=estimate_tokens("Virtual memory maps virtual pages to physical frames."),
    )
    index = LectureIndex(
        slug="os-paging",
        title="Operating Systems: Paging",
        source_filename="os-paging.pdf",
        source_hash="sha256:test",
        created_at="2026-12-30T00:00:00Z",
        updated_at="2026-12-30T00:00:00Z",
        objectives=[
            ObjectiveSummary(
                number=1,
                slug=obj1.slug,
                filename="obj-01-paging-basics.md",
                title=obj1.title,
                token_count=obj1.token_count,
                source_pages=[1, 2],
            )
        ],
    )
    vault.write_lecture(index, [obj1])
    if initial_profile:
        vault.write_learning_profile(initial_profile)

    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault_dir), default_language="en"))
    return vault, store


def _seed_handoff(vault: VaultManager, session_id: str, filename: str) -> SessionHandoffMeta:
    meta = SessionHandoffMeta(
        session_id=session_id,
        lecture_slug="os-paging",
        lecture_title="Operating Systems: Paging",
        language="en",
        current_objective_index=0,
        current_objective_number=1,
        completed_objective_numbers=[1],
        visual_step_index=2,
        mode="ended",
        reason="session_end",
        handoff_filename=filename,
        compressed_summary="- Covered virtual-to-physical translation.",
    )
    body = "# Session Handoff\n\nCovered paging translation and page table lookup."
    vault.write_session_handoff(filename, dump_frontmatter(meta.model_dump(), body))
    return meta


def _seed_friction_telemetry(vault: VaultManager, session_id: str) -> None:
    events = [
        {"event": "session_started", "timestamp": "2026-12-30T10:00:00Z", "session_id": session_id},
        {"event": "interruption", "timestamp": "2026-12-30T10:00:15Z", "trigger": "confusion"},
        {"event": "interruption", "timestamp": "2026-12-30T10:00:30Z", "trigger": "confusion"},
        {"event": "interruption", "timestamp": "2026-12-30T10:00:45Z", "trigger": "simplify"},
        {"event": "interruption", "timestamp": "2026-12-30T10:01:00Z", "trigger": "redraw_simpler"},
        {"event": "branch_opened", "timestamp": "2026-12-30T10:01:10Z", "branch_id": "b1", "title": "TLB analogy"},
        {"event": "branch_closed", "timestamp": "2026-12-30T10:01:55Z", "branch_id": "b1", "title": "TLB analogy", "duration_s": 45.0},
        {"event": "objective_completed", "timestamp": "2026-12-30T10:02:00Z", "objective_number": 1},
        {
            "event": "quiz_attempt",
            "timestamp": "2026-12-30T10:02:20Z",
            "item_id": "q1",
            "passed": False,
            "teaching_style_failure": False,
            "source": "exam_matched",
            "exam_slug": "os-midterm",
            "answering_style_notes": "Fell for distractor swapping page size with frame count",
        },
    ]
    for ev in events:
        vault.append_telemetry_event(session_id, ev)


def _oversized_profile_md() -> str:
    # Build a ~700-token profile well above the 400-token cap.
    lines = [
        "## Explanation Style",
        "- Start with concrete byte-level numerical traces before abstract definitions.",
        "## Pacing & Visuals",
        "- Draw page-table address splits step by step before introducing TLB caches.",
        "## Quiz & Exam Habits",
    ]
    for i in range(45):
        lines.append(
            f"- Rule {i + 1}: Always contrast page size versus frame count carefully and verify bit-shift width."
        )
    text = "\n".join(lines)
    assert estimate_tokens(text) > 650
    return text


async def test_reflect_session_updates_profile_under_400_tokens_and_preserves_handoff_frontmatter(
    tmp_path: Path,
) -> None:
    vault, _ = _seed_vault(tmp_path)
    sid = "2026-12-30-os-paging-001"
    handoff_file = f"{sid}-h01-session_end.md"
    _seed_handoff(vault, sid, handoff_file)
    _seed_friction_telemetry(vault, sid)

    llm = _FakeReflectionLLM(
        [
            {
                "study_summary_md": "- Mastered basic virtual-to-physical translation.\n- Review exam-style bit-width traps.",
                "critique_md": "Four interruptions (confusion/simplify) showed fast pacing before TLB analogy; exam_matched failure was a distractor trap.",
                "should_update_profile": True,
                "updated_profile_md": _oversized_profile_md(),
                "profile_changes": ["Added step-by-step trace preference", "Added exam distractor check"],
                "feedback_questions": [
                    {
                        "question_id": "q1",
                        "prompt": "Did you want slower pacing or simpler analogies first?",
                        "choices": ["Slower pacing", "Simpler analogies first"],
                        "reason": "Mixed confusion and simplify interruptions",
                    },
                    {
                        "question_id": "q2",
                        "prompt": "Should we drill exam distractors right after each objective?",
                        "choices": ["Yes, always", "Only on hard topics"],
                        "reason": "Failed exam_matched distractor question",
                    },
                    {
                        "question_id": "q3",
                        "prompt": "Extra third question that must be truncated",
                        "choices": ["A", "B"],
                        "reason": "Excess question",
                    },
                ],
            }
        ],
        provider_id="local_llama",
    )

    resp = await reflect_session(
        vault=vault,
        llm_provider=llm,
        request=ReflectSessionRequest(
            lecture_slug="os-paging",
            handoff_filename=handoff_file,
            language="en",
        ),
        session_id=sid,
        reasoning_mode="low",
    )

    assert resp.skipped_llm is False
    assert resp.degraded is False
    assert resp.profile_updated is True
    assert resp.profile_token_count <= MAX_LEARNING_PROFILE_TOKENS == 400
    saved_profile = vault.read_learning_profile()
    assert saved_profile.strip()
    assert estimate_tokens(saved_profile) <= 400

    history = vault.read_reflection_history()
    assert "Operating Systems: Paging" in history or "os-paging" in history
    assert "distractor" in history.lower()

    raw_handoff = vault.read_session_handoff(handoff_file)
    assert "## Session Reflection & Study Summary" in raw_handoff
    fm, body = parse_frontmatter_tolerant(raw_handoff)
    parsed_meta = SessionHandoffMeta.model_validate(fm)
    assert parsed_meta.session_id == sid
    assert parsed_meta.lecture_slug == "os-paging"
    assert "Mastered basic virtual-to-physical translation" in body

    assert len(resp.feedback_questions) <= 2
    assert len(resp.feedback_questions) == 2

    # Local llama must enforce reasoning_mode="off" and enable_thinking=False.
    assert len(llm.calls) == 1
    assert llm.calls[0].reasoning_mode == "off"
    assert llm.calls[0].enable_thinking is False

    # Re-running reflection on the same handoff must be idempotent (single section, valid frontmatter).
    await reflect_session(
        vault=vault,
        llm_provider=llm,
        request=ReflectSessionRequest(
            lecture_slug="os-paging",
            handoff_filename=handoff_file,
            language="en",
        ),
        session_id=sid,
    )
    raw_handoff_again = vault.read_session_handoff(handoff_file)
    assert raw_handoff_again.count("## Session Reflection & Study Summary") == 1
    SessionHandoffMeta.model_validate(parse_frontmatter_tolerant(raw_handoff_again)[0])


async def test_reflect_session_suppresses_questions_when_no_ambiguity_and_skips_empty_session(
    tmp_path: Path,
) -> None:
    vault, _ = _seed_vault(tmp_path, initial_profile="## Explanation Style\n- Keep examples concise.\n")

    # 1) Empty session (0 telemetry events) -> skip LLM entirely.
    empty_llm = _FakeReflectionLLM([{"study_summary_md": "should not be called"}])
    empty_resp = await reflect_session(
        vault=vault,
        llm_provider=empty_llm,
        request=ReflectSessionRequest(lecture_slug="os-paging", language="en"),
        session_id="empty-session-001",
    )
    assert empty_resp.skipped_llm is True
    assert len(empty_llm.calls) == 0
    assert empty_resp.profile_updated is False
    assert empty_resp.feedback_questions == []

    # 2) Clean session (1 interruption, 1 passed quiz -> ambiguity_signals == []) -> suppress questions.
    clean_sid = "clean-session-002"
    vault.append_telemetry_event(
        clean_sid,
        {"event": "interruption", "timestamp": "2026-12-30T11:00:00Z", "trigger": "general_question"},
    )
    vault.append_telemetry_event(
        clean_sid,
        {
            "event": "quiz_attempt",
            "timestamp": "2026-12-30T11:01:00Z",
            "item_id": "q1",
            "passed": True,
            "teaching_style_failure": False,
            "source": "default_whiteboard",
        },
    )
    clean_llm = _FakeReflectionLLM(
        [
            {
                "study_summary_md": "- Smooth session on paging basics.",
                "critique_md": "Low friction and passed quiz.",
                "should_update_profile": False,
                "updated_profile_md": "",
                "profile_changes": [],
                "feedback_questions": [
                    {
                        "question_id": "q1",
                        "prompt": "Unnecessary question 1",
                        "choices": ["A", "B"],
                        "reason": "Guessing",
                    },
                    {
                        "question_id": "q2",
                        "prompt": "Unnecessary question 2",
                        "choices": ["C", "D"],
                        "reason": "Guessing",
                    },
                ],
            }
        ],
        provider_id="openai_compatible",
    )
    clean_resp = await reflect_session(
        vault=vault,
        llm_provider=clean_llm,
        request=ReflectSessionRequest(lecture_slug="os-paging", language="en"),
        session_id=clean_sid,
        reasoning_mode="low",
    )
    assert clean_resp.skipped_llm is False
    assert clean_resp.summary.ambiguity_signals == []
    assert clean_resp.feedback_questions == []
    assert clean_llm.calls[0].reasoning_mode == "low"
    assert clean_llm.calls[0].enable_thinking is False


async def test_reflect_session_degrades_gracefully_when_llm_unavailable(tmp_path: Path) -> None:
    initial_profile = "## Explanation Style\n- Keep original profile intact.\n"
    vault, _ = _seed_vault(tmp_path, initial_profile=initial_profile)
    sid = "offline-session-001"
    handoff_file = f"{sid}-h01-session_end.md"
    _seed_handoff(vault, sid, handoff_file)
    _seed_friction_telemetry(vault, sid)

    offline_llm = _FakeReflectionLLM([ProviderUnavailableError("offline")])
    resp = await reflect_session(
        vault=vault,
        llm_provider=offline_llm,
        request=ReflectSessionRequest(
            lecture_slug="os-paging",
            handoff_filename=handoff_file,
            language="en",
        ),
        session_id=sid,
    )

    assert resp.degraded is True
    assert resp.warning and "offline" in resp.warning.lower()
    assert resp.profile_updated is False
    assert resp.feedback_questions == []
    assert vault.read_learning_profile() == initial_profile

    history = vault.read_reflection_history()
    assert "Operating Systems: Paging" in history or "os-paging" in history
    raw_handoff = vault.read_session_handoff(handoff_file)
    assert "## Session Reflection & Study Summary" in raw_handoff
    SessionHandoffMeta.model_validate(parse_frontmatter_tolerant(raw_handoff)[0])


async def test_fold_reflection_feedback_updates_profile_within_cap_and_appends_history(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    initial_profile = "## Explanation Style\n- Use concise bullet summaries.\n"
    vault, store = _seed_vault(tmp_path, initial_profile=initial_profile)
    sid = "feedback-session-001"

    reg = ProviderRegistry(store.current)
    fake_llm = _FakeReflectionLLM(
        [
            {
                "updated_profile_md": _oversized_profile_md(),
                "profile_changes": ["Prioritize concrete byte traces before formulas"],
            }
        ],
        provider_id="local_llama",
    )
    monkeypatch.setattr(reg, "get_llm", lambda: fake_llm)

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    try:
        with TestClient(app) as client:
            resp = client.post(
                f"/api/sessions/{sid}/reflection/feedback",
                json={
                    "answers": [
                        {
                            "question_id": "q1",
                            "prompt": "Prefer slower pacing or simpler analogies?",
                            "selected_choice": "Simpler analogies first",
                            "free_text": "Always show a 4-byte example first.",
                        }
                    ]
                },
            )
            assert resp.status_code == 200
            body = resp.json()
            assert body["profile_updated"] is True
            assert body["profile_token_count"] <= 400
            assert body["profile_changes"] == ["Prioritize concrete byte traces before formulas"]
    finally:
        app.dependency_overrides.clear()

    assert estimate_tokens(vault.read_learning_profile()) <= 400
    history = vault.read_reflection_history()
    assert "### Student Feedback" in history
    assert "Simpler analogies first" in history

    # Deterministic fallback when LLM raises ProviderUnavailableError.
    offline_llm = _FakeReflectionLLM([ProviderUnavailableError("offline")])
    fallback = await fold_reflection_feedback(
        vault=vault,
        llm_provider=offline_llm,
        session_id=sid,
        request=SubmitReflectionFeedbackRequest(
            answers=[
                ReflectionFeedbackAnswer(
                    question_id="q2",
                    prompt="Drill exam traps?",
                    selected_choice="Yes, after each objective",
                    free_text="Highlight bit-shift off-by-one traps.",
                )
            ]
        ),
    )
    assert fallback.profile_updated is True
    assert fallback.profile_token_count <= 400
    saved_after_fallback = vault.read_learning_profile()
    assert estimate_tokens(saved_after_fallback) <= 400
    assert "Yes, after each objective" in saved_after_fallback
    history_after = vault.read_reflection_history()
    assert history_after.count("### Student Feedback") == 2
    assert "Yes, after each objective" in history_after


def test_reflection_api_routes_round_trip(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    vault, store = _seed_vault(tmp_path)
    sid = "api-session-001"
    handoff_file = f"{sid}-h01-session_end.md"
    _seed_handoff(vault, sid, handoff_file)
    _seed_friction_telemetry(vault, sid)

    fake_llm = _FakeReflectionLLM(
        [
            {
                "study_summary_md": "- Reviewed paging translation and TLB basics.",
                "critique_md": "Needed simpler analogy on TLB and caught exam distractor trap.",
                "should_update_profile": True,
                "updated_profile_md": "## Explanation Style\n- Lead with a worked address split.\n",
                "profile_changes": ["Added worked address split rule"],
                "feedback_questions": [
                    {
                        "question_id": "q1",
                        "prompt": "Want analogies before formal definitions?",
                        "choices": ["Yes", "No"],
                        "reason": "Mixed interruption triggers",
                    }
                ],
            },
            {
                "updated_profile_md": "## Explanation Style\n- Lead with analogies before formal definitions.\n",
                "profile_changes": ["Confirmed analogy-first preference"],
            },
        ],
        provider_id="local_llama",
    )
    reg = ProviderRegistry(store.current)
    monkeypatch.setattr(reg, "get_llm", lambda: fake_llm)

    app.dependency_overrides[get_settings_store] = lambda: store
    app.dependency_overrides[get_provider_registry] = lambda: reg
    try:
        with TestClient(app) as client:
            r_reflect = client.post(
                f"/api/sessions/{sid}/reflect",
                json={
                    "lecture_slug": "os-paging",
                    "handoff_filename": handoff_file,
                    "language": "en",
                },
            )
            assert r_reflect.status_code == 200
            reflect_data = r_reflect.json()
            assert reflect_data["session_id"] == sid
            assert reflect_data["profile_updated"] is True
            assert reflect_data["profile_token_count"] <= 400
            assert len(reflect_data["feedback_questions"]) == 1

            r_fb = client.post(
                f"/api/sessions/{sid}/reflection/feedback",
                json={
                    "answers": [
                        {
                            "question_id": "q1",
                            "prompt": "Want analogies before formal definitions?",
                            "selected_choice": "Yes",
                        }
                    ]
                },
            )
            assert r_fb.status_code == 200
            fb_data = r_fb.json()
            assert fb_data["profile_updated"] is True
            assert fb_data["profile_token_count"] <= 400

            r_profile = client.get("/api/profile")
            assert r_profile.status_code == 200
            prof_data = r_profile.json()
            assert "analogies before formal definitions" in prof_data["learning_profile_md"]
            assert prof_data["token_count"] <= 400
            assert "### Student Feedback" in prof_data["reflection_history_md"]

            # Path-escape session_id must fail with 400.
            r_bad_sid = client.post(
                "/api/sessions/bad:escape/reflect",
                json={"lecture_slug": "os-paging", "language": "en"},
            )
            assert r_bad_sid.status_code == 400

            r_bad_fb = client.post(
                "/api/sessions/bad:escape/reflection/feedback",
                json={"answers": []},
            )
            assert r_bad_fb.status_code == 400

            # Unconfigured vault must fail with 400.
            bad_store = SettingsStore(tmp_path / "unconfigured.json")
            bad_store.save(AppSettings(obsidian_vault_path=""))
            app.dependency_overrides[get_settings_store] = lambda: bad_store

            assert client.get("/api/profile").status_code == 400
            assert (
                client.post(
                    f"/api/sessions/{sid}/reflect",
                    json={"lecture_slug": "os-paging", "language": "en"},
                ).status_code
                == 400
            )
    finally:
        app.dependency_overrides.clear()
