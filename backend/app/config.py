import os
from pathlib import Path

from app.models.settings import AppSettings

DEFAULT_CONFIG_PATH = Path(__file__).resolve().parents[1] / "config.local.json"


class SettingsStore:
    def __init__(self, path: Path = DEFAULT_CONFIG_PATH) -> None:
        self.path = path
        self._current: AppSettings | None = None

    @property
    def current(self) -> AppSettings:
        if self._current is None:
            return self.load()
        return self._current

    def load(self) -> AppSettings:
        if not self.path.is_file():
            self._current = AppSettings()
            return self._current
        self._current = AppSettings.model_validate_json(self.path.read_text(encoding="utf-8"))
        return self._current

    def save(self, settings: AppSettings) -> AppSettings:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.path.with_name(f"{self.path.name}.tmp")
        tmp_path.write_text(settings.model_dump_json(indent=2), encoding="utf-8")
        os.replace(tmp_path, self.path)
        self._current = settings
        return settings
