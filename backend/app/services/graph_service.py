from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple

import networkx as nx
from sqlalchemy.orm import Session

from ..models import KnowledgeEdgeORM, KnowledgeNodeORM


def serialize_node(n: KnowledgeNodeORM) -> Dict[str, Any]:
    return {
        "id": n.id,
        "type": n.type,
        "title": n.title,
        "summary": n.summary or "",
        "content": n.content or "",
        "quote": n.quote,
        "tags": list(n.tags or []),
        "domain": n.domain or "认知与决策",
        "source": n.source,
        "author": n.author,
        "url": n.url,
        "rating": n.rating,
        "status": n.status or "published",
        "createdAt": n.created_at,
        "updatedAt": n.updated_at,
        "evolution": list(n.evolution or []),
    }


def serialize_edge(e: KnowledgeEdgeORM) -> Dict[str, Any]:
    return {
        "id": e.id,
        "sourceId": e.source_id,
        "targetId": e.target_id,
        "relationType": e.relation_type,
        "weight": float(e.weight or 0.85),
        "evidence": e.evidence or "",
        "createdBy": e.created_by or "ai",
        "confirmed": bool(e.confirmed),
        "createdAt": e.created_at,
    }


def build_nx_graph(
    nodes: List[KnowledgeNodeORM], edges: List[KnowledgeEdgeORM]
) -> nx.Graph:
    g = nx.Graph()
    for n in nodes:
        if n.status == "published":
            g.add_node(n.id, title=n.title, domain=n.domain, type=n.type)
    for e in edges:
        if g.has_node(e.source_id) and g.has_node(e.target_id):
            g.add_edge(
                e.source_id,
                e.target_id,
                edge_id=e.id,
                relation_type=e.relation_type,
                weight=e.weight,
                evidence=e.evidence,
            )
    return g


def find_shortest_path(
    db: Session, start_id: str, end_id: str
) -> Optional[Tuple[List[str], List[str]]]:
    nodes = db.query(KnowledgeNodeORM).all()
    edges = db.query(KnowledgeEdgeORM).all()
    g = build_nx_graph(nodes, edges)
    if not (g.has_node(start_id) and g.has_node(end_id)):
        return None
    try:
        node_path = nx.shortest_path(g, source=start_id, target=end_id)
    except nx.NetworkXNoPath:
        return None
    edge_ids: List[str] = []
    for i in range(len(node_path) - 1):
        data = g.get_edge_data(node_path[i], node_path[i + 1])
        if data and data.get("edge_id"):
            edge_ids.append(data["edge_id"])
    return node_path, edge_ids


def get_k_hop_subgraph(
    db: Session, seed_ids: List[str], hops: int = 1, max_nodes: int = 10
) -> Tuple[List[str], List[str]]:
    nodes = db.query(KnowledgeNodeORM).all()
    edges = db.query(KnowledgeEdgeORM).all()
    g = build_nx_graph(nodes, edges)
    visited: Set[str] = set(nid for nid in seed_ids if g.has_node(nid))
    frontier = set(visited)
    for _ in range(max(0, hops)):
        next_frontier: Set[str] = set()
        for nid in frontier:
            for nb in g.neighbors(nid):
                if nb not in visited and len(visited) < max_nodes:
                    visited.add(nb)
                    next_frontier.add(nb)
        frontier = next_frontier
        if not frontier or len(visited) >= max_nodes:
            break

    active_edges = [
        e.id
        for e in edges
        if e.source_id in visited and e.target_id in visited
    ]
    return list(visited), active_edges


def merge_nodes_in_db(db: Session, keep_id: str, drop_id: str) -> Optional[KnowledgeNodeORM]:
    keep = db.get(KnowledgeNodeORM, keep_id)
    drop = db.get(KnowledgeNodeORM, drop_id)
    if not keep or not drop or keep_id == drop_id:
        return None

    keep.content = f"{keep.content}\n\n### 合并自《{drop.title}》\n{drop.content}".strip()
    keep.tags = list(dict.fromkeys([*(keep.tags or []), *(drop.tags or [])]))
    keep.updated_at = datetime.utcnow().strftime("%Y-%m-%d")

    all_edges = db.query(KnowledgeEdgeORM).all()
    existing_pairs: Set[Tuple[str, str]] = set()
    for e in all_edges:
        if (e.source_id == keep_id and e.target_id == drop_id) or (
            e.source_id == drop_id and e.target_id == keep_id
        ):
            db.delete(e)
            continue
        if e.source_id != drop_id and e.target_id != drop_id:
            pair = tuple(sorted([e.source_id, e.target_id]))
            existing_pairs.add(pair)

    for e in all_edges:
        if e.source_id == drop_id or e.target_id == drop_id:
            if (e.source_id == keep_id and e.target_id == drop_id) or (
                e.source_id == drop_id and e.target_id == keep_id
            ):
                continue
            new_s = keep_id if e.source_id == drop_id else e.source_id
            new_t = keep_id if e.target_id == drop_id else e.target_id
            pair = tuple(sorted([new_s, new_t]))
            if new_s == new_t or pair in existing_pairs:
                db.delete(e)
            else:
                e.source_id = new_s
                e.target_id = new_t
                existing_pairs.add(pair)

    db.delete(drop)
    db.commit()
    db.refresh(keep)
    return keep


def export_obsidian_markdown(db: Session) -> str:
    nodes = (
        db.query(KnowledgeNodeORM)
        .filter(KnowledgeNodeORM.status == "published")
        .order_by(KnowledgeNodeORM.created_at.desc())
        .all()
    )
    edges = db.query(KnowledgeEdgeORM).all()
    node_map = {n.id: n for n in nodes}
    today = datetime.utcnow().strftime("%Y-%m-%d")
    header = (
        f"# MindWeave 个人知识图谱导出包（Obsidian 兼容格式）\n"
        f"> 导出时间：{today} · 共 {len(nodes)} 个已发布节点 · {len(edges)} 条语义边\n\n---\n\n"
    )
    blocks: List[str] = []
    for n in nodes:
        out_edges = [e for e in edges if e.source_id == n.id]
        links = []
        for e in out_edges:
            t = node_map.get(e.target_id)
            if t:
                links.append(f"- `{e.relation_type}` → [[{t.title}]]（{e.evidence}）")
        block = (
            f"### {n.title}\n"
            f"```yaml\n"
            f"id: {n.id}\n"
            f"type: {n.type}\n"
            f"domain: {n.domain}\n"
            f"tags: [{', '.join(n.tags or [])}]\n"
            f"created: {n.created_at}\n"
            f"```\n\n"
            f"{n.content}\n"
        )
        if links:
            block += "\n**图谱关系：**\n" + "\n".join(links) + "\n"
        block += "\n---"
        blocks.append(block)
    return header + "\n\n".join(blocks)
