from __future__ import annotations

import json
import re
import secrets
import time
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import (
    AppSettingORM,
    DocumentChunkORM,
    KnowledgeEdgeORM,
    KnowledgeNodeORM,
    MCPLogORM,
)
from .services.community_service import (
    get_or_build_communities,
    rebuild_communities,
)
from .services.event_bus import event_bus
from .services.graph_service import (
    build_nx_graph,
    find_shortest_path,
    get_k_hop_subgraph,
    merge_nodes_in_db,
    serialize_edge,
    serialize_node,
)
from .services.ingestion import VALID_RELATIONS, VALID_TYPES, commit_ingestion, preview_ingestion
from .services.llm_client import call_chat_llm, embed_text, get_model_settings
from .services.parsers import parse_url
from .services.rag_engine import run_graph_rag

mcp_router = APIRouter()

MCP_PROTOCOL_VERSION = "2025-03-26"

# Cache clientInfo.name reported during MCP `initialize` per Mcp-Session-Id
_SESSION_CLIENTS: Dict[str, str] = {}

_RELATION_ENUM = [
    "DERIVED_FROM",
    "SUPPORTS",
    "CONTRADICTS",
    "EXTENDS",
    "INSPIRES",
    "RELATES_TO",
    "APPLIES_TO",
]

_NODE_TYPE_ENUM = ["book", "article", "note", "spark", "concept", "person"]

MCP_TOOLS_SPEC: List[Dict[str, Any]] = [
    {
        "name": "ask_knowledge",
        "description": "使用 Graph-RAG（向量语义 + 关键词 + 图谱多跳遍历）检索个人知识图谱，返回带引文溯源的上下文、语义关系依据与激活子图。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "要查询的问题或跨书关联主题"},
                "depth": {"type": "integer", "default": 2, "description": "图谱多跳深度（1 或 2）"},
            },
            "required": ["query"],
        },
    },
    {
        "name": "list_nodes",
        "description": "列出或按条件筛选知识图谱中的节点（可按状态 published/inbox、类型、领域、标签或标题关键词筛选），用于在建连或更新前获取准确的节点 ID 与标题。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["all", "published", "inbox"], "default": "published"},
                "type": {"type": "string", "enum": _NODE_TYPE_ENUM},
                "domain": {"type": "string", "description": "所属领域（如 认知与决策）"},
                "tag": {"type": "string", "description": "标签关键词"},
                "keyword": {"type": "string", "description": "标题或摘要模糊搜索"},
                "limit": {"type": "integer", "default": 30},
            },
        },
    },
    {
        "name": "explore_node",
        "description": "按节点 ID 或标题查找指定知识节点，返回完整正文、标签、观点演进时间线以及 k-hop 邻居节点与每条关联边的 ID、关系类型和依据备注。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query_or_id": {"type": "string", "description": "节点 ID 或标题关键词"},
                "hops": {"type": "integer", "default": 1},
            },
            "required": ["query_or_id"],
        },
    },
    {
        "name": "find_connections",
        "description": "计算个人知识图谱中两个概念/书籍/笔记之间的最短语义关联路径与沿途关系依据。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "concept_a": {"type": "string", "description": "起点节点 ID 或标题"},
                "concept_b": {"type": "string", "description": "终点节点 ID 或标题"},
            },
            "required": ["concept_a", "concept_b"],
        },
    },
    {
        "name": "ingest_raw",
        "description": "【本服务处理通道】传入原始读书心得、闪念或一段文字，由本服务自动拆解卡片、提取实体与语义关系并检测认知冲突后入库。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "content": {"type": "string", "description": "原始知识、心得或灵感文本"},
                "source_hint": {"type": "string", "description": "来源标注（如书名或场景）"},
                "auto_publish": {
                    "type": "boolean",
                    "default": True,
                    "description": "True 直接发布到主星图，False 存入 Inbox 待审",
                },
            },
            "required": ["content"],
        },
    },
    {
        "name": "ingest_url",
        "description": "抓取网页或文章链接正文，结合用户附带的个人思考自动拆解并入库。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "url": {"type": "string", "description": "文章或网页 URL"},
                "user_thought": {"type": "string", "description": "你的个人评价或阅读笔记（可选）"},
                "auto_publish": {"type": "boolean", "default": False},
            },
            "required": ["url"],
        },
    },
    {
        "name": "save_structured_note",
        "description": "【外部智能体协同入库通道 · 支持同名防重】创建新知识卡片并建立带语义依据的关联边。若需仅给已存在节点连线，请优先调用 link_nodes 而非本工具；若库中已存在同名标题节点，本工具默认自动更新原节点并追加新边（不会创建重复节点）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "卡片标题"},
                "summary": {"type": "string", "description": "一句话核心摘要"},
                "content": {"type": "string", "description": "Markdown 正文"},
                "type": {"type": "string", "enum": _NODE_TYPE_ENUM, "default": "note"},
                "domain": {"type": "string", "default": "认知与决策"},
                "tags": {"type": "array", "items": {"type": "string"}},
                "quote": {"type": "string", "description": "原文摘录或金句（可选）"},
                "author": {"type": "string", "description": "作者（可选）"},
                "url": {"type": "string", "description": "参考链接（可选）"},
                "status": {"type": "string", "enum": ["published", "inbox"], "default": "published"},
                "links": {
                    "type": "array",
                    "description": "推荐：结构化语义关联边列表，明确指定目标节点、关系类型与具体关联理由",
                    "items": {
                        "type": "object",
                        "properties": {
                            "target": {"type": "string", "description": "已有目标节点的 ID 或标题"},
                            "relation_type": {"type": "string", "enum": _RELATION_ENUM, "default": "RELATES_TO"},
                            "evidence": {"type": "string", "description": "一句具体中文说明为何两者存在该关联（不要写空泛模板句）"},
                        },
                        "required": ["target", "evidence"],
                    },
                },
                "related_titles": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "兼容旧参：若未提供 links，可传已有节点标题列表（后端将自动生成语义依据）",
                },
            },
            "required": ["title", "summary", "content"],
        },
    },
    {
        "name": "update_node",
        "description": "更新已存在知识节点的标题、摘要、正文、标签、领域、状态（如把 inbox 审核为 published），或向「观点演进时间线」追加新感悟。绝不新建重复节点。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "node_id_or_title": {"type": "string", "description": "要修改的已有节点 ID 或标题"},
                "title": {"type": "string"},
                "summary": {"type": "string"},
                "content": {"type": "string"},
                "type": {"type": "string", "enum": _NODE_TYPE_ENUM},
                "domain": {"type": "string"},
                "tags": {"type": "array", "items": {"type": "string"}},
                "quote": {"type": "string"},
                "status": {"type": "string", "enum": ["published", "inbox"]},
                "append_evolution": {
                    "type": "object",
                    "description": "可选：向该节点的观点演进时间线追加一条新思考",
                    "properties": {
                        "text": {"type": "string", "description": "新的观点或认知修正"},
                        "context": {"type": "string", "description": "触发背景（可选）"},
                    },
                    "required": ["text"],
                },
            },
            "required": ["node_id_or_title"],
        },
    },
    {
        "name": "link_nodes",
        "description": "专门用于给两个【已存在】的知识节点建立或更新语义关联边（含关系类型与具体关联备注）。若两节点间已存在连线，则更新其关系类型与备注依据；绝不新建重复节点！",
        "inputSchema": {
            "type": "object",
            "properties": {
                "source": {"type": "string", "description": "源节点 ID 或标题"},
                "target": {"type": "string", "description": "目标节点 ID 或标题"},
                "relation_type": {
                    "type": "string",
                    "enum": _RELATION_ENUM,
                    "default": "RELATES_TO",
                    "description": "语义关系：DERIVED_FROM(来源于)/SUPPORTS(支持印证)/CONTRADICTS(认知冲突)/EXTENDS(延伸深化)/INSPIRES(跨界启发)/RELATES_TO(相关类比)/APPLIES_TO(实践应用)",
                },
                "evidence": {
                    "type": "string",
                    "description": "必填：一句具体、有信息量的中文说明为什么这两个节点存在该语义关系",
                },
                "weight": {"type": "number", "default": 0.9},
            },
            "required": ["source", "target", "relation_type", "evidence"],
        },
    },
    {
        "name": "unlink_nodes",
        "description": "删除一条已存在的图谱关联边（可传 edge_id，或传 source 与 target 节点 ID/标题）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "edge_id": {"type": "string", "description": "要删除的边 ID（优先使用）"},
                "source": {"type": "string", "description": "若未传 edge_id，提供源节点 ID 或标题"},
                "target": {"type": "string", "description": "若未传 edge_id，提供目标节点 ID 或标题"},
            },
        },
    },
    {
        "name": "merge_nodes",
        "description": "合并两个重复或高度相似的知识节点：保留 keep 节点，将 drop 节点的正文、标签及所有关联边无损迁移到 keep 后删除 drop。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "keep": {"type": "string", "description": "保留的主节点 ID 或标题"},
                "drop": {"type": "string", "description": "被合并删除的重复节点 ID 或标题"},
            },
            "required": ["keep", "drop"],
        },
    },
    {
        "name": "delete_node",
        "description": "删除单个或批量删除知识节点，同时自动级联清理其关联边与文档切片（用于清理误建、过时或重复卡片，删除后会实时同步前端界面）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "node_id_or_title": {"type": "string", "description": "要删除的单个节点 ID 或标题"},
                "node_ids_or_titles": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "可选：批量删除多个节点 ID 或标题",
                },
            },
        },
    },
    {
        "name": "get_daily_review",
        "description": "获取今日待回顾的读书心得/金句卡片及跨界灵感碰撞问题。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "count": {"type": "integer", "default": 3},
            },
        },
    },
    {
        "name": "get_graph_health",
        "description": "执行知识图谱健康度体检（AI 园丁），返回孤岛节点、疑似重复节点、待确认虚线关系与核心 Hub 枢纽排行，便于批量治理。",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "explore_communities",
        "description": "获取由 Louvain 图算法自动发现的知识社区列表及其 AI 宏观综述（支撑全局主题问答与宏观知识盘点）；传 refresh=true 可立即重新聚类并更新 AI 社区综述。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "refresh": {
                    "type": "boolean",
                    "default": False,
                    "description": "是否立即基于最新图谱连线重新执行 Louvain 聚类与 AI 综述",
                },
            },
        },
    },
]

MCP_RESOURCES_SPEC: List[Dict[str, Any]] = [
    {
        "uri": "knowledge://graph/stats",
        "name": "Knowledge Graph Stats",
        "description": "当前个人知识图谱的节点数、语义边数、领域分布与待审收件箱统计",
        "mimeType": "application/json",
    },
    {
        "uri": "knowledge://inbox/pending",
        "name": "Pending Inbox Notes",
        "description": "当前 Inbox 中待整理审核的快捕卡片列表",
        "mimeType": "application/json",
    },
]

MCP_PROMPTS_SPEC: List[Dict[str, Any]] = [
    {
        "name": "capture_reading_note",
        "description": "引导外部智能体先检索既有节点，再将读书心得提炼为原子卡片并附具体语义依据写入知识图谱",
        "arguments": [
            {"name": "book_title", "description": "书名", "required": True},
            {"name": "raw_note", "description": "读书摘录或感悟", "required": True},
        ],
    },
    {
        "name": "cross_book_synthesis",
        "description": "围绕某个主题综合查询个人知识库，对比不同书籍的共识与认知冲突",
        "arguments": [
            {"name": "topic", "description": "思考主题", "required": True},
        ],
    },
    {
        "name": "garden_knowledge_graph",
        "description": "调用 get_graph_health 巡检图谱健康度，提出补链、合并重复节点或修正关联边的具体治理计划",
        "arguments": [],
    },
]


def get_mcp_config(db: Session) -> Dict[str, str]:
    row = db.get(AppSettingORM, "mcp_config")
    if row and isinstance(row.value, dict):
        return {
            "token": row.value.get("token") or settings.mcp_access_token,
            "endpoint": row.value.get("endpoint")
            or f"{settings.public_base_url.rstrip('/')}/mcp",
        }
    return {
        "token": settings.mcp_access_token,
        "endpoint": f"{settings.public_base_url.rstrip('/')}/mcp",
    }


def rotate_mcp_token(db: Session) -> Dict[str, str]:
    cfg = get_mcp_config(db)
    cfg["token"] = f"mw_live_{secrets.token_hex(16)}"
    row = db.get(AppSettingORM, "mcp_config")
    if row:
        row.value = cfg
    else:
        db.add(AppSettingORM(key="mcp_config", value=cfg))
    db.commit()
    return cfg


def _record_mcp_log(
    db: Session, client: str, tool: str, summary: str, latency_ms: int, status: str = "ok"
) -> None:
    db.add(
        MCPLogORM(
            id=f"log-{uuid.uuid4().hex[:10]}",
            time=datetime.now().strftime("%H:%M:%S"),
            client=client[:60],
            tool=tool[:60],
            summary=summary[:300],
            latency_ms=latency_ms,
            status=status,
        )
    )
    db.commit()


def _normalize_title(title: str) -> str:
    t = (title or "").strip().lower()
    t = re.sub(r"^(知识卡片|心得|灵感|笔记|书摘)[：:\s]+", "", t)
    t = t.replace("《", "").replace("》", "")
    t = re.sub(r"\s+", "", t)
    return t


def _find_node_by_name_or_id(db: Session, q: str) -> Optional[KnowledgeNodeORM]:
    q_clean = (q or "").strip()
    if not q_clean:
        return None
    direct = db.get(KnowledgeNodeORM, q_clean)
    if direct:
        return direct
    nodes = db.query(KnowledgeNodeORM).all()
    q_low = q_clean.lower()
    q_norm = _normalize_title(q_clean)
    # 1. Exact title match
    for n in nodes:
        if n.title.lower() == q_low:
            return n
    # 2. Normalized title match (ignores 《》, prefix, whitespace)
    for n in nodes:
        if _normalize_title(n.title) == q_norm and q_norm:
            return n
    # 3. Substring match (prefer shortest title containing query)
    partials = [n for n in nodes if q_low in n.title.lower() or (q_norm and q_norm in _normalize_title(n.title))]
    if partials:
        partials.sort(key=lambda x: len(x.title))
        return partials[0]
    return None


def _upsert_edge(
    db: Session,
    source_id: str,
    target_id: str,
    relation_type: str,
    evidence: str,
    weight: float = 0.9,
    created_by: str = "ai",
) -> tuple[KnowledgeEdgeORM, str]:
    rel = relation_type if relation_type in VALID_RELATIONS else "RELATES_TO"
    existing = (
        db.query(KnowledgeEdgeORM)
        .filter(
            (
                (KnowledgeEdgeORM.source_id == source_id)
                & (KnowledgeEdgeORM.target_id == target_id)
            )
            | (
                (KnowledgeEdgeORM.source_id == target_id)
                & (KnowledgeEdgeORM.target_id == source_id)
            )
        )
        .first()
    )
    if existing:
        existing.source_id = source_id
        existing.target_id = target_id
        existing.relation_type = rel
        existing.evidence = evidence.strip()
        existing.weight = float(weight)
        existing.confirmed = True
        db.commit()
        db.refresh(existing)
        return existing, "updated_existing_edge"

    edge = KnowledgeEdgeORM(
        id=f"e-{uuid.uuid4().hex[:10]}",
        source_id=source_id,
        target_id=target_id,
        relation_type=rel,
        weight=float(weight),
        evidence=evidence.strip(),
        created_by=created_by,
        confirmed=True,
        created_at=datetime.utcnow().strftime("%Y-%m-%d"),
    )
    db.add(edge)
    db.commit()
    db.refresh(edge)
    return edge, "created_new_edge"


async def _generate_evidence_if_missing(
    db: Session, source_title: str, source_summary: str, target_node: KnowledgeNodeORM, rel_type: str
) -> str:
    """When a legacy MCP call omits `evidence`, ask LLM or build a meaningful summary-based explanation."""
    prompt = (
        f"请用一句简洁精准的中文（20~45字）说明以下两条知识之间的「{rel_type}」关系依据，不要客套或前缀：\n"
        f"- 源知识：{source_title}（{source_summary[:120]}）\n"
        f"- 目标知识：{target_node.title}（{(target_node.summary or '')[:120]}）"
    )
    llm_ev = await call_chat_llm(
        db,
        "extractLlm",
        [{"role": "user", "content": prompt}],
        json_mode=False,
    )
    if llm_ev and llm_ev.strip():
        return llm_ev.strip().strip('"“”')[:160]
    target_hint = (target_node.summary or target_node.title)[:48]
    return f"与《{target_node.title}》（{target_hint}）在核心观点与实践方法上相互呼应。"


def _resolve_client_name(
    x_mcp_client: Optional[str],
    session_id: Optional[str],
    user_agent: Optional[str],
) -> str:
    if x_mcp_client and x_mcp_client.strip():
        return x_mcp_client.strip()
    if session_id and session_id in _SESSION_CLIENTS:
        return _SESSION_CLIENTS[session_id]
    ua_head = (user_agent or "").split("/")[0].strip()
    generic_uas = {"", "node", "undici", "python-httpx", "axios", "fetch", "mozilla", "curl"}
    if ua_head.lower() in generic_uas:
        return "MCP 智能体"
    return ua_head


async def execute_mcp_tool(
    db: Session, tool_name: str, args: Dict[str, Any], client_name: str = "MCP 智能体"
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    result: Dict[str, Any]
    summary = ""
    broadcast_info: Optional[tuple[str, str, Optional[str]]] = None

    if tool_name == "ask_knowledge":
        query = str(args.get("query") or "").strip()
        depth = int(args.get("depth") or 2)
        result = await run_graph_rag(db, query, depth=depth)
        summary = f'query="{query[:60]}" → 激活 {len(result["activatedNodeIds"])} 节点'

    elif tool_name == "list_nodes":
        status = str(args.get("status") or "published")
        node_type = args.get("type")
        domain = args.get("domain")
        tag = (args.get("tag") or "").strip().lower()
        keyword = (args.get("keyword") or "").strip().lower()
        limit = max(1, min(100, int(args.get("limit") or 30)))

        q = db.query(KnowledgeNodeORM)
        if status != "all":
            q = q.filter(KnowledgeNodeORM.status == status)
        if node_type:
            q = q.filter(KnowledgeNodeORM.type == node_type)
        if domain:
            q = q.filter(KnowledgeNodeORM.domain == domain)
        rows = q.order_by(KnowledgeNodeORM.updated_at.desc()).all()
        filtered = []
        for n in rows:
            if tag and not any(tag in str(t).lower() for t in (n.tags or [])):
                continue
            if keyword and keyword not in f"{n.title} {n.summary}".lower():
                continue
            filtered.append(n)
        items = [
            {
                "id": n.id,
                "title": n.title,
                "type": n.type,
                "domain": n.domain,
                "status": n.status,
                "tags": n.tags or [],
                "summary": n.summary,
                "updatedAt": n.updated_at,
            }
            for n in filtered[:limit]
        ]
        result = {"total": len(filtered), "returned": len(items), "nodes": items}
        summary = f"列举节点 status={status} → 返回 {len(items)}/{len(filtered)} 条"

    elif tool_name == "ingest_raw":
        content = str(args.get("content") or "").strip()
        source_hint = str(args.get("source_hint") or f"MCP · {client_name}")
        auto_publish = bool(args.get("auto_publish", True))
        preview = await preview_ingestion(db, content, source_hint=source_hint)
        node_data = {**preview["proposedNode"], "status": "published" if auto_publish else "inbox"}
        committed = await commit_ingestion(
            db, node_data, preview["proposedEdges"], preview.get("rawChunks", [])
        )
        result = {
            "status": "saved",
            "usedLlm": preview["usedLlm"],
            "node": committed["node"],
            "createdEdgesCount": len(committed["edges"]),
            "conflictAlert": preview.get("conflictAlert"),
        }
        summary = f'入库「{committed["node"]["title"][:36]}」(+{len(committed["edges"])} 边)'
        broadcast_info = ("node_created", f'MCP 新增卡片「{committed["node"]["title"][:24]}」', committed["node"]["id"])

    elif tool_name == "save_structured_note":
        model_cfg = get_model_settings(db)
        if not model_cfg.get("allowMcpStructuredBypass", True):
            return {"error": "后台模型配置中已关闭 MCP 双通道直写，请改用 ingest_raw。"}

        title = str(args["title"]).strip()
        note_summary = str(args.get("summary", "")).strip()
        note_content = str(args.get("content", "")).strip()
        note_type = str(args.get("type", "note"))
        if note_type not in VALID_TYPES:
            note_type = "note"
        domain = str(args.get("domain", "认知与决策"))
        tags = [str(t) for t in (args.get("tags") or ["MCP协同"])]
        status = str(args.get("status", "published"))
        if status not in ("published", "inbox"):
            status = "published"

        # Resolve structured `links` (preferred) + legacy `related_titles`
        normalized_links: List[Dict[str, Any]] = []
        for lk in args.get("links") or []:
            if not isinstance(lk, dict):
                continue
            target_node = _find_node_by_name_or_id(db, str(lk.get("target") or ""))
            if not target_node:
                continue
            rel = str(lk.get("relation_type") or "RELATES_TO")
            if rel not in VALID_RELATIONS:
                rel = "RELATES_TO"
            ev = str(lk.get("evidence") or "").strip()
            if not ev:
                ev = await _generate_evidence_if_missing(db, title, note_summary, target_node, rel)
            normalized_links.append(
                {
                    "targetNodeId": target_node.id,
                    "relationType": rel,
                    "confidence": 0.92,
                    "evidence": ev,
                }
            )

        existing_targets = {x["targetNodeId"] for x in normalized_links}
        for rt in args.get("related_titles") or []:
            target_node = _find_node_by_name_or_id(db, str(rt))
            if not target_node or target_node.id in existing_targets:
                continue
            ev = await _generate_evidence_if_missing(db, title, note_summary, target_node, "RELATES_TO")
            normalized_links.append(
                {
                    "targetNodeId": target_node.id,
                    "relationType": "RELATES_TO",
                    "confidence": 0.88,
                    "evidence": ev,
                }
            )
            existing_targets.add(target_node.id)

        # Deduplication / Upsert check by normalized title to prevent duplicate nodes!
        existing_node = None
        norm_new = _normalize_title(title)
        if norm_new:
            for n in db.query(KnowledgeNodeORM).all():
                if _normalize_title(n.title) == norm_new:
                    existing_node = n
                    break

        if existing_node:
            today = datetime.utcnow().strftime("%Y-%m-%d")
            existing_node.title = title
            if note_summary:
                existing_node.summary = note_summary
            if note_content:
                existing_node.content = note_content
            existing_node.type = note_type
            existing_node.domain = domain
            existing_node.tags = list(dict.fromkeys([*(existing_node.tags or []), *tags]))
            if args.get("quote"):
                existing_node.quote = str(args["quote"])
            if args.get("author"):
                existing_node.author = str(args["author"])
            if args.get("url"):
                existing_node.url = str(args["url"])
            existing_node.status = status
            existing_node.updated_at = today
            existing_node.embedding = await embed_text(
                db, f"{existing_node.title}\n{existing_node.summary}\n{existing_node.content[:3000]}"
            )
            db.commit()
            db.refresh(existing_node)

            synced_edges = []
            for lk in normalized_links:
                if lk["targetNodeId"] == existing_node.id:
                    continue
                edge, _ = _upsert_edge(
                    db,
                    existing_node.id,
                    lk["targetNodeId"],
                    lk["relationType"],
                    lk["evidence"],
                    weight=lk["confidence"],
                    created_by="ai",
                )
                synced_edges.append(serialize_edge(edge))

            result = {
                "status": "updated_existing",
                "message": "检测到同名已有节点，已自动更新原节点并同步关联边（未创建重复节点）。",
                "node": serialize_node(existing_node),
                "edges": synced_edges,
            }
            summary = f'防重更新「{existing_node.title[:30]}」(+{len(synced_edges)} 边)'
            broadcast_info = ("node_updated", f'MCP 更新卡片「{existing_node.title[:24]}」', existing_node.id)
        else:
            committed = await commit_ingestion(
                db,
                {
                    "type": note_type,
                    "title": title,
                    "summary": note_summary,
                    "content": note_content,
                    "quote": args.get("quote"),
                    "author": args.get("author"),
                    "url": args.get("url"),
                    "tags": tags,
                    "domain": domain,
                    "source": f"MCP · {client_name}",
                    "status": status,
                },
                normalized_links,
            )
            result = {
                "status": "saved_direct",
                "bypassedBackendLlm": True,
                "node": committed["node"],
                "edges": committed["edges"],
            }
            summary = f'直写「{committed["node"]["title"][:30]}」(+{len(committed["edges"])} 边)'
            broadcast_info = ("node_created", f'MCP 新增卡片「{committed["node"]["title"][:24]}」', committed["node"]["id"])

    elif tool_name == "update_node":
        target_q = str(args.get("node_id_or_title") or "")
        node = _find_node_by_name_or_id(db, target_q)
        if not node:
            result = {"ok": False, "error": f"未找到节点：{target_q}"}
            summary = f'update_node 未命中 "{target_q}"'
        else:
            today = datetime.utcnow().strftime("%Y-%m-%d")
            for field in ("title", "summary", "content", "domain", "quote", "status"):
                if field in args and args[field] is not None:
                    setattr(node, field, str(args[field]))
            if args.get("type") in VALID_TYPES:
                node.type = str(args["type"])
            if isinstance(args.get("tags"), list):
                node.tags = [str(t) for t in args["tags"]]
            if isinstance(args.get("append_evolution"), dict) and args["append_evolution"].get("text"):
                ev_list = list(node.evolution or [])
                ev_list.append(
                    {
                        "id": f"ev-{uuid.uuid4().hex[:8]}",
                        "date": today,
                        "text": str(args["append_evolution"]["text"]),
                        "context": str(args["append_evolution"].get("context") or f"MCP · {client_name}"),
                    }
                )
                node.evolution = ev_list
            node.updated_at = today
            node.embedding = await embed_text(
                db, f"{node.title}\n{node.summary}\n{(node.content or '')[:3000]}"
            )
            db.commit()
            db.refresh(node)
            result = {"ok": True, "node": serialize_node(node)}
            summary = f'更新节点「{node.title[:30]}」'
            broadcast_info = ("node_updated", f'MCP 更新卡片「{node.title[:24]}」', node.id)

    elif tool_name == "link_nodes":
        src_q = str(args.get("source") or "")
        tgt_q = str(args.get("target") or "")
        rel_type = str(args.get("relation_type") or "RELATES_TO")
        evidence = str(args.get("evidence") or "").strip()
        weight = float(args.get("weight") or 0.9)

        src = _find_node_by_name_or_id(db, src_q)
        tgt = _find_node_by_name_or_id(db, tgt_q)
        if not src or not tgt:
            result = {
                "ok": False,
                "error": f"节点匹配失败：source={src.title if src else '未找到(' + src_q + ')'}, target={tgt.title if tgt else '未找到(' + tgt_q + ')'}",
            }
            summary = f'link_nodes 节点未命中'
        elif src.id == tgt.id:
            result = {"ok": False, "error": "源节点与目标节点不能相同"}
            summary = "link_nodes 拒绝自环"
        else:
            if not evidence:
                evidence = await _generate_evidence_if_missing(db, src.title, src.summary, tgt, rel_type)
            edge, action = _upsert_edge(
                db, src.id, tgt.id, rel_type, evidence, weight=weight, created_by="user"
            )
            result = {
                "ok": True,
                "action": action,
                "sourceTitle": src.title,
                "targetTitle": tgt.title,
                "edge": serialize_edge(edge),
            }
            summary = f'{src.title[:16]} --[{edge.relation_type}]--> {tgt.title[:16]}'
            broadcast_info = (
                "edge_upserted",
                f'MCP 关联：{src.title[:14]} → {tgt.title[:14]}',
                src.id,
            )

    elif tool_name == "unlink_nodes":
        edge_id = args.get("edge_id")
        edge = db.get(KnowledgeEdgeORM, str(edge_id)) if edge_id else None
        if not edge and args.get("source") and args.get("target"):
            src = _find_node_by_name_or_id(db, str(args["source"]))
            tgt = _find_node_by_name_or_id(db, str(args["target"]))
            if src and tgt:
                edge = (
                    db.query(KnowledgeEdgeORM)
                    .filter(
                        (
                            (KnowledgeEdgeORM.source_id == src.id)
                            & (KnowledgeEdgeORM.target_id == tgt.id)
                        )
                        | (
                            (KnowledgeEdgeORM.source_id == tgt.id)
                            & (KnowledgeEdgeORM.target_id == src.id)
                        )
                    )
                    .first()
                )
        if not edge:
            result = {"ok": False, "error": "未找到匹配的关联边"}
            summary = "unlink_nodes 未命中"
        else:
            deleted_id = edge.id
            db.delete(edge)
            db.commit()
            result = {"ok": True, "deletedEdgeId": deleted_id}
            summary = f"删除关联边 {deleted_id}"
            broadcast_info = ("edge_deleted", "MCP 已删除 1 条关联边", None)

    elif tool_name == "merge_nodes":
        keep = _find_node_by_name_or_id(db, str(args.get("keep") or ""))
        drop = _find_node_by_name_or_id(db, str(args.get("drop") or ""))
        if not keep or not drop or keep.id == drop.id:
            result = {"ok": False, "error": "未能定位两个不同的有效节点，请先用 list_nodes 确认 ID"}
            summary = "merge_nodes 参数无效"
        else:
            drop_title = drop.title
            merged = merge_nodes_in_db(db, keep.id, drop.id)
            result = {
                "ok": True,
                "keptNode": serialize_node(merged) if merged else None,
                "droppedTitle": drop_title,
            }
            summary = f"合并「{drop_title[:18]}」→「{keep.title[:18]}」"
            broadcast_info = ("nodes_merged", f'MCP 合并重复节点至「{keep.title[:20]}」', keep.id)

    elif tool_name == "delete_node":
        targets: List[str] = []
        if args.get("node_id_or_title"):
            targets.append(str(args["node_id_or_title"]))
        if isinstance(args.get("node_ids_or_titles"), list):
            targets.extend(str(x) for x in args["node_ids_or_titles"] if x)

        if not targets:
            result = {"ok": False, "error": "请提供 node_id_or_title 或 node_ids_or_titles"}
            summary = "delete_node 缺少参数"
        else:
            deleted_items = []
            not_found = []
            total_edges_removed = 0
            for q in targets:
                node = _find_node_by_name_or_id(db, q)
                if not node:
                    not_found.append(q)
                    continue
                nid, ntitle = node.id, node.title
                removed_edges = (
                    db.query(KnowledgeEdgeORM)
                    .filter(
                        (KnowledgeEdgeORM.source_id == nid)
                        | (KnowledgeEdgeORM.target_id == nid)
                    )
                    .delete()
                )
                db.query(DocumentChunkORM).filter(DocumentChunkORM.node_id == nid).delete()
                db.delete(node)
                total_edges_removed += int(removed_edges or 0)
                deleted_items.append({"id": nid, "title": ntitle, "deletedEdges": int(removed_edges or 0)})

            db.commit()
            if not deleted_items:
                result = {"ok": False, "error": f"未找到匹配节点：{', '.join(not_found)}"}
                summary = f"delete_node 未命中"
            else:
                result = {
                    "ok": True,
                    "deletedCount": len(deleted_items),
                    "deletedEdgesCount": total_edges_removed,
                    "deleted": deleted_items,
                    "notFound": not_found,
                }
                titles_str = "、".join(d["title"][:16] for d in deleted_items[:3])
                summary = f"删除 {len(deleted_items)} 个节点（{titles_str}）及 {total_edges_removed} 条边"
                broadcast_info = (
                    "node_deleted",
                    f"MCP 已删除「{titles_str}」({len(deleted_items)} 节点)",
                    None,
                )

    elif tool_name == "ingest_url":
        url = str(args.get("url") or "").strip()
        user_thought = str(args.get("user_thought") or "").strip()
        auto_publish = bool(args.get("auto_publish", False))
        parsed = await parse_url(url)
        if user_thought:
            parsed.text = f"### 个人想法\n{user_thought}\n\n### 原文提炼\n{parsed.text}"
        preview = await preview_ingestion(
            db, parsed.text, parsed_doc=parsed, source_hint=f"MCP URL · {client_name}"
        )
        node_data = {**preview["proposedNode"], "status": "published" if auto_publish else "inbox"}
        committed = await commit_ingestion(
            db, node_data, preview["proposedEdges"], preview.get("rawChunks", [])
        )
        result = {"status": "saved", "node": committed["node"], "edges": committed["edges"]}
        summary = f'url="{url[:45]}" → {"主星图" if auto_publish else "Inbox"}'
        broadcast_info = ("node_created", f'MCP 抓取文章「{committed["node"]["title"][:22]}」', committed["node"]["id"])

    elif tool_name == "find_connections":
        ca = str(args.get("concept_a") or "")
        cb = str(args.get("concept_b") or "")
        na = _find_node_by_name_or_id(db, ca)
        nb = _find_node_by_name_or_id(db, cb)
        if not na or not nb:
            result = {"found": False, "message": f"未找到节点：{ca} 或 {cb}"}
            summary = f'"{ca}" ↔ "{cb}" 未命中节点'
        else:
            path = find_shortest_path(db, na.id, nb.id)
            if not path:
                result = {"found": False, "start": na.title, "end": nb.title}
                summary = f'"{na.title}" ↔ "{nb.title}" 暂无连通路径'
            else:
                node_ids, edge_ids = path
                nodes_by_id = {n.id: n for n in db.query(KnowledgeNodeORM).all()}
                edges_by_id = {e.id: e for e in db.query(KnowledgeEdgeORM).all()}
                result = {
                    "found": True,
                    "hops": len(node_ids) - 1,
                    "path": [
                        {"id": nid, "title": nodes_by_id[nid].title}
                        for nid in node_ids
                        if nid in nodes_by_id
                    ],
                    "relations": [
                        serialize_edge(edges_by_id[eid])
                        for eid in edge_ids
                        if eid in edges_by_id
                    ],
                }
                summary = f'"{na.title}" ↔ "{nb.title}" 发现 {len(node_ids) - 1} 跳路径'

    elif tool_name == "explore_node":
        q = str(args.get("query_or_id") or "")
        hops = int(args.get("hops") or 1)
        node = _find_node_by_name_or_id(db, q)
        if not node:
            result = {"found": False, "message": f"未找到匹配节点：{q}"}
            summary = f'explore "{q}" 未命中'
        else:
            nids, eids = get_k_hop_subgraph(db, [node.id], hops=hops, max_nodes=12)
            neighbors = [
                serialize_node(n)
                for n in db.query(KnowledgeNodeORM)
                .filter(KnowledgeNodeORM.id.in_(nids))
                .all()
                if n.id != node.id
            ]
            rel_edges = [
                serialize_edge(e)
                for e in db.query(KnowledgeEdgeORM)
                .filter(KnowledgeEdgeORM.id.in_(eids))
                .all()
            ]
            result = {
                "found": True,
                "node": serialize_node(node),
                "neighbors": neighbors,
                "edges": rel_edges,
            }
            summary = f'探索「{node.title}」({hops}-hop, {len(neighbors)} 邻居)'

    elif tool_name == "get_daily_review":
        count = max(1, min(10, int(args.get("count") or 3)))
        cards = (
            db.query(KnowledgeNodeORM)
            .filter(KnowledgeNodeORM.status == "published")
            .order_by(KnowledgeNodeORM.updated_at.asc())
            .limit(count)
            .all()
        )
        result = {
            "count": len(cards),
            "cards": [
                {
                    "id": c.id,
                    "title": c.title,
                    "type": c.type,
                    "domain": c.domain,
                    "quote": c.quote,
                    "summary": c.summary,
                }
                for c in cards
            ],
        }
        summary = f"拉取 {len(cards)} 张每日回顾卡片"

    elif tool_name == "get_graph_health":
        all_nodes = db.query(KnowledgeNodeORM).all()
        pub_nodes = [n for n in all_nodes if n.status == "published"]
        inbox_nodes = [n for n in all_nodes if n.status == "inbox"]
        all_edges = db.query(KnowledgeEdgeORM).all()
        g = build_nx_graph(pub_nodes, all_edges)
        orphans = [
            {"id": n.id, "title": n.title, "domain": n.domain}
            for n in pub_nodes
            if g.degree(n.id) == 0
        ]
        # Detect duplicate/similar normalized titles
        buckets: Dict[str, List[KnowledgeNodeORM]] = {}
        for n in pub_nodes:
            key = _normalize_title(n.title)
            buckets.setdefault(key, []).append(n)
        duplicates = [
            [{"id": x.id, "title": x.title} for x in grp]
            for grp in buckets.values()
            if len(grp) > 1
        ]
        unconfirmed = [serialize_edge(e) for e in all_edges if not e.confirmed]
        hubs = sorted(
            [{"id": n.id, "title": n.title, "degree": int(g.degree(n.id))} for n in pub_nodes],
            key=lambda x: x["degree"],
            reverse=True,
        )[:5]
        result = {
            "publishedNodes": len(pub_nodes),
            "inboxNodes": len(inbox_nodes),
            "totalEdges": len(all_edges),
            "orphanNodes": orphans,
            "duplicateGroups": duplicates,
            "unconfirmedEdges": unconfirmed,
            "topHubs": hubs,
        }
        summary = f"图谱体检：孤岛 {len(orphans)} · 重复组 {len(duplicates)} · 待审 {len(inbox_nodes)}"

    elif tool_name == "explore_communities":
        refresh = bool(args.get("refresh", False))
        comms = (
            await rebuild_communities(db, use_llm=True)
            if refresh
            else await get_or_build_communities(db)
        )
        result = {"count": len(comms), "refreshed": refresh, "communities": comms}
        summary = f'{"重算" if refresh else "查询"}智能社区 → 共 {len(comms)} 个社区'
        if refresh:
            broadcast_info = (
                "communities_rebuilt",
                f"MCP 重新聚类发现 {len(comms)} 个知识社区",
                None,
            )

    else:
        raise ValueError(f"Unknown MCP tool: {tool_name}")

    latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
    _record_mcp_log(db, client_name, tool_name, summary, latency_ms, status="ok")
    if broadcast_info:
        event_bus.publish(
            action=broadcast_info[0],
            summary=broadcast_info[1],
            source="mcp",
            node_id=broadcast_info[2],
        )
    return result


def _verify_mcp_auth(db: Session, authorization: Optional[str]) -> None:
    cfg = get_mcp_config(db)
    expected = cfg["token"]
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=401,
            detail="Missing Authorization: Bearer <token> header for MCP endpoint",
        )
    provided = authorization.split(" ", 1)[1].strip()
    if not secrets.compare_digest(provided, expected):
        raise HTTPException(status_code=403, detail="Invalid MCP Bearer token")


@mcp_router.get("/mcp")
async def mcp_streamable_info():
    return {
        "name": "MindWeave Knowledge Graph MCP Server",
        "protocolVersion": MCP_PROTOCOL_VERSION,
        "transport": "streamable-http",
        "status": "online",
        "tools": [t["name"] for t in MCP_TOOLS_SPEC],
    }


@mcp_router.post("/mcp")
async def mcp_jsonrpc_endpoint(
    request: Request,
    response: Response,
    authorization: Optional[str] = Header(default=None),
    x_mcp_client: Optional[str] = Header(default=None),
    mcp_session_id: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    _verify_mcp_auth(db, authorization)
    payload = await request.json()
    req_id = payload.get("id")
    method = payload.get("method", "")
    params = payload.get("params") or {}

    session_id = mcp_session_id or f"mw-sess-{uuid.uuid4().hex[:12]}"
    response.headers["Mcp-Session-Id"] = session_id

    if method == "initialize":
        client_info = params.get("clientInfo") or {}
        if isinstance(client_info, dict) and client_info.get("name"):
            _SESSION_CLIENTS[session_id] = str(client_info["name"])[:50]
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "serverInfo": {"name": "mindweave-knowledge-core", "version": "1.1.0"},
                "capabilities": {
                    "tools": {"listChanged": False},
                    "resources": {"subscribe": False, "listChanged": False},
                    "prompts": {"listChanged": False},
                },
            },
        }

    client_name = _resolve_client_name(
        x_mcp_client, session_id, request.headers.get("user-agent")
    )

    if method in ("notifications/initialized", "notifications/cancelled"):
        response.status_code = 202
        return Response(status_code=202)

    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}}

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": MCP_TOOLS_SPEC}}

    if method == "tools/call":
        tool_name = params.get("name", "")
        tool_args = params.get("arguments") or {}
        try:
            data = await execute_mcp_tool(db, tool_name, tool_args, client_name=client_name)
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(data, ensure_ascii=False, indent=2),
                        }
                    ],
                    "isError": False,
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": f"Tool error: {exc}"}],
                    "isError": True,
                },
            }

    if method == "resources/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"resources": MCP_RESOURCES_SPEC}}

    if method == "resources/read":
        uri = params.get("uri", "")
        if uri == "knowledge://graph/stats":
            pub_cnt = db.query(KnowledgeNodeORM).filter(KnowledgeNodeORM.status == "published").count()
            inbox_cnt = db.query(KnowledgeNodeORM).filter(KnowledgeNodeORM.status == "inbox").count()
            edge_cnt = db.query(KnowledgeEdgeORM).count()
            body = {
                "publishedNodes": pub_cnt,
                "inboxNodes": inbox_cnt,
                "edges": edge_cnt,
                "storageBackend": "PostgreSQL 16 + pgvector" if settings.is_postgres else "SQLite Dev",
            }
        elif uri == "knowledge://inbox/pending":
            pending = db.query(KnowledgeNodeORM).filter(KnowledgeNodeORM.status == "inbox").all()
            body = {"items": [serialize_node(n) for n in pending]}
        else:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32602, "message": f"Unknown resource URI: {uri}"},
            }
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": json.dumps(body, ensure_ascii=False, indent=2),
                    }
                ]
            },
        }

    if method == "prompts/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"prompts": MCP_PROMPTS_SPEC}}

    if method == "prompts/get":
        pname = params.get("name", "")
        pargs = params.get("arguments") or {}
        if pname == "capture_reading_note":
            text = (
                f"请先调用 ask_knowledge 或 list_nodes 检索与《{pargs.get('book_title', '')}》相关的既有节点，"
                f"再将以下读书心得提炼为原子卡片，调用 save_structured_note 写入知识图谱，并在 links 中填写准确的 relation_type 与具体中文 evidence：\n\n{pargs.get('raw_note', '')}"
            )
        elif pname == "garden_knowledge_graph":
            text = (
                "请调用 get_graph_health 检查我的个人知识图谱，列出孤岛节点、重复节点与待确认关系，"
                "并给出清晰的治理建议（可使用 link_nodes / merge_nodes / update_node 协助清理）。"
            )
        else:
            text = (
                f"请调用 ask_knowledge(query='{pargs.get('topic', '')}', depth=2) "
                f"并结合我的个人知识库，对比不同书籍的共识与认知冲突，严格标出引文来源。"
            )
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "messages": [{"role": "user", "content": {"type": "text", "text": text}}]
            },
        }

    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }
