from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Read from SENTINEL_* env vars or .env. Defaults boot with no file and no keys."""

    model_config = SettingsConfigDict(env_prefix="SENTINEL_", env_file=".env", extra="ignore")

    mode: Literal["mock"] = "mock"  # actions are simulated
    reasoner: Literal["rules", "claude"] = "rules"  # "claude" sends log lines to the API
    llm_model: str = "claude-opus-5-5"
    db_path: str = "data/sentinelops.db"
    seed: int = 42
    # Comma-separated. Only for hosting a public demo; the defaults stay local.
    allowed_hosts: str = ""  # Host names accepted besides localhost
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    # None: sign-in is required exactly when hosted, that is, when allowed_hosts is set.
    require_login: bool | None = None

    @property
    def login_required(self) -> bool:
        return self.require_login if self.require_login is not None else bool(self.allowed_hosts.strip())
