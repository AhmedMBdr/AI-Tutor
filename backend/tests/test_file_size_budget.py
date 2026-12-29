from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

DEFAULT_LIMIT = 400
COMPONENT_LIMIT = 250

ALLOWLIST: dict[str, int] = {
    "backend/app/session/orchestrator.py": 690,
    "backend/app/session/turn_runner.py": 580,
    "backend/app/vault/manager.py": 510,
    "frontend/src/audio/vadController.ts": 740,
    "frontend/src/audio/audioPlayer.ts": 570,
    "frontend/src/components/PrepView.tsx": 620,
}


def _is_excluded(path: Path) -> bool:
    name = path.name
    if ".test." in name or name.startswith("test_"):
        return True
    if "__fixtures__" in path.parts:
        return True
    if name == "tutorTurn.schema.json":
        return True
    return False


def _line_limit_for(rel_posix: str, path: Path) -> int:
    if rel_posix in ALLOWLIST:
        return ALLOWLIST[rel_posix]
    if path.suffix == ".tsx" and (
        rel_posix.startswith("frontend/src/components/")
        or rel_posix.startswith("frontend/src/dev/")
    ):
        return COMPONENT_LIMIT
    return DEFAULT_LIMIT


def _iter_source_files() -> list[Path]:
    patterns = (
        "backend/app/**/*.py",
        "frontend/src/**/*.ts",
        "frontend/src/**/*.tsx",
    )
    files: list[Path] = []
    for pattern in patterns:
        for path in REPO_ROOT.glob(pattern):
            if path.is_file() and not _is_excluded(path):
                files.append(path)
    return sorted(set(files))


def test_source_files_stay_within_line_budget() -> None:
    sources = _iter_source_files()
    assert sources, f"No source files found under {REPO_ROOT}"

    violations: list[str] = []
    for path in sources:
        rel_posix = path.relative_to(REPO_ROOT).as_posix()
        limit = _line_limit_for(rel_posix, path)
        line_count = len(path.read_text(encoding="utf-8").splitlines())
        if line_count > limit:
            violations.append(f"{rel_posix}: {line_count} lines (limit {limit})")

    assert not violations, "File-size budget exceeded:\n" + "\n".join(violations)


def test_allowlist_entries_exist() -> None:
    missing = [rel for rel in ALLOWLIST if not (REPO_ROOT / rel).is_file()]
    assert not missing, f"Stale ALLOWLIST entries: {missing}"
