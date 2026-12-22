from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass
class Settings:
    app_name: str = "MindWeave Knowledge Core"
    # Production default in Docker: postgresql+psycopg://mindweave:mindweave@postgres:5432/mindweave
    # Local fallback if DATABASE_URL is not set: SQLite dev file
    database_url: str = os.getenv(
        "DATABASE_URL", "sqlite:///./data/mindweave_dev.db"
    )
    mcp_access_token: str = os.getenv(
        "MCP_ACCESS_TOKEN", "mw_live_9f8a72c4e1b04d6f89a1c3e5b7d9024a"
    )
    public_base_url: str = os.getenv(
        "PUBLIC_BASE_URL", "http://localhost:8000"
    )
    cors_origins: str = os.getenv("CORS_ORIGINS", "*")
    seed_demo_data: bool = (
        os.getenv("SEED_DEMO_DATA", "true").lower() in ("1", "true", "yes")
    )
    embedding_dimensions: int = int(os.getenv("EMBEDDING_DIMENSIONS", "1024"))
    max_upload_mb: int = int(os.getenv("MAX_UPLOAD_MB", "25"))

    @property
    def is_postgres(self) -> bool:
        return self.database_url.startswith("postgresql")


settings = Settings()
