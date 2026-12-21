import {
  IngestionPreview,
  KnowledgeEdge,
  KnowledgeNode,
  NodeType,
  ProposedEdge,
  QACitation,
  QAResult,
  RelationType,
} from '../types'

/**
 * Compute node degree map (number of connected edges per node)
 */
export function computeDegreeMap(
  nodes: KnowledgeNode[],
  edges: KnowledgeEdge[]
): Record<string, number> {
  const map: Record<string, number> = {}
  for (const n of nodes) map[n.id] = 0
  for (const e of edges) {
    if (map[e.sourceId] !== undefined) map[e.sourceId] += 1
    if (map[e.targetId] !== undefined) map[e.targetId] += 1
  }
  return map
}

/**
 * Get k-hop neighborhood (node IDs and edge IDs) around a root node
 */
export function getNeighborhood(
  rootId: string,
  edges: KnowledgeEdge[],
  hops: number = 1
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const visitedNodes = new Set<string>([rootId])
  const visitedEdges = new Set<string>()
  let frontier = new Set<string>([rootId])

  for (let h = 0; h < hops; h++) {
    const nextFrontier = new Set<string>()
    for (const e of edges) {
      if (frontier.has(e.sourceId)) {
        visitedEdges.add(e.id)
        if (!visitedNodes.has(e.targetId)) {
          visitedNodes.add(e.targetId)
          nextFrontier.add(e.targetId)
        }
      } else if (frontier.has(e.targetId)) {
        visitedEdges.add(e.id)
        if (!visitedNodes.has(e.sourceId)) {
          visitedNodes.add(e.sourceId)
          nextFrontier.add(e.sourceId)
        }
      }
    }
    frontier = nextFrontier
    if (frontier.size === 0) break
  }

  return { nodeIds: visitedNodes, edgeIds: visitedEdges }
}

/**
 * Find shortest path between two nodes via BFS
 */
export function findShortestPath(
  startId: string,
  endId: string,
  edges: KnowledgeEdge[]
): { nodeIds: string[]; edgeIds: string[] } | null {
  if (startId === endId) return { nodeIds: [startId], edgeIds: [] }

  const adj: Record<string, { next: string; edgeId: string }[]> = {}
  for (const e of edges) {
    if (!adj[e.sourceId]) adj[e.sourceId] = []
    if (!adj[e.targetId]) adj[e.targetId] = []
    adj[e.sourceId].push({ next: e.targetId, edgeId: e.id })
    adj[e.targetId].push({ next: e.sourceId, edgeId: e.id })
  }

  const queue: { node: string; path: string[]; edgePath: string[] }[] = [
    { node: startId, path: [startId], edgePath: [] },
  ]
  const visited = new Set<string>([startId])

  while (queue.length > 0) {
    const curr = queue.shift()!
    for (const neighbor of adj[curr.node] || []) {
      if (neighbor.next === endId) {
        return {
          nodeIds: [...curr.path, endId],
          edgeIds: [...curr.edgePath, neighbor.edgeId],
        }
      }
      if (!visited.has(neighbor.next)) {
        visited.add(neighbor.next)
        queue.push({
          node: neighbor.next,
          path: [...curr.path, neighbor.next],
          edgePath: [...curr.edgePath, neighbor.edgeId],
        })
      }
    }
  }
  return null
}

/**
 * Detect intent: conversational ingestion vs knowledge Q&A
 */
export function detectIntent(input: string): 'ingest' | 'qa' {
  const lower = input.toLowerCase()
  const ingestHints = [
    'http://',
    'https://',
    '记一下',
    '记录',
    '入库',
    '摘录',
    '读书心得',
    '刚读完',
    '刚看到',
    '灵感',
    '想法：',
    '笔记',
    '收藏',
    '存一下',
    '保存',
  ]
  const qaHints = [
    '?',
    '？',
    '哪些',
    '什么',
    '怎么',
    '分析',
    '关联',
    '对比',
    '呼应',
    '冲突',
    '建议',
    '查一下',
    '帮我找',
    '路径',
    '总结',
  ]

  let ingestScore = 0
  let qaScore = 0
  for (const h of ingestHints) if (lower.includes(h)) ingestScore += 2
  for (const h of qaHints) if (lower.includes(h)) qaScore += 2
  if (input.length > 110 && !lower.includes('？') && !lower.includes('?')) {
    ingestScore += 2
  }
  return ingestScore >= qaScore && ingestScore > 0 ? 'ingest' : 'qa'
}

/**
 * Simulate AI conversational ingestion extraction over the live knowledge graph
 */
export function buildIngestionPreview(
  rawInput: string,
  nodes: KnowledgeNode[]
): IngestionPreview {
  const published = nodes.filter((n) => n.status === 'published')
  const lower = rawInput.toLowerCase()

  // Determine type
  let type: NodeType = 'note'
  let domain = '认知与决策'
  let title = ''
  let source = '对话式入库'
  let url: string | undefined

  const urlMatch = rawInput.match(/https?:\/\/[^\s]+/)
  if (urlMatch) {
    url = urlMatch[0]
    type = 'article'
    source = '网页链接抓取'
    domain = 'AI 与产品工程'
  } else if (rawInput.includes('《') && rawInput.includes('》')) {
    type = 'note'
    const bookMatch = rawInput.match(/《([^》]+)》/)
    source = bookMatch ? `《${bookMatch[1]}》读书心得` : '读书心得'
  } else if (
    lower.includes('灵感') ||
    lower.includes('突然想到') ||
    rawInput.length < 75
  ) {
    type = 'spark'
    source = '对话灵感快捕'
  }

  // Domain classification
  if (
    lower.includes('agent') ||
    lower.includes('mcp') ||
    lower.includes('rag') ||
    lower.includes('ai') ||
    lower.includes('代码') ||
    lower.includes('产品')
  ) {
    domain = 'AI 与产品工程'
  } else if (
    lower.includes('复利') ||
    lower.includes('反脆弱') ||
    lower.includes('风险') ||
    lower.includes('投资') ||
    lower.includes('芒格') ||
    lower.includes('杠铃')
  ) {
    domain = '复杂系统与策略'
  } else if (
    lower.includes('学习') ||
    lower.includes('写作') ||
    lower.includes('笔记') ||
    lower.includes('阅读') ||
    lower.includes('练习')
  ) {
    domain = '学习与知识管理'
  }

  // Smart preset titles or generated title
  if (rawInput.includes('穷查理宝典') || rawInput.includes('多元思维模型')) {
    title = '《穷查理宝典》心得：多元思维模型与反过来想（Inversion）'
    domain = '认知与决策'
  } else if (url) {
    title = `文章精读：${url.replace(/^https?:\/\//, '').slice(0, 36)}`
  } else {
    const cleaned = rawInput
      .replace(/^(记一下|记录一下|灵感|读书心得|想法)[：:\s]*/i, '')
      .trim()
    const firstSentence = cleaned.split(/[。！？\n]/)[0] || cleaned
    title =
      (type === 'spark' ? '灵感：' : '心得：') +
      (firstSentence.length > 26
        ? firstSentence.slice(0, 26) + '…'
        : firstSentence)
  }

  // Extract keywords & match existing nodes for semantic edges
  const proposedEdges: ProposedEdge[] = []
  const keywordSignals: { terms: string[]; nodeId: string; rel: RelationType; evidence: string }[] = [
    {
      terms: ['系统1', '系统2', '直觉', '卡尼曼', '偏差', '误判', '逆向', '反过来想', '芒格'],
      nodeId: 'n-concept-sys12',
      rel: 'EXTENDS',
      evidence: '与双系统认知模型呼应，补充对抗直觉误判的思维工具。',
    },
    {
      terms: ['事前验尸', '失败', '逆向', '反过来想', '风险'],
      nodeId: 'n-concept-premortem',
      rel: 'SUPPORTS',
      evidence: '“反过来想（总是反过来想）”与事前验尸法在风险倒推上高度共振。',
    },
    {
      terms: ['第一性', '底层', '多元思维', '模型', '本质'],
      nodeId: 'n-concept-first-principles',
      rel: 'SUPPORTS',
      evidence: '强调回归跨学科底层原理而非表面经验类比。',
    },
    {
      terms: ['反脆弱', '波动', '黑天鹅', '杠铃', '风险'],
      nodeId: 'n-concept-barbell',
      rel: 'RELATES_TO',
      evidence: '与杠铃策略在非对称风险控制思路上形成互补。',
    },
    {
      terms: ['复利', '长期', '积累', '杠杆', '纳瓦尔'],
      nodeId: 'n-concept-compound',
      rel: 'SUPPORTS',
      evidence: '强化长期复利积累的底层规律。',
    },
    {
      terms: ['卡片盒', '双链', '笔记', '知识', '图谱'],
      nodeId: 'n-concept-zettelkasten',
      rel: 'APPLIES_TO',
      evidence: '与原子化卡片互链的个人知识沉淀方法直接关联。',
    },
    {
      terms: ['mcp', '协议', '多平台', 'claude', 'cursor'],
      nodeId: 'n-concept-mcp',
      rel: 'APPLIES_TO',
      evidence: '直接涉及 MCP 多平台工具协议与知识调用能力。',
    },
    {
      terms: ['rag', 'agent', '记忆', 'ai', '检索', '大模型'],
      nodeId: 'n-concept-graphrag',
      rel: 'EXTENDS',
      evidence: '深化 Graph-RAG 混合检索与 Agent 长期记忆实践。',
    },
    {
      terms: ['刻意练习', '反馈', '心流', '技能', '成长'],
      nodeId: 'n-book-peak',
      rel: 'SUPPORTS',
      evidence: '与刻意练习中通过高质量反馈构建心理表征的观点一致。',
    },
  ]

  for (const sig of keywordSignals) {
    if (sig.terms.some((t) => lower.includes(t))) {
      const target = published.find((n) => n.id === sig.nodeId)
      if (target && !proposedEdges.some((pe) => pe.targetNodeId === target.id)) {
        proposedEdges.push({
          targetNodeId: target.id,
          targetTitle: target.title,
          relationType: sig.rel,
          evidence: sig.evidence,
          confidence: Number((0.82 + Math.random() * 0.14).toFixed(2)),
        })
      }
    }
  }

  // Fallback: match same domain hub nodes so every ingestion demonstrates real graph linking
  if (proposedEdges.length === 0) {
    const fallback = published
      .filter((n) => n.domain === domain)
      .slice(0, 2)
    for (const target of fallback) {
      proposedEdges.push({
        targetNodeId: target.id,
        targetTitle: target.title,
        relationType: 'RELATES_TO',
        evidence: `语义向量相似度高（0.84），同属「${domain}」核心知识簇。`,
        confidence: 0.84,
      })
    }
  }

  // Detect optional conflict alert
  let conflictAlert: IngestionPreview['conflictAlert']
  if (lower.includes('系统1') || lower.includes('直觉') || lower.includes('相信直觉')) {
    conflictAlert = {
      existingNodeId: 'n-concept-confirmation',
      existingTitle: '确认偏误',
      reason: '检测到你曾记录“直觉容易触发确认偏误”，本次观点对直觉价值给出了不同侧重，已建议标记认知演进。',
      kind: 'conflict',
    }
  } else if (lower.includes('第一性原理')) {
    conflictAlert = {
      existingNodeId: 'n-concept-first-principles',
      existingTitle: '第一性原理',
      reason: '图谱中已存在核心概念《第一性原理》，建议作为延伸心得挂载，而非新建重复概念节点。',
      kind: 'duplicate',
    }
  }

  // Extract tags
  const tagPool = ['认知模型', '读书心得', '决策', '复杂系统', 'AI Agent', 'MCP', '知识管理', '灵感']
  const tags = tagPool.filter((t) => lower.includes(t.toLowerCase().slice(0, 2)))
  if (tags.length < 2) {
    tags.push(domain.split('与')[0], type === 'spark' ? '闪念' : '新入库')
  }

  const summary =
    rawInput.length > 72 ? rawInput.slice(0, 72).trim() + '…' : rawInput.trim()

  const linkedMarkdown =
    `## 核心记录\n\n${rawInput.trim()}\n\n### AI 自动关联建议\n` +
    proposedEdges.map((e) => `- [[${e.targetTitle}]]：${e.evidence}`).join('\n')

  return {
    id: `preview-${Date.now()}`,
    status: 'pending',
    proposedNode: {
      type,
      title,
      summary,
      content: linkedMarkdown,
      tags: Array.from(new Set(tags)).slice(0, 4),
      domain,
      source,
      url,
    },
    proposedEdges: proposedEdges.slice(0, 4),
    conflictAlert,
  }
}

/**
 * Simulate Hybrid Graph-RAG Q&A with real graph traversal & inline citations
 */
export function runGraphRAGQuery(
  query: string,
  nodes: KnowledgeNode[],
  edges: KnowledgeEdge[]
): QAResult {
  const published = nodes.filter((n) => n.status === 'published')
  const lower = query.toLowerCase()

  // Special case 1: Path discovery between two concepts
  if (
    (lower.includes('复利') && lower.includes('刻意练习')) ||
    lower.includes('隐藏关联') ||
    lower.includes('路径')
  ) {
    const start = published.find((n) => n.id === 'n-concept-compound')
    const end = published.find((n) => n.id === 'n-book-peak')
    if (start && end) {
      const path = findShortestPath(start.id, end.id, edges)
      const bridgeNode = published.find((n) => n.id === 'n-concept-zettelkasten')
      const sysNode = published.find((n) => n.id === 'n-concept-sys12')
      const cited = [start, end, bridgeNode, sysNode].filter(Boolean) as KnowledgeNode[]
      const activatedNodes = Array.from(
        new Set([...(path?.nodeIds || []), ...cited.map((c) => c.id)])
      )
      const activatedEdges = Array.from(
        new Set([
          ...(path?.edgeIds || []),
          ...edges
            .filter(
              (e) =>
                activatedNodes.includes(e.sourceId) &&
                activatedNodes.includes(e.targetId)
            )
            .map((e) => e.id),
        ])
      )

      return {
        analysisType: 'path',
        fromVault: `在你的知识图谱中，**「复利效应」**与**「刻意练习」**存在 **1 跳直接关联** 与 **2 条跨域桥接路径**：\n\n1. **微观引擎与宏观规律（直接支持）**：你在《刻意练习》[2] 中指出，刻意练习并非机械重复，而是通过高频即时反馈持续迭代“心理表征”；这正好构成了你在《复利效应》[1] 中总结的**个人能力复利微观引擎**。\n2. **通过《卡片盒笔记法》的二阶知识复利**：你在卡片盒笔记法 [3] 中记录“知识连接数近似随节点数平方增长”，把刻意练习的反馈循环应用到写作与卡片互链上，知识库就会从线性仓库跃迁为复利资产。\n3. **通过《系统1与系统2》的内化路径**：你的读书演进记录显示 [4]，长期刻意练习能将高能耗的系统2慢思考内化为高质量的系统1专家直觉，这是一种“认知节能复利”。`,
        aiExtension: `结合你的知识图谱，你可以补建一条实践卡片：**“刻意练习的复利临界点”**——设定每周一次的“图谱输出复盘”，用输出倒逼反馈，把隐性直觉固化为可复用卡片。`,
        citations: cited.map((n, i) => ({
          index: i + 1,
          nodeId: n.id,
          title: n.title,
          type: n.type,
          snippet: n.summary,
        })),
        activatedNodeIds: activatedNodes,
        activatedEdgeIds: activatedEdges,
        pathNodeIds: path?.nodeIds || [start.id, end.id],
      }
    }
  }

  // Special case 2: Cross-book comparison around 《思考，快与慢》 / 系统1
  if (lower.includes('思考，快与慢') || lower.includes('系统1') || lower.includes('呼应') || lower.includes('冲突')) {
    const ids = [
      'n-book-tfas',
      'n-concept-sys12',
      'n-book-antifragile',
      'n-book-peak',
      'n-concept-premortem',
      'n-concept-graphrag',
    ]
    const cited = ids
      .map((id) => published.find((n) => n.id === id))
      .filter(Boolean) as KnowledgeNode[]
    const activatedEdgeIds = edges
      .filter((e) => ids.includes(e.sourceId) && ids.includes(e.targetId))
      .map((e) => e.id)

    return {
      analysisType: 'association',
      fromVault: `基于图谱 2-hop 多跳检索，你在知识库中共沉淀了 **3 组与《思考，快与慢》[1] / 系统1 [2] 强相关的跨书呼应与认知冲突**：\n\n- **⚔️ 认知冲突（CONTRADICTS）—《反脆弱》[3]**：你在对比阅读中标记了塔勒布与卡尼曼的核心张力——卡尼曼倾向于通过识别偏差、唤醒系统2来优化决策，而塔勒布质疑理性预测模型，主张用结构性的非对称策略（如杠铃策略）直接从波动中获益。\n- **🔄 观点修正（EXTENDS）—《刻意练习》[4]**：你在 2026-02 的观点演进中修正了初读想法：系统1并非纯粹的“犯错源头”，在高频反馈领域经过刻意练习后，系统1会进化成极高准确率的专家直觉。\n- **🤝 落地呼应（SUPPORTS）— 事前验尸法 [5] & Graph-RAG [6]**：你不仅把事前验尸法作为唤醒系统2的制度化工具，还在 2026-04 产生了一个精彩的跨界联想——**大模型快速生成像系统1，外挂知识图谱多跳验证（Graph-RAG）就像外挂的系统2！**`,
      aiExtension: `你的图谱里已形成一条非常清晰的“认知升级主线”：从单纯警惕直觉 → 用结构锁死风险 → 用 AI 图谱外挂系统2。建议在《洞察与维护》中一键将这 6 个节点合成为一篇深度读书对比长文。`,
      citations: cited.map((n, i) => ({
        index: i + 1,
        nodeId: n.id,
        title: n.title,
        type: n.type,
        snippet: n.summary,
      })),
      activatedNodeIds: cited.map((n) => n.id),
      activatedEdgeIds,
    }
  }

  // General hybrid search over the LIVE graph (supports newly ingested notes!)
  const tokens = lower
    .replace(/[？?！!，,。.\s]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 2)

  const scored = published
    .map((node) => {
      let score = 0
      const hay = `${node.title} ${node.summary} ${node.content} ${node.tags.join(' ')} ${node.domain}`.toLowerCase()
      for (const tok of tokens) {
        if (node.title.toLowerCase().includes(tok)) score += 6
        if (node.tags.some((t) => t.toLowerCase().includes(tok))) score += 4
        if (hay.includes(tok)) score += 2
      }
      // Bonus for Chinese bi-grams
      for (let i = 0; i < lower.length - 1; i++) {
        const bg = lower.slice(i, i + 2)
        if (/[\u4e00-\u9fa5]{2}/.test(bg) && hay.includes(bg)) {
          score += 1.5
        }
      }
      return { node, score }
    })
    .sort((a, b) => b.score - a.score)

  const topHits =
    scored[0]?.score > 0
      ? scored.filter((s) => s.score > 0).slice(0, 4).map((s) => s.node)
      : published.slice(0, 3)

  // Expand 1-hop graph neighbors for top hit
  const activatedNodeSet = new Set<string>(topHits.map((n) => n.id))
  const activatedEdgeSet = new Set<string>()
  for (const hit of topHits.slice(0, 2)) {
    const nb = getNeighborhood(hit.id, edges, 1)
    nb.nodeIds.forEach((id) => {
      if (activatedNodeSet.size < 7) activatedNodeSet.add(id)
    })
    nb.edgeIds.forEach((eid) => {
      const edge = edges.find((e) => e.id === eid)
      if (
        edge &&
        activatedNodeSet.has(edge.sourceId) &&
        activatedNodeSet.has(edge.targetId)
      ) {
        activatedEdgeSet.add(eid)
      }
    })
  }

  const citations: QACitation[] = topHits.map((n, i) => ({
    index: i + 1,
    nodeId: n.id,
    title: n.title,
    type: n.type,
    snippet: n.summary,
  }))

  const relatedEdgesText = Array.from(activatedEdgeSet)
    .slice(0, 3)
    .map((eid) => {
      const e = edges.find((x) => x.id === eid)
      if (!e) return null
      const s = published.find((n) => n.id === e.sourceId)?.title
      const t = published.find((n) => n.id === e.targetId)?.title
      return s && t ? `- **${s}** → **${t}**：${e.evidence}` : null
    })
    .filter(Boolean)
    .join('\n')

  const fromVault =
    `针对你的问题，混合检索（语义 + 关键词 + 图谱 1-hop 扩展）从你的知识库中命中了 **${topHits.length} 个核心节点**：\n\n` +
    topHits
      .map(
        (n, i) =>
          `${i + 1}. **${n.title}** [${i + 1}]：${n.summary}`
      )
      .join('\n') +
    (relatedEdgesText
      ? `\n\n### 图谱关联洞察\n${relatedEdgesText}`
      : '')

  return {
    analysisType: 'synthesis',
    fromVault,
    aiExtension: `如果你希望继续深挖这个主题，可以点击下方「在星图中高亮激活子图」，或在对话框中输入新的读书心得直接与这 ${topHits.length} 个节点建立关联。`,
    citations,
    activatedNodeIds: Array.from(activatedNodeSet),
    activatedEdgeIds: Array.from(activatedEdgeSet),
  }
}

/**
 * Generate Obsidian-compatible Markdown bundle preview for export
 */
export function buildObsidianExportMarkdown(
  nodes: KnowledgeNode[],
  edges: KnowledgeEdge[]
): string {
  const published = nodes.filter((n) => n.status === 'published')
  const header = `# MindWeave 个人知识图谱导出包（Obsidian 兼容格式）\n> 导出时间：${new Date().toISOString().slice(0, 10)} · 共 ${published.length} 个节点 · ${edges.length} 条语义边\n\n---\n\n`
  return (
    header +
    published
      .map((n) => {
        const outEdges = edges.filter((e) => e.sourceId === n.id)
        const links = outEdges
          .map((e) => {
            const target = published.find((x) => x.id === e.targetId)
            return target ? `- ${e.relationType} → [[${target.title}]]（${e.evidence}）` : null
          })
          .filter(Boolean)
          .join('\n')
        return `### ${n.title}\n\`\`\`yaml\ntype: ${n.type}\ndomain: ${n.domain}\ntags: [${n.tags.join(', ')}]\ncreated: ${n.createdAt}\n\`\`\`\n\n${n.content}\n\n${links ? `**图谱关系：**\n${links}\n` : ''}\n---`
      })
      .join('\n\n')
  )
}
