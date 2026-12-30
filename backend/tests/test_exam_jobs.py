from __future__ import annotations

from pathlib import Path

import pytest

from app.config import SettingsStore
from app.models.settings import AppSettings
from app.prep import exam_jobs
from app.prep.exam_jobs import ExamJobManager
from app.providers.registry import ProviderRegistry
from app.vault.exam_models import ExamStyleProfile

_SAMPLE_EXAM_MD = """# Midterm Exam

## Part 1: Processes
1. What structure stores CPU registers during a context switch?
A) Page table
B) Process Control Block (PCB)
C) TLB
D) Inode

2. Which system call creates a child process in POSIX?
A) exec()
B) fork()
C) wait()
D) exit()
"""


@pytest.mark.asyncio
async def test_exam_job_emits_profiling_style_before_profile_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    store = SettingsStore(tmp_path / "config.local.json")
    store.save(AppSettings(obsidian_vault_path=str(vault)))
    reg = ProviderRegistry(store.current)
    mgr = ExamJobManager(store, reg)

    temp_file = tmp_path / "midterm.md"
    temp_file.write_text(_SAMPLE_EXAM_MD, encoding="utf-8")

    observed_stages: list[tuple[str, float]] = []
    job_id_holder: list[str] = []

    async def fake_profile_exam_style(questions, *, exam_title, llm_provider, **kwargs):
        status = mgr.get_job(job_id_holder[0])
        assert status is not None
        observed_stages.append((status.stage, status.progress))
        return ExamStyleProfile(
            dominant_format="mcq",
            option_count=4,
            difficulty="conceptual",
            style_summary=f"{exam_title}: 2 MCQs",
        )

    monkeypatch.setattr(exam_jobs, "profile_exam_style", fake_profile_exam_style)

    started = mgr.start_job(temp_file, "midterm.md")
    job_id_holder.append(started.job_id)
    done = await mgr.wait_for_job(started.job_id)

    assert done.stage == "ready", done
    assert done.question_count == 2
    assert observed_stages == [("profiling_style", 0.75)]
