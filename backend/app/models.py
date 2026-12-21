from __future__ import annotations

from datetime import datetime
from typing import Any, List, Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    JSON,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from .config import settings
from .db import Base

# Use native pgvector Vector type on PostgreSQL 16, JSON list fallback on local SQLite dev
if settings.is_postgres:
    try:
        from pgvector.sqlalchemy import Vector as VectorColType
    except Exception:
        VectorColType = None
else:
    VectorColType = None


def _embedding_column():
    if VectorColType is not None:
        return mapped_column(VectorColType(settings.embedding_dimensions), nullable=True)
    return mapped_column(JSON, nullable=True)


class KnowledgeNodeORM(Base):
    __tablename__ = "knowledge_nodes"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    type: Mapped[str] = mapped_column(String(32), index=True, default="note")
    title: Mapped[str] = mapped_column(String(300), index=True)
    summary: Mapped[str] = mapped_column(Text, default="")
    content: Mapped[str] = mapped_column(Text, default="")
    quote: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    tags: Mapped[List[str]] = mapped_column(JSON, default=list)
    domain: Mapped[str] = mapped_column(String(80), index=True, default="认知与决策")
    source: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    author: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    url: Mapped[Optional[str]] = mapped_column(String(1000), nullable=True)
    rating: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(24), index=True, default="published")
    evolution: Mapped[List[dict]] = mapped_column(JSON, default=list)
    embedding: Mapped[Optional[Any]] = _embedding_column()
    created_at: Mapped[str] = mapped_column(String(32), index=True)
    updated_at: Mapped[str] = mapped_column(String(32), index=True)


class KnowledgeEdgeORM(Base):
    __tablename__ = "knowledge_edges"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    source_id: Mapped[str] = mapped_column(
        String(80), ForeignKey("knowledge_nodes.id", ondelete="CASCADE"), index=True
    )
    target_id: Mapped[str] = mapped_column(
        String(80), ForeignKey("knowledge_nodes.id", ondelete="CASCADE"), index=True
    )
    relation_type: Mapped[str] = mapped_column(String(40), index=True, default="RELATES_TO")
    weight: Mapped[float] = mapped_column(Float, default=0.85)
    evidence: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(16), default="ai")
    confirmed: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[str] = mapped_column(String(32))


class DocumentChunkORM(Base):
    """Stores segmented chunks of long PDFs / EPUBs / Articles for granular RAG citation."""

    __tablename__ = "document_chunks"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    node_id: Mapped[str] = mapped_column(
        String(80), ForeignKey("knowledge_nodes.id", ondelete="CASCADE"), index=True
    )
    chunk_index: Mapped[int] = mapped_column(Integer, default=0)
    heading: Mapped[Optional[str]] = mapped_column(String(240), nullable=True)
    content: Mapped[str] = mapped_column(Text)
    embedding: Mapped[Optional[Any]] = _embedding_column()
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class AppSettingORM(Base):
    """Persists Model Configuration (4 slots + orchestration policies) & MCP Token."""

    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )


class MCPLogORM(Base):
    """Audit trail for all remote MCP tool invocations across multi-platform clients."""

    __tablename__ = "mcp_logs"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    time: Mapped[str] = mapped_column(String(32))
    client: Mapped[str] = mapped_column(String(80), default="MCP Client")
    tool: Mapped[str] = mapped_column(String(80))
    summary: Mapped[str] = mapped_column(Text, default="")
    latency_ms: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(16), default="ok")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class KnowledgeCommunityORM(Base):
    """Auto-discovered graph communities (Louvain) with AI-generated title, macro summary & embedding."""

    __tablename__ = "knowledge_communities"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    summary: Mapped[str] = mapped_column(Text, default="")
    keywords: Mapped[List[str]] = mapped_column(JSON, default=list)
    node_ids: Mapped[List[str]] = mapped_column(JSON, default=list)
    color: Mapped[str] = mapped_column(String(32), default="#4F46E5")
    internal_edges: Mapped[int] = mapped_column(Integer, default=0)
    modularity: Mapped[float] = mapped_column(Float, default=0.0)
    embedding: Mapped[Optional[Any]] = _embedding_column()
    updated_at: Mapped[str] = mapped_column(String(32))

