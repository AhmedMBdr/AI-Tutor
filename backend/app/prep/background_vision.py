from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import datetime, timezone
import logging
from pathlib import Path
import time

from app.prep.diagram_grounder import ground_diagrams, inject_diagram_descriptions
from app.prep.models import ExtractedDiagram
from app.providers.base import VisionProvider
from app.session.telemetry import log_prep_timings
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultError, VaultManager, VaultNotFoundError
from app.vault.models import DiagramDescription, VisionStatus

logger = logging.getLogger(__name__)
_LECTURE_LOCKS: dict[str, asyncio.Lock] = {}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def get_lecture_lock(slug: str) -> asyncio.Lock:
    """Return the per-lecture asyncio.Lock serializing vault read-modify-writes."""
    return _LECTURE_LOCKS.setdefault(slug, asyncio.Lock())


def make_skipped_diagrams(diagrams: list[ExtractedDiagram], reason: str) -> list[DiagramDescription]:
    return [
        DiagramDescription(
            diagram_id=d.diagram_id, filename=d.filename, page_number=d.page_number,
            caption=d.caption, status="vision_skipped", skip_reason=reason,
        )
        for d in diagrams
    ]


def refresh_sessions_for_lecture(
    session_registry: object | None, slug: str, diagrams: list[DiagramDescription]
) -> None:
    """Update active in-memory tutoring sessions for a lecture without importing orchestrator."""
    sessions = getattr(session_registry, "_sessions", None)
    if not isinstance(sessions, dict):
        return
    for session in list(sessions.values()):
        lecture = getattr(session, "lecture", None)
        if getattr(getattr(lecture, "index", None), "slug", None) != slug:
            continue
        reload = getattr(session, "reload_diagrams", None)
        if callable(reload):
            reload(diagrams)
        else:
            setattr(lecture, "diagrams", list(diagrams))


class BackgroundVisionManager:
    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def get_task(self, slug: str) -> asyncio.Task[None] | None:
        return self._tasks.get(slug)

    def schedule(
        self,
        *,
        slug: str,
        diagrams: list[ExtractedDiagram],
        raw_markdown: str,
        assets_dir: Path,
        vault_path: str,
        vision_provider: VisionProvider | None,
        owns_vision: bool,
        on_status: Callable[[VisionStatus, list[str]], None] | None = None,
        on_complete: Callable[[str, list[DiagramDescription]], None] | None = None,
    ) -> asyncio.Task[None]:
        existing = self._tasks.get(slug)
        if existing is not None and not existing.done():
            existing.cancel()
        task = asyncio.create_task(
            self._run(
                slug, diagrams, raw_markdown, assets_dir, vault_path,
                vision_provider, owns_vision, on_status, on_complete,
            )
        )
        self._tasks[slug] = task
        return task

    async def _update_vault(
        self, vault_path: str, slug: str, status: VisionStatus,
        extra_warnings: list[str] = (), diagrams_out: list[DiagramDescription] | None = None,
        grounded_md: str | None = None,
    ) -> bool:
        async with get_lecture_lock(slug):
            vm = VaultManager(vault_path)
            try:
                index = vm.read_lecture_index(slug)
            except VaultNotFoundError:
                return False
            merged = list(dict.fromkeys([*index.warnings, *extra_warnings]))
            updated = index.model_copy(
                update={"vision_status": status, "warnings": merged, "updated_at": _utc_now_iso()}
            )
            vm.write_lecture(updated, [], diagrams=diagrams_out)
            if grounded_md is not None:
                ExamVaultStore(vm).write_grounded_markdown(slug, grounded_md)
            return True

    async def _run(
        self, slug: str, diagrams: list[ExtractedDiagram], raw_markdown: str,
        assets_dir: Path, vault_path: str, vision_provider: VisionProvider | None,
        owns_vision: bool,
        on_status: Callable[[VisionStatus, list[str]], None] | None,
        on_complete: Callable[[str, list[DiagramDescription]], None] | None,
    ) -> None:
        current = asyncio.current_task()
        try:
            if on_status is not None:
                on_status("running", [])
            if not await self._update_vault(vault_path, slug, "running"):
                return
            t0 = time.perf_counter()
            grounded, warnings = await ground_diagrams(
                diagrams, assets_dir, vision_provider, skip_vision=False
            )
            log_prep_timings(
                logger, f"bg-vision:{slug}", {"vision_ground_ms": round((time.perf_counter() - t0) * 1000.0, 2)}
            )
            final_status: VisionStatus = (
                "skipped"
                if grounded and all(d.status == "vision_skipped" for d in grounded)
                else "done"
            )
            grounded_md = inject_diagram_descriptions(raw_markdown, grounded)
            if not await self._update_vault(vault_path, slug, final_status, warnings, grounded, grounded_md):
                return
            if on_status is not None:
                on_status(final_status, warnings)
            if on_complete is not None:
                on_complete(slug, grounded)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Background vision grounding failed for %s: %s", slug, exc)
            msg = f"Background diagram vision failed: {exc}"
            try:
                await self._update_vault(vault_path, slug, "failed", [msg])
            except VaultError:
                pass
            if on_status is not None:
                on_status("failed", [msg])
        finally:
            if owns_vision and vision_provider is not None:
                await vision_provider.aclose()
            if self._tasks.get(slug) is current:
                self._tasks.pop(slug, None)

    async def aclose(self) -> None:
        active = [task for task in self._tasks.values() if not task.done()]
        for task in active:
            task.cancel()
        if active:
            await asyncio.gather(*active, return_exceptions=True)
        self._tasks.clear()
