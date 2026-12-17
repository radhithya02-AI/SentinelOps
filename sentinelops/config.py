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
