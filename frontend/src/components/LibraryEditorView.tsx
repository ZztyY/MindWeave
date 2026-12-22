import React, { useMemo, useState } from 'react'
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Inbox,
  Link2,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react'
import {
  KnowledgeEdge,
  KnowledgeNode,
  NODE_TYPE_META,
  NodeType,
  RELATION_TYPE_META,
} from '../types'

interface LibraryEditorViewProps {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  selectedNodeId: string | null
  onSelectNode: (id: string) => void
  onUpdateNode: (id: string, patch: Partial<KnowledgeNode>) => void
  onApproveInboxNode: (id: string) => Promise<void> | void
  onDeleteNode: (node: KnowledgeNode) => void
  onAddEdge: (
    sourceId: string,
    targetId: string,
    relationType: KnowledgeEdge['relationType'],
    evidence: string
  ) => void
  onCreateBlankNode: (type: NodeType) => Promise<void> | void
  onJumpToGraph: (nodeId: string) => void
}

type FilterBucket = 'all' | 'inbox' | 'book' | 'article' | 'note' | 'spark' | 'concept'

export const LibraryEditorView: React.FC<LibraryEditorViewProps> = ({
  nodes,
  edges,
  selectedNodeId,
  onSelectNode,
  onUpdateNode,
  onApproveInboxNode,
  onDeleteNode,
  onAddEdge,
  onCreateBlankNode,
  onJumpToGraph,
}) => {
  const [bucket, setBucket] = useState<FilterBucket>('all')
  const [search, setSearch] = useState('')
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit')
  const [rightTab, setRightTab] = useState<'backlinks' | 'evolution'>('backlinks')
  const [newTag, setNewTag] = useState('')
  const [newEvolutionText, setNewEvolutionText] = useState('')
  const [wikiQuery, setWikiQuery] = useState<string | null>(null)
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [creatingCard, setCreatingCard] = useState(false)

  const inboxCount = nodes.filter((n) => n.status === 'inbox').length
  const existingDomains = useMemo(
    () =>
      Array.from(
        new Set([
          '认知与决策',
          '复杂系统与策略',
          '学习与知识管理',
          'AI 与产品工程',
          ...nodes.map((n) => n.domain).filter(Boolean),
        ])
      ),
    [nodes]
  )

  const filteredNodes = useMemo(() => {
    return nodes
      .filter((n) => {
        if (bucket === 'inbox') return n.status === 'inbox'
        if (bucket === 'all') return n.status === 'published'
        return n.status === 'published' && n.type === bucket
      })
      .filter((n) => {
        if (!search.trim()) return true
        const q = search.toLowerCase()
        return (
          n.title.toLowerCase().includes(q) ||
          n.summary.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q))
        )
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }, [nodes, bucket, search])

  const activeNode =
    nodes.find((n) => n.id === selectedNodeId) || filteredNodes[0] || nodes[0]

  const connectedEdges = useMemo(() => {
    if (!activeNode) return []
    return edges.filter(
      (e) => e.sourceId === activeNode.id || e.targetId === activeNode.id
    )
  }, [edges, activeNode])

  const wikiSuggestions = useMemo(() => {
    if (wikiQuery === null) return []
    const q = wikiQuery.toLowerCase()
    return nodes
      .filter(
        (n) =>
          n.id !== activeNode?.id &&
          n.status === 'published' &&
          n.title.toLowerCase().includes(q)
      )
      .slice(0, 6)
  }, [wikiQuery, nodes, activeNode])

  const handleContentChange = (val: string) => {
    if (!activeNode) return
    onUpdateNode(activeNode.id, {
      content: val,
      updatedAt: new Date().toISOString().slice(0, 10),
    })
    // Check if user is typing a [[wiki-link]]
    const match = val.match(/\[\[([^\[\]\n]{0,24})$/)
    if (match) {
      setWikiQuery(match[1])
    } else {
      setWikiQuery(null)
    }
  }

  const insertWikiLink = (target: KnowledgeNode) => {
    if (!activeNode) return
    const nextContent = activeNode.content.replace(
      /\[\[([^\[\]\n]{0,24})$/,
      `[[${target.title}]]`
    )
    onUpdateNode(activeNode.id, {
      content: nextContent,
      updatedAt: new Date().toISOString().slice(0, 10),
    })
    onAddEdge(
      activeNode.id,
      target.id,
      'RELATES_TO',
      `通过正文双链 [[${target.title}]] 手动建立关联。`
    )
    setWikiQuery(null)
  }

  const handleAddTag = () => {
    const t = newTag.trim()
    if (!t || !activeNode) return
    if (!activeNode.tags.includes(t)) {
      onUpdateNode(activeNode.id, { tags: [...activeNode.tags, t] })
    }
    setNewTag('')
  }

  const handleAddEvolution = () => {
    const txt = newEvolutionText.trim()
    if (!txt || !activeNode) return
    const next = [
      ...(activeNode.evolution || []),
      {
        id: `ev-${Date.now()}`,
        date: new Date().toISOString().slice(0, 10),
        text: txt,
        context: '工作台复盘补充',
      },
    ]
    onUpdateNode(activeNode.id, { evolution: next })
    setNewEvolutionText('')
  }

  const renderPreview = (md: string) => {
    return md.split('\n').map((line, i) => {
      if (!line.trim()) return <div key={i} className="h-2" />
      if (line.startsWith('## ')) {
        return (
          <h2 key={i} className="text-lg font-bold mt-4 mb-2">
            {line.replace('## ', '')}
          </h2>
        )
      }
      if (line.startsWith('### ')) {
        return (
          <h3 key={i} className="text-sm font-bold mt-3 mb-1 text-[var(--text-primary)]">
            {line.replace('### ', '')}
          </h3>
        )
      }
      if (line.startsWith('> ')) {
        return (
          <blockquote
            key={i}
            className="pl-3.5 py-1 border-l-[3px] border-[var(--brand)] bg-[var(--bg-subtle)]/60 rounded-r-lg font-serif-editorial italic text-sm my-2"
          >
            {line.replace('> ', '')}
          </blockquote>
        )
      }

      // Render [[Bi-directional links]] as clickable pills
      const tokens = line.split(/(\[\[[^\]]+\]\]|\*\*[^*]+\*\*)/g)
      return (
        <p key={i} className="text-sm leading-7 text-[var(--text-primary)]">
          {tokens.map((tok, idx) => {
            if (tok.startsWith('[[') && tok.endsWith(']]')) {
              const title = tok.slice(2, -2)
              const linked = nodes.find((n) => n.title === title)
              return (
                <button
                  key={idx}
                  onClick={() => linked && onSelectNode(linked.id)}
                  className="inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 rounded-md bg-[var(--brand-soft)] text-[var(--brand)] hover:underline font-medium text-[13px] cursor-pointer"
                >
                  <Link2 className="w-3 h-3" />
                  {title}
                </button>
              )
            }
            if (tok.startsWith('**') && tok.endsWith('**')) {
              return <strong key={idx}>{tok.slice(2, -2)}</strong>
            }
            return <React.Fragment key={idx}>{tok}</React.Fragment>
          })}
        </p>
      )
    })
  }

  return (
    <div className="flex h-full overflow-hidden">
      {/* Column 1: Buckets & Card List */}
      <div className="w-[320px] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col">
        <div className="p-3.5 border-b border-[var(--border-subtle)] space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold">知识库整理</h2>
            <button
              onClick={async () => {
                setCreatingCard(true)
                try {
                  await onCreateBlankNode('note')
                } finally {
                  setCreatingCard(false)
                }
              }}
              disabled={creatingCard}
              className="px-2.5 py-1 rounded-lg bg-[var(--brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              {creatingCard ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              {creatingCard ? '创建中…' : '新建卡片'}
            </button>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索标题、摘要或标签…"
              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] text-xs outline-none border border-transparent focus:border-[var(--brand)]"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'inbox', label: `收件箱`, badge: inboxCount },
                { id: 'book', label: '书架' },
                { id: 'article', label: '文章' },
                { id: 'note', label: '心得' },
                { id: 'spark', label: '灵感' },
                { id: 'concept', label: '概念' },
              ] as { id: FilterBucket; label: string; badge?: number }[]
            ).map((b) => (
              <button
                key={b.id}
                onClick={() => setBucket(b.id)}
                className={`px-2 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition cursor-pointer ${
                  bucket === b.id
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {b.id === 'inbox' && <Inbox className="w-3 h-3" />}
                {b.label}
                {b.badge !== undefined && b.badge > 0 && (
                  <span className="px-1.5 rounded-full bg-rose-500 text-white text-[10px]">
                    {b.badge}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Cards List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {filteredNodes.map((n) => {
            const meta = NODE_TYPE_META[n.type]
            const isActive = activeNode?.id === n.id
            return (
              <button
                key={n.id}
                onClick={() => onSelectNode(n.id)}
                className={`w-full text-left p-3 rounded-xl border transition cursor-pointer ${
                  isActive
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)]/40 shadow-xs'
                    : 'border-transparent hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="flex items-center gap-1.5 mb-1">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: meta.color }}
                  />
                  <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                    {meta.label}
                  </span>
                  {n.status === 'inbox' && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                      待审
                    </span>
                  )}
                  <span className="ml-auto text-[10px] font-mono-code text-[var(--text-muted)]">
                    {n.updatedAt}
                  </span>
                </div>
                <div className="text-[13px] font-semibold line-clamp-1">
                  {n.title}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] line-clamp-2 mt-0.5 leading-relaxed">
                  {n.summary}
                </div>
              </button>
            )
          })}
          {filteredNodes.length === 0 && (
            <div className="py-12 text-center text-xs text-[var(--text-muted)]">
              当前分类下暂无卡片
            </div>
          )}
        </div>
      </div>

      {/* Column 2: Main Bi-Directional Markdown Editor */}
      {activeNode ? (
        <div className="flex-1 flex flex-col min-w-0 bg-[var(--bg-canvas)]">
          {/* Inbox Banner if pending */}
          {activeNode.status === 'inbox' && (
            <div className="shrink-0 px-6 py-2.5 bg-amber-500/12 border-b border-amber-500/25 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200">
                <Sparkles className="w-4 h-4 shrink-0" />
                <span>
                  此卡片来自 <strong>{activeNode.source || '外部快捕'}</strong>，目前处于
                  Inbox 待审状态，尚未加入主星图。
                </span>
              </div>
              <button
                onClick={async () => {
                  setApprovingId(activeNode.id)
                  try {
                    await onApproveInboxNode(activeNode.id)
                  } finally {
                    setApprovingId(null)
                  }
                }}
                disabled={approvingId === activeNode.id}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                {approvingId === activeNode.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                {approvingId === activeNode.id
                  ? '正在审核并自动建连…'
                  : '审核发布并自动建连'}
              </button>
            </div>
          )}

          {/* Editor Top Toolbar */}
          <div className="shrink-0 px-6 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <select
                value={activeNode.type}
                onChange={(e) =>
                  onUpdateNode(activeNode.id, {
                    type: e.target.value as NodeType,
                  })
                }
                className="px-2 py-1 rounded-lg bg-[var(--bg-subtle)] text-xs font-medium outline-none cursor-pointer"
              >
                {Object.entries(NODE_TYPE_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
              <input
                list="mindweave-domain-options"
                value={activeNode.domain}
                onChange={(e) =>
                  onUpdateNode(activeNode.id, { domain: e.target.value })
                }
                placeholder="输入或选择领域"
                className="w-36 px-2 py-1 rounded-lg bg-[var(--bg-subtle)] text-xs font-medium outline-none border border-transparent focus:border-[var(--brand)]"
              />
              <datalist id="mindweave-domain-options">
                {existingDomains.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
              <span className="text-[11px] text-[var(--text-muted)] hidden sm:inline">
                输入 <code className="font-mono-code px-1 rounded bg-[var(--bg-subtle)]">[[</code> 即可插入双链并同步更新星图
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <div className="flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-lg">
                <button
                  onClick={() => setEditorMode('edit')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                    editorMode === 'edit'
                      ? 'bg-[var(--bg-surface)] text-[var(--brand)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  编辑
                </button>
                <button
                  onClick={() => setEditorMode('preview')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                    editorMode === 'preview'
                      ? 'bg-[var(--bg-surface)] text-[var(--brand)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  预览
                </button>
              </div>
              <button
                onClick={() => onJumpToGraph(activeNode.id)}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--brand)] text-xs font-medium text-[var(--brand)] cursor-pointer"
              >
                星图定位
              </button>
              <button
                onClick={() => onDeleteNode(activeNode)}
                className="px-2.5 py-1.5 rounded-lg border border-rose-500/25 hover:bg-rose-500/12 text-xs font-medium text-rose-600 dark:text-rose-400 inline-flex items-center gap-1 transition cursor-pointer"
                title="删除此知识卡片"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除
              </button>
            </div>
          </div>

          {/* Editor Canvas */}
          <div className="flex-1 overflow-y-auto px-8 py-6 max-w-3xl w-full mx-auto space-y-4">
            <input
              value={activeNode.title}
              onChange={(e) =>
                onUpdateNode(activeNode.id, { title: e.target.value })
              }
              className="w-full text-2xl font-bold bg-transparent outline-none tracking-tight"
              placeholder="输入知识卡片标题…"
            />

            {/* Tags Strip */}
            <div className="flex items-center flex-wrap gap-1.5 pb-2 border-b border-[var(--border-subtle)]">
              <Tag className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              {activeNode.tags.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-xs text-[var(--text-secondary)]"
                >
                  #{t}
                  <button
                    onClick={() =>
                      onUpdateNode(activeNode.id, {
                        tags: activeNode.tags.filter((x) => x !== t),
                      })
                    }
                    className="hover:text-rose-500 cursor-pointer"
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                value={newTag}
                onChange={(e) => setNewTag(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddTag()}
                placeholder="+ 标签"
                className="w-20 text-xs bg-transparent outline-none text-[var(--text-secondary)] placeholder:text-[var(--text-muted)]"
              />
            </div>

            {/* Summary Field */}
            <div className="rounded-xl p-3 bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                核心摘要（供 Graph-RAG 召回与图谱悬停展示）
              </div>
              <input
                value={activeNode.summary}
                onChange={(e) =>
                  onUpdateNode(activeNode.id, { summary: e.target.value })
                }
                className="w-full text-xs bg-transparent outline-none text-[var(--text-secondary)]"
              />
            </div>

            {/* Main Markdown Area with [[Wiki-Link]] Popup */}
            <div className="relative">
              {editorMode === 'edit' ? (
                <>
                  <textarea
                    value={activeNode.content}
                    onChange={(e) => handleContentChange(e.target.value)}
                    rows={16}
                    className="w-full rounded-2xl p-4 bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--brand)] outline-none text-sm leading-7 font-normal resize-none"
                    placeholder="写下你的读书感悟、结构化提炼… 随时输入 [[ 引用其他节点"
                  />
                  {wikiQuery !== null && wikiSuggestions.length > 0 && (
                    <div className="absolute left-4 bottom-4 z-30 w-72 rounded-xl glass-panel p-1.5 space-y-0.5">
                      <div className="px-2 py-1 text-[10px] font-semibold text-[var(--text-muted)]">
                        选择节点插入 [[双链]] 并自动连线
                      </div>
                      {wikiSuggestions.map((s) => (
                        <button
                          key={s.id}
                          onClick={() => insertWikiLink(s)}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--brand-soft)] text-xs flex items-center gap-2 cursor-pointer"
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{
                              backgroundColor: NODE_TYPE_META[s.type].color,
                            }}
                          />
                          <span className="truncate font-medium">{s.title}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-2xl p-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] min-h-[340px]">
                  {renderPreview(activeNode.content)}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Column 3: Backlinks & Idea Evolution Panel */}
      {activeNode && (
        <div className="w-[295px] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] hidden xl:flex flex-col">
          <div className="p-2 border-b border-[var(--border-subtle)] flex gap-1">
            <button
              onClick={() => setRightTab('backlinks')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                rightTab === 'backlinks'
                  ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              关联 ({connectedEdges.length})
            </button>
            <button
              onClick={() => setRightTab('evolution')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                rightTab === 'evolution'
                  ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              观点演进 ({activeNode.evolution?.length || 0})
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {rightTab === 'backlinks' ? (
              connectedEdges.length > 0 ? (
                connectedEdges.map((e) => {
                  const isOut = e.sourceId === activeNode.id
                  const other = nodes.find(
                    (n) => n.id === (isOut ? e.targetId : e.sourceId)
                  )
                  if (!other) return null
                  const rel = RELATION_TYPE_META[e.relationType]
                  return (
                    <button
                      key={e.id}
                      onClick={() => onSelectNode(other.id)}
                      className="w-full text-left p-2.5 rounded-xl border border-[var(--border-subtle)] hover:border-[var(--brand)] bg-[var(--bg-canvas)] space-y-1 transition cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                          style={{
                            backgroundColor: rel.color + '1c',
                            color: rel.color,
                          }}
                        >
                          {isOut ? `${rel.label} →` : `← ${rel.label}`}
                        </span>
                        <span className="text-xs font-medium truncate">
                          {other.title}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                        {e.evidence}
                      </p>
                    </button>
                  )
                })
              ) : (
                <div className="text-xs text-[var(--text-muted)] text-center py-8">
                  暂无关联边。在左侧正文输入 <code>[[</code> 即可快速建立双向链接。
                </div>
              )
            ) : (
              <div className="space-y-3">
                <div className="space-y-2">
                  <textarea
                    value={newEvolutionText}
                    onChange={(e) => setNewEvolutionText(e.target.value)}
                    rows={3}
                    placeholder="记录你今天对这个主题的新理解或认知修正…"
                    className="w-full p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-xs outline-none focus:border-[var(--brand)] resize-none"
                  />
                  <button
                    onClick={handleAddEvolution}
                    disabled={!newEvolutionText.trim()}
                    className="w-full py-1.5 rounded-lg bg-[var(--brand)] disabled:opacity-40 text-white text-xs font-medium cursor-pointer"
                  >
                    + 记录到观点演进时间线
                  </button>
                </div>

                {(activeNode.evolution || []).map((ev) => (
                  <div
                    key={ev.id}
                    className="p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-xs space-y-1"
                  >
                    <div className="font-mono-code text-[10px] text-[var(--brand)]">
                      {ev.date} {ev.context ? `· ${ev.context}` : ''}
                    </div>
                    <p className="leading-relaxed">{ev.text}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
