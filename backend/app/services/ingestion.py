from __future__ import annotations

import json
import re
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from ..models import DocumentChunkORM, KnowledgeEdgeORM, KnowledgeNodeORM
from .graph_service import serialize_edge, serialize_node
from .llm_client import (
    call_chat_llm,
    cosine_similarity,
    embed_text,
    extract_json_object,
    get_model_settings,
)
from .parsers import ParsedDocument, chunk_text, extract_wiki_links

VALID_TYPES = {"book", "article", "note", "spark", "concept", "person"}
VALID_RELATIONS = {
    "DERIVED_FROM",
    "SUPPORTS",
    "CONTRADICTS",
    "EXTENDS",
    "INSPIRES",
    "RELATES_TO",
    "APPLIES_TO",
}


def _heuristic_domain(text: str) -> str:
    lower = (text or "").lower()
    if any(k in lower for k in ("agent", "mcp", "rag", "pgvector", "llm", "代码", "架构", "模型")):
        return "AI 与产品工程"
    if any(k in lower for k in ("复利", "反脆弱", "风险", "投资", "杠铃", "塔勒布", "纳瓦尔")):
        return "复杂系统与策略"
    if any(k in lower for k in ("刻意练习", "卡片盒", "笔记", "写作", "阅读", "心流", "费曼")):
        return "学习与知识管理"
    return "认知与决策"


def _heuristic_type(text: str, url: Optional[str] = None, fallback: str = "note") -> str:
    if url:
        return "article"
    if "《" in text and "》" in text and len(text) > 50:
        return "note"
    if "灵感" in text or "突然想到" in text or len(text) < 75:
        return "spark"
    return fallback if fallback in VALID_TYPES else "note"


async def recall_candidate_nodes(
    db: Session, query_text: str, top_k: int = 6
) -> List[Tuple[KnowledgeNodeORM, float]]:
    q_vec = await embed_text(db, query_text)
    nodes = (
        db.query(KnowledgeNodeORM)
        .filter(KnowledgeNodeORM.status == "published")
        .all()
    )
    q_lower = (query_text or "").lower()
    scored: List[Tuple[KnowledgeNodeORM, float]] = []
    for n in nodes:
        vec_sim = cosine_similarity(q_vec, n.embedding if isinstance(n.embedding, list) else None)
        hay = f"{n.title} {n.summary} {' '.join(n.tags or [])}".lower()
        kw_bonus = 0.0
        for tok in re.findall(r"[\u4e00-\u9fa5]{2,4}|[a-z0-9_-]{3,}", q_lower)[:30]:
            if tok in hay:
                kw_bonus += 0.08
        score = min(0.99, max(0.0, vec_sim * 0.72 + min(0.42, kw_bonus)))
        scored.append((n, score))
    scored.sort(key=lambda x: x[1], reverse=True)
    return scored[:top_k]


async def preview_ingestion(
    db: Session,
    raw_text: str,
    parsed_doc: Optional[ParsedDocument] = None,
    source_hint: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Ingestion Pipeline:
    1. Combine raw input / parsed file / parsed URL
    2. Recall top candidate existing nodes via vector + keyword matching
    3. Use configured Extract LLM (Plan A) to synthesize atomic card + semantic edges + conflict check
    4. Fall back gracefully to smart deterministic heuristic extractor if no API Key is configured yet
    """
    text = (parsed_doc.text if parsed_doc else raw_text or "").strip()
    url = parsed_doc.url if parsed_doc else None
    if not url:
        m = re.search(r"https?://[^\s]+", text)
        if m:
            url = m.group(0)

    chunks = parsed_doc.chunks if parsed_doc and parsed_doc.chunks else chunk_text(text)
    candidates = await recall_candidate_nodes(db, text[:2000], top_k=6)
    model_cfg = get_model_settings(db)
    auto_conflict = bool(model_cfg.get("autoConflictCheck", True))

    candidate_ctx = [
        {
            "id": n.id,
            "title": n.title,
            "type": n.type,
            "domain": n.domain,
            "summary": n.summary,
            "similarity": round(score, 2),
        }
        for n, score in candidates
    ]

    existing_domains = sorted(
        {
            n.domain
            for n in db.query(KnowledgeNodeORM).all()
            if n.domain and n.domain.strip()
        }
    ) or ["认知与决策", "复杂系统与策略", "学习与知识管理", "AI 与产品工程"]

    llm_prompt = f"""你是 MindWeave 个人知识图谱入库引擎。请将用户提供的内容拆解为 1 张原子知识卡片，并基于给定的“已有候选节点”抽取高质量图谱语义关系。

已有候选节点（JSON）：
{json.dumps(candidate_ctx, ensure_ascii=False)}

当前知识库已有领域参考：{', '.join(existing_domains)}（若内容贴合已有领域请优先复用；若是全新主题，可自由创建 4~8 字的精炼中文新领域名）。

待入库原始内容（标题提示：{parsed_doc.title if parsed_doc else '无'}）：
{text[:5000]}

请严格输出 JSON（不要附加任何解释文字），字段如下：
{{
  "type": "book|article|note|spark|concept|person",
  "title": "精炼中文标题（不超过36字）",
  "summary": "60字以内的核心摘要",
  "content": "整理后的清晰中文 Markdown 正文，可在文中自然引用 [[已有节点标题]]",
  "quote": "若原文有金句则提取一句，否则 null",
  "tags": ["标签1", "标签2", "标签3"],
  "domain": "所属领域（可复用已有领域或新建精炼领域名）",
  "proposedEdges": [
    {{
      "targetNodeId": "必须来自上面候选节点的 id",
      "relationType": "DERIVED_FROM|SUPPORTS|CONTRADICTS|EXTENDS|INSPIRES|RELATES_TO|APPLIES_TO",
      "evidence": "一句中文说明为何成立此关联",
      "confidence": 0.88
    }}
  ],
  "conflictAlert": null 或 {{
    "existingNodeId": "候选节点 id",
    "existingTitle": "候选节点标题",
    "kind": "conflict|duplicate",
    "reason": "说明冲突或重复原因"
  }}
}}"""

    llm_raw = await call_chat_llm(
        db,
        "extractLlm",
        [
            {"role": "system", "content": "你是一个严谨的中文知识图谱抽取引擎，只输出合法 JSON。"},
            {"role": "user", "content": llm_prompt},
        ],
        json_mode=True,
    )
    parsed_llm = extract_json_object(llm_raw) if llm_raw else None

    cand_map = {n.id: n for n, _ in candidates}
    used_llm = False

    if parsed_llm and parsed_llm.get("title"):
        used_llm = True
        node_type = parsed_llm.get("type", "note")
        if node_type not in VALID_TYPES:
            node_type = "note"
        proposed_node = {
            "type": node_type,
            "title": str(parsed_llm["title"])[:120],
            "summary": str(parsed_llm.get("summary") or text[:80])[:240],
            "content": str(parsed_llm.get("content") or text),
            "quote": parsed_llm.get("quote"),
            "tags": [str(t) for t in (parsed_llm.get("tags") or [])][:5] or ["新入库"],
            "domain": str(parsed_llm.get("domain") or _heuristic_domain(text)),
            "source": source_hint or (parsed_doc.source_label if parsed_doc else "对话式入库"),
            "author": parsed_doc.author if parsed_doc else None,
            "url": url,
        }
        proposed_edges = []
        for e in parsed_llm.get("proposedEdges") or []:
            tid = e.get("targetNodeId")
            rel = e.get("relationType", "RELATES_TO")
            if tid in cand_map and rel in VALID_RELATIONS:
                proposed_edges.append(
                    {
                        "targetNodeId": tid,
                        "targetTitle": cand_map[tid].title,
                        "relationType": rel,
                        "evidence": str(e.get("evidence") or "AI 语义关联抽取"),
                        "confidence": float(e.get("confidence") or 0.85),
                    }
                )
        conflict_alert = parsed_llm.get("conflictAlert") if auto_conflict else None
        if conflict_alert and conflict_alert.get("existingNodeId") not in cand_map:
            conflict_alert = None
    else:
        # Clean deterministic heuristic extraction when API key is not configured yet
        domain = _heuristic_domain(text)
        node_type = _heuristic_type(
            text, url=url, fallback=(parsed_doc.source_type if parsed_doc else "note")
        )
        if parsed_doc and parsed_doc.title:
            title = parsed_doc.title[:80]
        else:
            cleaned = re.sub(r"^(记一下|记录一下|灵感|读书心得|想法)[：:\s]*", "", text).strip()
            first_line = re.split(r"[。！？\n]", cleaned)[0] or cleaned
            prefix = "灵感：" if node_type == "spark" else "心得："
            title = prefix + (first_line[:30] + "…" if len(first_line) > 30 else first_line)

        proposed_edges = []
        # 1. Explicit [[wiki-links]] in uploaded Markdown
        wiki_titles = extract_wiki_links(text)
        if wiki_titles:
            all_pub = (
                db.query(KnowledgeNodeORM)
                .filter(KnowledgeNodeORM.status == "published")
                .all()
            )
            by_title = {n.title: n for n in all_pub}
            for wt in wiki_titles:
                if wt in by_title:
                    t = by_title[wt]
                    proposed_edges.append(
                        {
                            "targetNodeId": t.id,
                            "targetTitle": t.title,
                            "relationType": "RELATES_TO",
                            "evidence": f"从原文显式双链 [[{t.title}]] 自动解析建立关联。",
                            "confidence": 0.96,
                        }
                    )

        # 2. Vector & domain candidates
        for n, score in candidates[:3]:
            if any(pe["targetNodeId"] == n.id for pe in proposed_edges):
                continue
            rel = "SUPPORTS" if score > 0.35 else "RELATES_TO"
            if "冲突" in text or "反对" in text or "反过来" in text:
                rel = "EXTENDS" if n.id == "n-concept-sys12" else "SUPPORTS"
            proposed_edges.append(
                {
                    "targetNodeId": n.id,
                    "targetTitle": n.title,
                    "relationType": rel,
                    "evidence": f"与《{n.title}》在「{n.domain}」语境下高度语义相关，可形成知识互证。",
                    "confidence": round(min(0.95, max(0.76, 0.72 + score * 0.35)), 2),
                }
            )

        conflict_alert = None
        if auto_conflict and candidates:
            top_n, top_s = candidates[0]
            if top_s > 0.78:
                conflict_alert = {
                    "existingNodeId": top_n.id,
                    "existingTitle": top_n.title,
                    "kind": "duplicate",
                    "reason": f"检测到与既有节点《{top_n.title}》高度相似，建议作为延伸笔记挂载而非重复建概念。",
                }
            elif any(k in text for k in ("直觉", "系统1", "偏误")):
                conf_node = db.get(KnowledgeNodeORM, "n-concept-confirmation")
                if conf_node:
                    conflict_alert = {
                        "existingNodeId": conf_node.id,
                        "existingTitle": conf_node.title,
                        "kind": "conflict",
                        "reason": "检测到与过往《确认偏误》笔记对直觉可靠性的侧重存在张力，建议记录为认知演进。",
                    }

        tags = [domain.split("与")[0], "文件入库" if parsed_doc else "对话入库"]
        if node_type == "spark":
            tags.append("闪念")
        summary = (text[:85] + "…") if len(text) > 85 else text
        linked_md = (
            f"## 核心记录\n\n{text[:4000]}\n\n### 关联节点\n"
            + "\n".join(f"- [[{pe['targetTitle']}]]：{pe['evidence']}" for pe in proposed_edges)
        )
        proposed_node = {
            "type": node_type,
            "title": title,
            "summary": summary.replace("\n", " "),
            "content": linked_md,
            "quote": None,
            "tags": tags,
            "domain": domain,
            "source": source_hint or (parsed_doc.source_label if parsed_doc else "对话式入库"),
            "author": parsed_doc.author if parsed_doc else None,
            "url": url,
        }

    return {
        "id": f"preview-{uuid.uuid4().hex[:10]}",
        "status": "pending",
        "proposedNode": proposed_node,
        "proposedEdges": proposed_edges[:4],
        "conflictAlert": conflict_alert,
        "chunksCount": len(chunks),
        "rawChunks": chunks[:30],
        "usedLlm": used_llm,
    }


async def commit_ingestion(
    db: Session,
    node_data: Dict[str, Any],
    edges_data: List[Dict[str, Any]],
    raw_chunks: Optional[List[str]] = None,
) -> Dict[str, Any]:
    today = datetime.utcnow().strftime("%Y-%m-%d")
    node_id = f"n-{uuid.uuid4().hex[:10]}"
    emb = await embed_text(
        db,
        f"{node_data.get('title', '')}\n{node_data.get('summary', '')}\n{node_data.get('content', '')[:3000]}",
    )

    node = KnowledgeNodeORM(
        id=node_id,
        type=node_data.get("type", "note"),
        title=node_data["title"],
        summary=node_data.get("summary", ""),
        content=node_data.get("content", ""),
        quote=node_data.get("quote"),
        tags=node_data.get("tags", []),
        domain=node_data.get("domain", "认知与决策"),
        source=node_data.get("source"),
        author=node_data.get("author"),
        url=node_data.get("url"),
        rating=node_data.get("rating"),
        status=node_data.get("status", "published"),
        evolution=node_data.get("evolution", []),
        embedding=emb,
        created_at=today,
        updated_at=today,
    )
    db.add(node)

    created_edges: List[KnowledgeEdgeORM] = []
    for e in edges_data:
        tid = e.get("targetNodeId")
        if not tid or tid == node_id or not db.get(KnowledgeNodeORM, tid):
            continue
        edge = KnowledgeEdgeORM(
            id=f"e-{uuid.uuid4().hex[:10]}",
            source_id=node_id,
            target_id=tid,
            relation_type=e.get("relationType", "RELATES_TO"),
            weight=float(e.get("confidence", 0.85)),
            evidence=e.get("evidence", "入库自动关联"),
            created_by="ai",
            confirmed=True,
            created_at=today,
        )
        db.add(edge)
        created_edges.append(edge)

    # Persist document chunks for granular RAG retrieval
    for idx, ch in enumerate((raw_chunks or [])[:25]):
        ch_emb = await embed_text(db, ch)
        db.add(
            DocumentChunkORM(
                id=f"chk-{uuid.uuid4().hex[:10]}",
                node_id=node_id,
                chunk_index=idx,
                content=ch,
                embedding=ch_emb,
            )
        )

    db.commit()
    db.refresh(node)
    return {
        "node": serialize_node(node),
        "edges": [serialize_edge(e) for e in created_edges],
    }
