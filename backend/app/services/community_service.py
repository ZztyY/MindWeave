from __future__ import annotations

import json
import re
from collections import Counter
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import networkx as nx
from sqlalchemy.orm import Session

from ..models import KnowledgeCommunityORM, KnowledgeEdgeORM, KnowledgeNodeORM
from .graph_service import build_nx_graph
from .llm_client import (
    call_chat_llm,
    cosine_similarity,
    embed_text,
    extract_json_object,
)

COMMUNITY_PALETTE = [
    "#4F46E5",  # Indigo
    "#0D9488",  # Teal
    "#D97706",  # Amber
    "#E11D48",  # Rose
    "#7C3AED",  # Violet
    "#059669",  # Emerald
    "#2563EB",  # Blue
    "#C026D3",  # Fuchsia
]


def serialize_community(c: KnowledgeCommunityORM) -> Dict[str, Any]:
    return {
        "id": c.id,
        "name": c.name,
        "summary": c.summary or "",
        "keywords": list(c.keywords or []),
        "nodeIds": list(c.node_ids or []),
        "nodeCount": len(c.node_ids or []),
        "color": c.color or "#4F46E5",
        "internalEdges": int(c.internal_edges or 0),
        "modularity": round(float(c.modularity or 0.0), 3),
        "updatedAt": c.updated_at,
    }


def _heuristic_community_meta(
    member_nodes: List[KnowledgeNodeORM], idx: int
) -> Tuple[str, str, List[str]]:
    domain_counts = Counter(n.domain for n in member_nodes if n.domain)
    tag_counts = Counter(t for n in member_nodes for t in (n.tags or []))
    top_domain = domain_counts.most_common(1)[0][0] if domain_counts else f"知识星团 {idx + 1}"
    top_tags = [t for t, _ in tag_counts.most_common(5)]
    top_titles = [n.title for n in member_nodes[:3]]

    if len(member_nodes) == 1:
        n = member_nodes[0]
        return (
            f"独立主题：{n.title[:16]}",
            n.summary or f"包含节点《{n.title}》，尚未与其他社区形成高密度连线。",
            top_tags or [top_domain],
        )

    name = (
        f"{top_domain} · {top_tags[0]}"
        if top_tags and top_tags[0] not in top_domain
        else top_domain
    )
    summary = (
        f"由 {len(member_nodes)} 个紧密关联节点组成的知识社区，核心围绕「{'、'.join(top_titles)}」展开，"
        f"高频主题涵盖 {' / '.join(top_tags[:4]) if top_tags else top_domain}。"
    )
    return name[:40], summary, top_tags[:5]


async def _summarize_community_with_llm(
    db: Session,
    member_nodes: List[KnowledgeNodeORM],
    internal_edge_facts: List[str],
    idx: int,
) -> Tuple[str, str, List[str]]:
    fallback = _heuristic_community_meta(member_nodes, idx)
    if len(member_nodes) <= 1:
        return fallback

    node_briefs = [
        {"title": n.title, "type": n.type, "summary": (n.summary or "")[:120], "tags": (n.tags or [])[:4]}
        for n in member_nodes[:14]
    ]
    prompt = f"""以下是通过图谱 Louvain 社区发现算法自动聚出的一个个人知识社区（共 {len(member_nodes)} 个紧密相连的节点）。
请提炼这个社区的核心主题名称与宏观综述（用于 Graph-RAG 全局检索召回）。

社区成员节点：
{json.dumps(node_briefs, ensure_ascii=False)}

社区内部关键关系：
{json.dumps(internal_edge_facts[:10], ensure_ascii=False)}

严格输出 JSON（不要多余文字）：
{{
  "name": "精炼有洞见的中文社区名称（6~14字，例如：认知偏差与理性决策体系）",
  "summary": "80~140字宏观综述：概括这个知识簇的核心思想脉络、内部共识或张力，以及适用问题场景",
  "keywords": ["关键词1", "关键词2", "关键词3", "关键词4"]
}}"""

    raw = await call_chat_llm(
        db,
        "extractLlm",
        [
            {"role": "system", "content": "你是知识图谱社区归纳引擎，只输出合法 JSON。"},
            {"role": "user", "content": prompt},
        ],
        json_mode=True,
    )
    parsed = extract_json_object(raw) if raw else None
    if parsed and parsed.get("name") and parsed.get("summary"):
        kws = [str(k) for k in (parsed.get("keywords") or fallback[2])][:5]
        return str(parsed["name"])[:48], str(parsed["summary"])[:280], kws
    return fallback


async def rebuild_communities(
    db: Session, use_llm: bool = True
) -> List[Dict[str, Any]]:
    """
    Run Louvain community detection over published knowledge graph edges,
    generate AI macro summaries + vector embeddings, and persist into `knowledge_communities`.
    """
    nodes = (
        db.query(KnowledgeNodeORM)
        .filter(KnowledgeNodeORM.status == "published")
        .all()
    )
    edges = db.query(KnowledgeEdgeORM).all()
    if not nodes:
        db.query(KnowledgeCommunityORM).delete()
        db.commit()
        return []

    node_map = {n.id: n for n in nodes}
    g = build_nx_graph(nodes, edges)

    # Separate connected subgraph from isolated orphans so Louvain produces crisp dense clusters
    connected_nodes = [nid for nid in g.nodes if g.degree(nid) > 0]
    orphan_ids = [nid for nid in g.nodes if g.degree(nid) == 0]

    raw_clusters: List[List[str]] = []
    modularity_score = 0.0

    if len(connected_nodes) >= 2:
        sub_g = g.subgraph(connected_nodes)
        try:
            comms = list(
                nx.community.louvain_communities(
                    sub_g, weight="weight", resolution=1.05, seed=42
                )
            )
            modularity_score = float(nx.community.modularity(sub_g, comms, weight="weight"))
        except Exception:
            comms = [set(c) for c in nx.connected_components(sub_g)]

        # Sort clusters largest-first for stable visual hierarchy
        comms.sort(key=lambda c: len(c), reverse=True)
        for c in comms:
            # Sort member nodes inside cluster by degree desc (hubs first)
            ordered = sorted(list(c), key=lambda nid: sub_g.degree(nid), reverse=True)
            raw_clusters.append(ordered)
    elif len(connected_nodes) == 1:
        raw_clusters.append(connected_nodes)

    if orphan_ids:
        raw_clusters.append(orphan_ids)

    today = datetime.utcnow().strftime("%Y-%m-%d %H:%M")
    db.query(KnowledgeCommunityORM).delete()
    db.flush()

    results: List[Dict[str, Any]] = []
    for idx, member_ids in enumerate(raw_clusters):
        members = [node_map[nid] for nid in member_ids if nid in node_map]
        if not members:
            continue
        member_set = set(member_ids)
        internal_edges = [
            e for e in edges if e.source_id in member_set and e.target_id in member_set
        ]

        is_orphan_bucket = bool(orphan_ids and member_ids == orphan_ids and len(internal_edges) == 0)
        if is_orphan_bucket:
            name = "待连结孤岛区"
            summary = (
                f"包含 {len(members)} 个尚未连入主图的独立节点（"
                + "、".join(m.title for m in members[:3])
                + "），可在洞察体检中一键补链。"
            )
            keywords = ["待整理", "孤岛节点"]
            color = "#94A3B8"
        else:
            edge_facts = [
                f"{node_map[e.source_id].title} --[{e.relation_type}]--> {node_map[e.target_id].title}：{e.evidence}"
                for e in internal_edges[:12]
                if e.source_id in node_map and e.target_id in node_map
            ]
            if use_llm:
                name, summary, keywords = await _summarize_community_with_llm(
                    db, members, edge_facts, idx
                )
            else:
                name, summary, keywords = _heuristic_community_meta(members, idx)
            color = COMMUNITY_PALETTE[idx % len(COMMUNITY_PALETTE)]

        emb = await embed_text(db, f"{name}\n{summary}\n{' '.join(keywords)}")
        comm_orm = KnowledgeCommunityORM(
            id=f"comm-{idx + 1}",
            name=name,
            summary=summary,
            keywords=keywords,
            node_ids=member_ids,
            color=color,
            internal_edges=len(internal_edges),
            modularity=modularity_score,
            embedding=emb,
            updated_at=today,
        )
        db.add(comm_orm)
        results.append(serialize_community(comm_orm))

    db.commit()
    return results


async def get_or_build_communities(db: Session) -> List[Dict[str, Any]]:
    rows = db.query(KnowledgeCommunityORM).order_by(KnowledgeCommunityORM.id.asc()).all()
    if rows:
        return [serialize_community(r) for r in rows]
    # Fast initial build on first load (heuristic instant; user can click AI re-cluster anytime)
    return await rebuild_communities(db, use_llm=False)


async def match_communities_for_query(
    db: Session,
    query: str,
    query_vec: Optional[List[float]] = None,
    top_k: int = 2,
) -> List[Dict[str, Any]]:
    """
    Global Community Recall (Graph-RAG macro layer):
    Matches the user's question against persisted Louvain community summaries & embeddings.
    """
    rows = db.query(KnowledgeCommunityORM).all()
    if not rows:
        await rebuild_communities(db, use_llm=False)
        rows = db.query(KnowledgeCommunityORM).all()
    if not rows:
        return []

    q_vec = query_vec if query_vec is not None else await embed_text(db, query)
    q_low = (query or "").lower()
    tokens = [
        t
        for t in re.findall(r"[\u4e00-\u9fa5]{2,4}|[a-z0-9_-]{2,}", q_low)
        if len(t) >= 2
    ]

    scored: List[Tuple[KnowledgeCommunityORM, float]] = []
    for c in rows:
        if c.name == "待连结孤岛区":
            continue
        vec_sim = cosine_similarity(
            q_vec, c.embedding if isinstance(c.embedding, list) else None
        )
        hay = f"{c.name} {c.summary} {' '.join(c.keywords or [])}".lower()
        kw = 0.0
        for tok in tokens:
            if tok in (c.name or "").lower():
                kw += 0.28
            elif tok in hay:
                kw += 0.10
        score = min(0.99, max(0.0, vec_sim * 0.72 + min(0.6, kw)))
        scored.append((c, score))

    scored.sort(key=lambda x: x[1], reverse=True)
    matched = []
    for c, sc in scored[:top_k]:
        if sc > 0.06 or len(matched) == 0:
            matched.append(
                {
                    "id": c.id,
                    "name": c.name,
                    "summary": c.summary,
                    "keywords": list(c.keywords or []),
                    "nodeIds": list(c.node_ids or []),
                    "color": c.color,
                    "score": round(sc, 3),
                }
            )
    return matched
