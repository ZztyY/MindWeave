from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from ..models import KnowledgeCommunityORM, KnowledgeEdgeORM, KnowledgeNodeORM
from .community_service import match_communities_for_query
from .graph_service import find_shortest_path, get_k_hop_subgraph
from .llm_client import (
    call_chat_llm,
    cosine_similarity,
    embed_text,
    extract_json_object,
)


async def run_graph_rag(
    db: Session, query: str, depth: int = 2
) -> Dict[str, Any]:
    """
    Hybrid Graph-RAG Engine:
    1. Semantic vector recall (pgvector / cosine similarity) + keyword matching
    2. Multi-hop NetworkX subgraph expansion (1..depth hops) + optional path detection
    3. Synthesize strictly cited answer via configured Chat LLM (Plan A) OR deterministic structured synthesis fallback
    """
    nodes = (
        db.query(KnowledgeNodeORM)
        .filter(KnowledgeNodeORM.status == "published")
        .all()
    )
    edges = db.query(KnowledgeEdgeORM).all()
    node_map = {n.id: n for n in nodes}

    q_vec = await embed_text(db, query)
    q_lower = (query or "").lower()
    tokens = [
        t
        for t in re.findall(r"[\u4e00-\u9fa5]{2,4}|[a-z0-9_-]{2,}", q_lower)
        if len(t) >= 2
    ]

    # 1. Global Community Recall (Macro Graph-RAG layer)
    matched_communities = await match_communities_for_query(
        db, query, query_vec=q_vec, top_k=2
    )
    comm_boost_by_node: Dict[str, float] = {}
    for mc in matched_communities:
        for nid in mc.get("nodeIds", []):
            comm_boost_by_node[nid] = max(
                comm_boost_by_node.get(nid, 0.0), float(mc.get("score", 0.0)) * 0.22
            )

    # 2. Local Node Recall with Community Affinity Boost
    scored = []
    for n in nodes:
        vec_sim = cosine_similarity(
            q_vec, n.embedding if isinstance(n.embedding, list) else None
        )
        hay = f"{n.title} {n.summary} {n.content[:800]} {' '.join(n.tags or [])} {n.domain}".lower()
        kw = 0.0
        for tok in tokens:
            if tok in n.title.lower():
                kw += 0.32
            elif tok in hay:
                kw += 0.12
        comm_boost = comm_boost_by_node.get(n.id, 0.0)
        total = vec_sim * 0.62 + min(1.2, kw) + comm_boost
        scored.append((n, total))
    scored.sort(key=lambda x: x[1], reverse=True)

    top_hits = [n for n, s in scored[:5] if s > 0.08] or [n for n, _ in scored[:3]]
    seed_ids = [n.id for n in top_hits[:3]]

    # Check if user is asking for path/association between two mentioned nodes
    mentioned = [n for n in nodes if n.title.replace("《", "").replace("》", "").lower() in q_lower]
    path_node_ids: Optional[List[str]] = None
    analysis_type = "synthesis"
    if len(mentioned) >= 2:
        p = find_shortest_path(db, mentioned[0].id, mentioned[1].id)
        if p:
            path_node_ids = p[0]
            analysis_type = "path"
            seed_ids = list(dict.fromkeys([*path_node_ids, *seed_ids]))
    elif any(k in q_lower for k in ("冲突", "呼应", "对比", "关联", "关系")):
        analysis_type = "association"

    activated_node_ids, activated_edge_ids = get_k_hop_subgraph(
        db, seed_ids, hops=min(2, max(1, depth)), max_nodes=8
    )

    # Order cited nodes: top hits first, then key path/neighbors
    cited_nodes: List[KnowledgeNodeORM] = []
    for nid in list(dict.fromkeys([*(n.id for n in top_hits), *activated_node_ids]))[:6]:
        if nid in node_map:
            cited_nodes.append(node_map[nid])

    citations = [
        {
            "index": i + 1,
            "nodeId": n.id,
            "title": n.title,
            "type": n.type,
            "snippet": n.summary or n.content[:120],
        }
        for i, n in enumerate(cited_nodes)
    ]

    active_edges = [e for e in edges if e.id in set(activated_edge_ids)]
    edge_facts = []
    for e in active_edges[:10]:
        s = node_map.get(e.source_id)
        t = node_map.get(e.target_id)
        if s and t:
            edge_facts.append(
                f"{s.title} --[{e.relation_type}]--> {t.title}：{e.evidence}"
            )

    # Try configured Chat LLM (Plan A)
    context_cards = [
        {
            "citation": f"[{i + 1}]",
            "title": n.title,
            "type": n.type,
            "domain": n.domain,
            "summary": n.summary,
            "content_excerpt": (n.content or "")[:700],
            "evolution": n.evolution or [],
        }
        for i, n in enumerate(cited_nodes)
    ]

    comm_ctx = [
        {
            "community": mc["name"],
            "macroSummary": mc["summary"],
            "keywords": mc["keywords"],
            "memberCount": len(mc["nodeIds"]),
        }
        for mc in matched_communities
    ]

    llm_prompt = f"""你是用户的个人第二大脑（MindWeave 社区增强 Graph-RAG 关联分析引擎）。
请先从「命中的宏观知识社区综述」把握全局脉络，再结合「微观个人知识卡片」与「图谱语义关系边」给出有深度的回答。
请严格区分「来自用户个人知识库的证据（必须带 [1] [2] 脚标引用）」与「延伸建议」。

用户问题：{query}

命中的宏观知识社区综述（Louvain 自动聚类）：
{json.dumps(comm_ctx, ensure_ascii=False)}

召回的个人知识卡片：
{json.dumps(context_cards, ensure_ascii=False)}

激活的知识图谱语义关系边：
{json.dumps(edge_facts, ensure_ascii=False)}

请返回 JSON：
{{
  "fromVault": "严格基于上述社区综述、知识卡片和图谱关系生成的深度关联分析（Markdown，使用 [1] [2] 标注来源，禁止编造库里没有的笔记）",
  "aiExtension": "1~2句延伸洞察或可行动建议"
}}"""

    llm_raw = await call_chat_llm(
        db,
        "chatLlm",
        [
            {"role": "system", "content": "你是一位严谨的个人知识关联分析助手，只输出合法 JSON。"},
            {"role": "user", "content": llm_prompt},
        ],
        json_mode=True,
    )
    parsed_llm = extract_json_object(llm_raw) if llm_raw else None

    if parsed_llm and parsed_llm.get("fromVault"):
        return {
            "fromVault": str(parsed_llm["fromVault"]),
            "aiExtension": parsed_llm.get("aiExtension"),
            "citations": citations,
            "activatedNodeIds": activated_node_ids,
            "activatedEdgeIds": activated_edge_ids,
            "pathNodeIds": path_node_ids,
            "matchedCommunities": matched_communities,
            "analysisType": analysis_type,
            "usedLlm": True,
        }

    # Graceful local Graph-RAG synthesis when no Chat LLM API Key is configured yet
    lines: List[str] = []
    if matched_communities:
        mc0 = matched_communities[0]
        lines.append(
            f"**宏观社区定位（{mc0['name']}）**：{mc0['summary']}\n"
        )
    if path_node_ids and len(path_node_ids) >= 2:
        path_titles = " → ".join(
            f"**{node_map[nid].title}**" for nid in path_node_ids if nid in node_map
        )
        lines.append(
            f"在你的知识图谱中发现了 **{len(path_node_ids) - 1} 跳** 关联路径：{path_titles}\n"
        )
    else:
        lines.append(
            f"结合社区宏观召回与 {depth}-hop 图谱遍历，共激活 **{len(activated_node_ids)} 个节点** 与 **{len(activated_edge_ids)} 条语义边**：\n"
        )

    for c in citations[:4]:
        lines.append(f"- **{c['title']}** [{c['index']}]：{c['snippet']}")

    if edge_facts:
        lines.append("\n### 图谱语义关联依据")
        for ef in edge_facts[:4]:
            lines.append(f"- {ef}")

    return {
        "fromVault": "\n".join(lines),
        "aiExtension": (
            "可在「模型配置」中接入推理模型以获得更深入的跨书综合分析与观点推演。"
        ),
        "citations": citations,
        "activatedNodeIds": activated_node_ids,
        "activatedEdgeIds": activated_edge_ids,
        "pathNodeIds": path_node_ids,
        "matchedCommunities": matched_communities,
        "analysisType": analysis_type,
        "usedLlm": False,
    }


async def generate_collision_draft(
    db: Session, node_a_id: str, node_b_id: str
) -> Dict[str, Any]:
    """Generate an editable cross-domain spark card draft from two distant nodes (does NOT save yet)."""
    a = db.get(KnowledgeNodeORM, node_a_id)
    b = db.get(KnowledgeNodeORM, node_b_id)
    if not a or not b:
        raise ValueError("Selected collision nodes not found")

    prompt = f"""请将以下两个不同领域的个人知识节点进行跨界灵感碰撞，生成一张有启发性的中文「灵感卡片」草稿。

节点 A：{a.title}（领域：{a.domain}）
摘要：{a.summary}

节点 B：{b.title}（领域：{b.domain}）
摘要：{b.summary}

严格输出 JSON（不要附加任何多余说明）：
{{
  "title": "精炼有吸引力的跨界灵感标题（不超过30字）",
  "summary": "60字以内的核心洞察摘要",
  "content": "200~350字 Markdown 正文，包含：核心联想、打破的隐含假设、1条可落地实践建议，并自然引用 [[{a.title}]] 和 [[{b.title}]]",
  "tags": ["跨界碰撞", "标签2", "标签3"],
  "evidenceA": "一句具体中文说明该灵感如何受节点A启发",
  "evidenceB": "一句具体中文说明该灵感如何受节点B启发"
}}"""

    llm_raw = await call_chat_llm(
        db,
        "chatLlm",
        [
            {"role": "system", "content": "你是一位擅长跨学科类比与知识综合的思考伙伴，只输出合法 JSON。"},
            {"role": "user", "content": prompt},
        ],
        json_mode=True,
    )
    parsed = extract_json_object(llm_raw) if llm_raw else None

    if parsed and parsed.get("title"):
        return {
            "title": str(parsed["title"])[:100],
            "summary": str(parsed.get("summary") or "")[:240],
            "content": str(parsed.get("content") or ""),
            "tags": [str(t) for t in (parsed.get("tags") or ["跨界碰撞", "灵感"])][:4],
            "domain": a.domain,
            "evidenceA": str(parsed.get("evidenceA") or f"由《{a.title}》的核心思路迁移启发。"),
            "evidenceB": str(parsed.get("evidenceB") or f"与《{b.title}》的实践语境跨界结合。"),
        }

    # Clean fallback when LLM isn't configured
    question = f"将「{a.title}」的底层逻辑迁移到「{b.title}」的语境中，能提炼出什么反常识的新方法？"
    return {
        "title": f"跨界灵感：{a.title[:12]} × {b.title[:12]}",
        "summary": question,
        "content": (
            f"## 跨界核心联想\n\n{question}\n\n"
            f"- 来自 [[{a.title}]]：{a.summary}\n"
            f"- 来自 [[{b.title}]]：{b.summary}\n\n"
            f"## 实践思考\n尝试在下次决策或项目中，把两者的约束条件组合为一条可执行检查项。"
        ),
        "tags": ["跨界碰撞", "灵感"],
        "domain": a.domain,
        "evidenceA": f"提取《{a.title}》的核心原理作为跨界迁移起点。",
        "evidenceB": f"映射到《{b.title}》的场景中产生新的组合视角。",
    }


async def synthesize_domain_draft(
    db: Session, domain: str, community_id: Optional[str] = None
) -> str:
    topic_label = domain
    if community_id:
        comm = db.get(KnowledgeCommunityORM, community_id)
        if comm and comm.node_ids:
            topic_label = comm.name
            nodes = (
                db.query(KnowledgeNodeORM)
                .filter(
                    KnowledgeNodeORM.status == "published",
                    KnowledgeNodeORM.id.in_(comm.node_ids),
                )
                .all()
            )
        else:
            nodes = []
    else:
        nodes = (
            db.query(KnowledgeNodeORM)
            .filter(
                KnowledgeNodeORM.status == "published",
                KnowledgeNodeORM.domain == domain,
            )
            .all()
        )
    if not nodes:
        return f"# {topic_label}\n\n当前知识簇下暂无已发布知识卡片。"

    cards = [
        {"title": n.title, "summary": n.summary, "quote": n.quote}
        for n in nodes[:14]
    ]
    llm_raw = await call_chat_llm(
        db,
        "chatLlm",
        [
            {
                "role": "system",
                "content": "请基于用户的个人知识图谱社区节点，生成一篇结构清晰、有洞见的中文专题长文大纲（Markdown）。",
            },
            {
                "role": "user",
                "content": f"知识簇主题：{topic_label}\n个人知识卡片：{json.dumps(cards, ensure_ascii=False)}",
            },
        ],
        json_mode=False,
    )
    if llm_raw:
        return llm_raw

    quotes = [f"> “{n.quote}” —— {n.title}" for n in nodes if n.quote]
    return (
        f"# 专题深度综述：{topic_label}（基于你的 {len(nodes)} 张个人卡片合成）\n\n"
        f"## 一、核心命题主线\n"
        f"围绕 **{'、'.join(n.title for n in nodes[:3])}** 展开的个人知识沉淀。\n\n"
        f"## 二、论点骨架\n"
        + "\n".join(f"{i + 1}. **{n.title}**：{n.summary}" for i, n in enumerate(nodes))
        + (f"\n\n## 三、金句摘录\n" + "\n".join(quotes) if quotes else "")
    )
