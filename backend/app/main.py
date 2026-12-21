from __future__ import annotations

import asyncio
import json
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Dict, List

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse, StreamingResponse
from sqlalchemy.orm import Session

from .config import settings
from .db import SessionLocal, get_db, init_db
from .mcp_server import (
    execute_mcp_tool,
    get_mcp_config,
    mcp_router,
    rotate_mcp_token,
)
from .models import KnowledgeEdgeORM, KnowledgeNodeORM, MCPLogORM
from .schemas import (
    EdgeCreateRequest,
    EdgeUpdateRequest,
    GraphSnapshotResponse,
    IngestCommitRequest,
    IngestPreviewRequest,
    MCPConfigResponse,
    MCPPlaygroundRequest,
    MergeNodesRequest,
    ModelSettingsSchema,
    ModelTestRequest,
    ModelTestResponse,
    NodeCreateRequest,
    NodeUpdateRequest,
    PathRequest,
    PathResponse,
    QARequest,
    QAResponse,
    SynthesizeRequest,
)
from .seed import seed_if_empty
from .services.community_service import (
    get_or_build_communities,
    rebuild_communities,
)
from .services.event_bus import event_bus
from .services.graph_service import (
    export_obsidian_markdown,
    find_shortest_path,
    merge_nodes_in_db,
    serialize_edge,
    serialize_node,
)
from .services.ingestion import commit_ingestion, preview_ingestion
from .services.llm_client import (
    embed_text,
    get_model_settings,
    save_model_settings,
    test_model_connection,
)
from .services.parsers import parse_uploaded_file, parse_url
from .services.rag_engine import (
    generate_collision_draft,
    run_graph_rag,
    synthesize_domain_draft,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    db = SessionLocal()
    try:
        seed_if_empty(db)
    finally:
        db.close()
    yield


app = FastAPI(
    title=settings.app_name,
    version="1.0.0",
    description="Personal Knowledge Graph Agent Backend + Remote Streamable HTTP MCP Server",
    lifespan=lifespan,
)

origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins or ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount Remote Streamable HTTP MCP Endpoint at /mcp
app.include_router(mcp_router)


def _storage_label() -> str:
    return (
        "PostgreSQL + pgvector"
        if settings.is_postgres
        else "SQLite 本地数据库"
    )


@app.get("/api/v1/health")
def health_check(db: Session = Depends(get_db)):
    return {
        "status": "ok",
        "storageBackend": _storage_label(),
        "nodesCount": db.query(KnowledgeNodeORM).count(),
        "edgesCount": db.query(KnowledgeEdgeORM).count(),
        "graphVersion": event_bus.version,
    }


@app.get("/api/v1/events")
async def graph_events_sse(request: Request):
    """Server-Sent Events stream pushing real-time graph mutations (MCP / Web) to connected browsers."""
    queue = event_bus.subscribe()

    async def event_stream():
        try:
            hello = json.dumps(
                {"type": "connected", "version": event_bus.version},
                ensure_ascii=False,
            )
            yield f"data: {hello}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=25.0)
                    yield f"data: {msg}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            event_bus.unsubscribe(queue)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/v1/graph", response_model=GraphSnapshotResponse)
async def get_graph_snapshot(db: Session = Depends(get_db)):
    nodes = (
        db.query(KnowledgeNodeORM)
        .order_by(KnowledgeNodeORM.updated_at.desc())
        .all()
    )
    edges = db.query(KnowledgeEdgeORM).all()
    communities = await get_or_build_communities(db)
    return {
        "nodes": [serialize_node(n) for n in nodes],
        "edges": [serialize_edge(e) for e in edges],
        "communities": communities,
        "storageBackend": _storage_label(),
    }


@app.get("/api/v1/communities")
async def list_graph_communities(db: Session = Depends(get_db)):
    return {"communities": await get_or_build_communities(db)}


@app.post("/api/v1/communities/rebuild")
async def rebuild_graph_communities(db: Session = Depends(get_db)):
    comms = await rebuild_communities(db, use_llm=True)
    event_bus.publish(
        "communities_rebuilt",
        f"已完成智能社区聚类（发现 {len(comms)} 个知识社区）",
        source="web",
    )
    return {"communities": comms}


# === Nodes CRUD ===
@app.post("/api/v1/nodes")
async def create_node(payload: NodeCreateRequest, db: Session = Depends(get_db)):
    today = datetime.utcnow().strftime("%Y-%m-%d")
    nid = f"n-{uuid.uuid4().hex[:10]}"
    emb = await embed_text(db, f"{payload.title}\n{payload.summary}\n{payload.content[:2500]}")
    node = KnowledgeNodeORM(
        id=nid,
        type=payload.type,
        title=payload.title,
        summary=payload.summary,
        content=payload.content,
        quote=payload.quote,
        tags=payload.tags,
        domain=payload.domain,
        source=payload.source,
        author=payload.author,
        url=payload.url,
        rating=payload.rating,
        status=payload.status,
        evolution=[ev.model_dump() for ev in payload.evolution],
        embedding=emb,
        created_at=today,
        updated_at=today,
    )
    db.add(node)
    db.commit()
    db.refresh(node)
    event_bus.publish("node_created", f"新增节点「{node.title[:24]}」", source="web", node_id=node.id)
    return serialize_node(node)


@app.patch("/api/v1/nodes/{node_id}")
async def update_node(
    node_id: str, payload: NodeUpdateRequest, db: Session = Depends(get_db)
):
    node = db.get(KnowledgeNodeORM, node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    data = payload.model_dump(exclude_unset=True)
    re_embed = any(k in data for k in ("title", "summary", "content", "tags"))
    for field_name, val in data.items():
        if field_name == "evolution" and val is not None:
            setattr(node, "evolution", val)
        else:
            setattr(node, field_name, val)
    node.updated_at = datetime.utcnow().strftime("%Y-%m-%d")
    if re_embed:
        node.embedding = await embed_text(
            db, f"{node.title}\n{node.summary}\n{(node.content or '')[:2500]}"
        )
    db.commit()
    db.refresh(node)
    return serialize_node(node)


@app.delete("/api/v1/nodes/{node_id}")
def delete_node(node_id: str, db: Session = Depends(get_db)):
    node = db.get(KnowledgeNodeORM, node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    title = node.title
    db.query(KnowledgeEdgeORM).filter(
        (KnowledgeEdgeORM.source_id == node_id) | (KnowledgeEdgeORM.target_id == node_id)
    ).delete()
    db.delete(node)
    db.commit()
    event_bus.publish("node_deleted", f"已删除节点「{title[:20]}」", source="web", node_id=None)
    return {"deleted": node_id}


@app.post("/api/v1/nodes/{node_id}/approve")
async def approve_inbox_node(node_id: str, db: Session = Depends(get_db)):
    node = db.get(KnowledgeNodeORM, node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    node.status = "published"
    node.updated_at = datetime.utcnow().strftime("%Y-%m-%d")
    preview = await preview_ingestion(db, f"{node.title}\n{node.summary}\n{node.content}")
    today = datetime.utcnow().strftime("%Y-%m-%d")
    created_edges: List[Dict[str, Any]] = []
    for pe in preview["proposedEdges"][:2]:
        tid = pe["targetNodeId"]
        if tid == node_id:
            continue
        edge = KnowledgeEdgeORM(
            id=f"e-{uuid.uuid4().hex[:10]}",
            source_id=node_id,
            target_id=tid,
            relation_type=pe["relationType"],
            weight=pe["confidence"],
            evidence=pe["evidence"],
            created_by="ai",
            confirmed=True,
            created_at=today,
        )
        db.add(edge)
        created_edges.append(serialize_edge(edge))
    db.commit()
    db.refresh(node)
    event_bus.publish("node_approved", f"审核发布「{node.title[:24]}」", source="web", node_id=node.id)
    return {"node": serialize_node(node), "edges": created_edges}


# === Edges CRUD ===
@app.post("/api/v1/edges")
def create_edge(payload: EdgeCreateRequest, db: Session = Depends(get_db)):
    if payload.sourceId == payload.targetId:
        raise HTTPException(status_code=400, detail="Cannot self-link node")
    existing = (
        db.query(KnowledgeEdgeORM)
        .filter(
            (
                (KnowledgeEdgeORM.source_id == payload.sourceId)
                & (KnowledgeEdgeORM.target_id == payload.targetId)
            )
            | (
                (KnowledgeEdgeORM.source_id == payload.targetId)
                & (KnowledgeEdgeORM.target_id == payload.sourceId)
            )
        )
        .first()
    )
    if existing:
        return serialize_edge(existing)

    edge = KnowledgeEdgeORM(
        id=f"e-{uuid.uuid4().hex[:10]}",
        source_id=payload.sourceId,
        target_id=payload.targetId,
        relation_type=payload.relationType,
        weight=payload.weight,
        evidence=payload.evidence or "用户在知识图谱中建立语义关联。",
        created_by=payload.createdBy,
        confirmed=payload.confirmed,
        created_at=datetime.utcnow().strftime("%Y-%m-%d"),
    )
    db.add(edge)
    db.commit()
    db.refresh(edge)
    event_bus.publish("edge_created", "新增图谱语义连线", source="web", node_id=edge.source_id)
    return serialize_edge(edge)


@app.patch("/api/v1/edges/{edge_id}")
def update_edge(edge_id: str, payload: EdgeUpdateRequest, db: Session = Depends(get_db)):
    edge = db.get(KnowledgeEdgeORM, edge_id)
    if not edge:
        raise HTTPException(status_code=404, detail="Edge not found")
    data = payload.model_dump(exclude_unset=True)
    if "relationType" in data:
        edge.relation_type = data["relationType"]
    if "weight" in data:
        edge.weight = data["weight"]
    if "evidence" in data:
        edge.evidence = data["evidence"]
    if "confirmed" in data:
        edge.confirmed = data["confirmed"]
    db.commit()
    db.refresh(edge)
    return serialize_edge(edge)


@app.delete("/api/v1/edges/{edge_id}")
def delete_edge(edge_id: str, db: Session = Depends(get_db)):
    edge = db.get(KnowledgeEdgeORM, edge_id)
    if not edge:
        raise HTTPException(status_code=404, detail="Edge not found")
    db.delete(edge)
    db.commit()
    return {"deleted": edge_id}


# === Graph Algorithms & Governance ===
@app.post("/api/v1/graph/path", response_model=PathResponse)
def graph_shortest_path(payload: PathRequest, db: Session = Depends(get_db)):
    res = find_shortest_path(db, payload.startId, payload.endId)
    if not res:
        return PathResponse(found=False)
    node_ids, edge_ids = res
    return PathResponse(
        found=True, nodeIds=node_ids, edgeIds=edge_ids, hops=max(0, len(node_ids) - 1)
    )


@app.post("/api/v1/graph/merge")
def merge_nodes(payload: MergeNodesRequest, db: Session = Depends(get_db)):
    merged = merge_nodes_in_db(db, payload.keepId, payload.dropId)
    if not merged:
        raise HTTPException(status_code=400, detail="Invalid merge node IDs")
    return {
        "node": serialize_node(merged),
        "edges": [serialize_edge(e) for e in db.query(KnowledgeEdgeORM).all()],
    }


@app.post("/api/v1/graph/link-orphan/{node_id}")
async def auto_link_orphan(node_id: str, db: Session = Depends(get_db)):
    node = db.get(KnowledgeNodeORM, node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    preview = await preview_ingestion(db, f"{node.title}\n{node.summary}\n{node.content}")
    today = datetime.utcnow().strftime("%Y-%m-%d")
    added = []
    for pe in preview["proposedEdges"]:
        if pe["targetNodeId"] == node_id:
            continue
        edge = KnowledgeEdgeORM(
            id=f"e-{uuid.uuid4().hex[:10]}",
            source_id=node_id,
            target_id=pe["targetNodeId"],
            relation_type=pe["relationType"],
            weight=pe["confidence"],
            evidence=pe["evidence"],
            created_by="ai",
            confirmed=True,
            created_at=today,
        )
        db.add(edge)
        added.append(edge)
        if len(added) >= 2:
            break
    db.commit()
    return {"edges": [serialize_edge(e) for e in added]}


@app.post("/api/v1/graph/synthesize")
async def synthesize_cluster(payload: SynthesizeRequest, db: Session = Depends(get_db)):
    draft = await synthesize_domain_draft(
        db, payload.domain, community_id=payload.communityId
    )
    return {"domain": payload.domain, "communityId": payload.communityId, "markdown": draft}


@app.post("/api/v1/graph/collide")
async def collide_nodes_draft(payload: PathRequest, db: Session = Depends(get_db)):
    try:
        return await generate_collision_draft(db, payload.startId, payload.endId)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/v1/export/obsidian", response_class=PlainTextResponse)
def export_obsidian(db: Session = Depends(get_db)):
    return export_obsidian_markdown(db)


@app.get("/api/v1/export/json")
def export_json(db: Session = Depends(get_db)):
    nodes = db.query(KnowledgeNodeORM).all()
    edges = db.query(KnowledgeEdgeORM).all()
    return {
        "exportedAt": datetime.utcnow().isoformat() + "Z",
        "nodes": [serialize_node(n) for n in nodes],
        "edges": [serialize_edge(e) for e in edges],
    }


# === Conversational & File Ingestion Pipeline ===
@app.post("/api/v1/ingest/preview")
async def ingest_preview_text_or_url(
    payload: IngestPreviewRequest, db: Session = Depends(get_db)
):
    parsed_doc = None
    raw_text = (payload.text or "").strip()
    if payload.url:
        parsed_doc = await parse_url(payload.url.strip())
        if raw_text:
            parsed_doc.text = f"### 个人想法\n{raw_text}\n\n### 网页内容\n{parsed_doc.text}"
    elif raw_text.startswith(("http://", "https://")) and " " not in raw_text:
        parsed_doc = await parse_url(raw_text)
    if not raw_text and not parsed_doc:
        raise HTTPException(status_code=400, detail="Either text or url is required")
    return await preview_ingestion(
        db, raw_text, parsed_doc=parsed_doc, source_hint=payload.sourceHint
    )


@app.post("/api/v1/ingest/file")
async def ingest_preview_file(
    file: UploadFile = File(...), db: Session = Depends(get_db)
):
    content = await file.read()
    max_bytes = settings.max_upload_mb * 1024 * 1024
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=413, detail=f"File exceeds {settings.max_upload_mb}MB limit"
        )
    parsed = await parse_uploaded_file(
        db, file.filename or "untitled.txt", content, file.content_type or ""
    )
    return await preview_ingestion(
        db, parsed.text, parsed_doc=parsed, source_hint=parsed.source_label
    )


@app.post("/api/v1/ingest/commit")
async def ingest_commit(payload: IngestCommitRequest, db: Session = Depends(get_db)):
    res = await commit_ingestion(
        db,
        payload.proposedNode.model_dump(),
        [e.model_dump() for e in payload.selectedEdges],
        raw_chunks=payload.rawChunks,
    )
    event_bus.publish(
        "node_created",
        f"入库「{res['node']['title'][:24]}」",
        source="web",
        node_id=res["node"]["id"],
    )
    return res


# === Hybrid Graph-RAG Q&A ===
@app.post("/api/v1/qa/ask", response_model=QAResponse)
async def ask_knowledge_qa(payload: QARequest, db: Session = Depends(get_db)):
    return await run_graph_rag(db, payload.query, depth=payload.depth)


# === Persisted Model Configuration (Plan A) ===
@app.get("/api/v1/settings/models", response_model=ModelSettingsSchema)
def read_model_settings(db: Session = Depends(get_db)):
    return get_model_settings(db)


@app.put("/api/v1/settings/models", response_model=ModelSettingsSchema)
def update_model_settings(
    payload: ModelSettingsSchema, db: Session = Depends(get_db)
):
    return save_model_settings(db, payload.model_dump())


@app.post("/api/v1/settings/models/test", response_model=ModelTestResponse)
async def test_model_slot(payload: ModelTestRequest):
    ok, latency_ms, msg = await test_model_connection(
        payload.slot, payload.config.model_dump()
    )
    return ModelTestResponse(ok=ok, latencyMs=latency_ms, message=msg)


# === Remote MCP Management & Playground ===
@app.get("/api/v1/mcp/config", response_model=MCPConfigResponse)
def read_mcp_config(db: Session = Depends(get_db)):
    cfg = get_mcp_config(db)
    logs = (
        db.query(MCPLogORM).order_by(MCPLogORM.created_at.desc()).limit(30).all()
    )
    return {
        "endpoint": cfg["endpoint"],
        "token": cfg["token"],
        "storageBackend": _storage_label(),
        "logs": [
            {
                "id": l.id,
                "time": l.time,
                "client": l.client,
                "tool": l.tool,
                "summary": l.summary,
                "latencyMs": l.latency_ms,
                "status": l.status,
            }
            for l in logs
        ],
    }


@app.post("/api/v1/mcp/rotate-token")
def rotate_token(db: Session = Depends(get_db)):
    return rotate_mcp_token(db)


@app.post("/api/v1/mcp/playground")
async def run_mcp_playground(
    payload: MCPPlaygroundRequest, db: Session = Depends(get_db)
):
    data = await execute_mcp_tool(
        db, payload.tool, payload.arguments, client_name="Web Playground"
    )
    logs = db.query(MCPLogORM).order_by(MCPLogORM.created_at.desc()).limit(30).all()
    return {
        "result": data,
        "logs": [
            {
                "id": l.id,
                "time": l.time,
                "client": l.client,
                "tool": l.tool,
                "summary": l.summary,
                "latencyMs": l.latency_ms,
                "status": l.status,
            }
            for l in logs
        ],
    }
