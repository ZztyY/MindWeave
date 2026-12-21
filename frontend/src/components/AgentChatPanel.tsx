import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Compass,
  GitBranch,
  Link2,
  Loader2,
  Paperclip,
  RefreshCw,
  Send,
  Sparkles,
  AlertTriangle,
  Wand2,
  X,
} from 'lucide-react'
import {
  ChatMessage,
  IngestionPreview,
  KnowledgeEdge,
  KnowledgeNode,
  NODE_TYPE_META,
  RELATION_TYPE_META,
} from '../types'
import { mindweaveApi } from '../api/client'
import { detectIntent } from '../utils/graphEngine'

interface AgentChatPanelProps {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  messages: ChatMessage[]
  compact?: boolean
  onUpdateMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>
  onCommitIngestion: (
    preview: IngestionPreview,
    selectedEdgeIndices: number[]
  ) => Promise<string>
  onHighlightSubgraph: (
    nodeIds: string[],
    edgeIds: string[],
    pathNodeIds?: string[]
  ) => void
  onSelectNode: (nodeId: string) => void
  onCloseCompact?: () => void
}

interface DynamicPrompt {
  label: string
  mode: 'ingest' | 'qa'
  text: string
}

function buildDynamicPrompts(
  nodes: KnowledgeNode[],
  edges: KnowledgeEdge[],
  seed: number,
  activeMode: 'auto' | 'ingest' | 'qa'
): DynamicPrompt[] {
  const pub = nodes.filter((n) => n.status === 'published')
  if (pub.length === 0) {
    return [
      {
        label: '记录第一条读书心得',
        mode: 'ingest',
        text: '记一下我最近读完的一本书的核心收获：',
      },
    ]
  }

  const pick = <T,>(arr: T[], offset: number): T =>
    arr[(seed * 7 + offset * 3) % arr.length]

  const books = pub.filter((n) => n.type === 'book')
  const concepts = pub.filter((n) => n.type === 'concept')
  const notes = pub.filter((n) => n.type === 'note' || n.type === 'spark')
  const conflicts = edges.filter((e) => e.relationType === 'CONTRADICTS')

  const qaPool: DynamicPrompt[] = []

  // 1. Real conflict/comparison prompt from existing books/concepts
  if (conflicts.length > 0) {
    const ce = pick(conflicts, 1)
    const s = pub.find((n) => n.id === ce.sourceId)
    const t = pub.find((n) => n.id === ce.targetId)
    if (s && t) {
      qaPool.push({
        label: `对比 ${s.title.slice(0, 8)} 与 ${t.title.slice(0, 8)}`,
        mode: 'qa',
        text: `结合我的笔记，深入对比「${s.title}」和「${t.title}」有哪些呼应与认知冲突？`,
      })
    }
  }

  // 2. Two real nodes hidden-path discovery
  if (pub.length >= 2) {
    const a = pick(concepts.length > 0 ? concepts : pub, 2)
    const others = pub.filter((n) => n.id !== a.id && n.domain !== a.domain)
    const b = pick(others.length > 0 ? others : pub.filter((n) => n.id !== a.id), 3)
    qaPool.push({
      label: `${a.title.slice(0, 7)} × ${b.title.slice(0, 7)} 关联`,
      mode: 'qa',
      text: `分析「${a.title}」和「${b.title}」在我的知识库里有什么隐藏关联或启发路径？`,
    })
  }

  // 3. Book synthesis prompt from a real book
  if (books.length > 0) {
    const bk = pick(books, 4)
    qaPool.push({
      label: `延伸回顾 ${bk.title.slice(0, 9)}`,
      mode: 'qa',
      text: `我的知识库里有哪些其他笔记、概念或灵感与 ${bk.title} 产生了共鸣？`,
    })
  }

  // 4. Recent note / domain synthesis
  const focusNode = pick(notes.length > 0 ? notes : pub, 5)
  qaPool.push({
    label: `围绕「${focusNode.domain}」提炼原则`,
    mode: 'qa',
    text: `综合我在「${focusNode.domain}」领域沉淀的所有笔记，帮我提炼 3 条可直接落地的个人原则。`,
  })

  // 5. Contextual ingestion starter prompts referencing user's real domains/books
  const ingestBook = pick(books.length > 0 ? books : pub, 6)
  const ingestConcept = pick(concepts.length > 0 ? concepts : pub, 7)
  const ingestPool: DynamicPrompt[] = [
    {
      label: `补充 ${ingestBook.title.slice(0, 8)} 新感悟`,
      mode: 'ingest',
      text: `记录关于 ${ingestBook.title} 的一条新心得：`,
    },
    {
      label: `延伸「${ingestConcept.title.slice(0, 8)}」实践灵感`,
      mode: 'ingest',
      text: `灵感：把「${ingestConcept.title}」应用到日常工作与学习中的一个具体做法是——`,
    },
  ]

  if (activeMode === 'ingest') {
    return ingestPool
  }
  if (activeMode === 'qa') {
    return qaPool.slice(0, 3)
  }
  return [qaPool[0], qaPool[1], ingestPool[0]].filter(Boolean)
}

export const AgentChatPanel: React.FC<AgentChatPanelProps> = ({
  nodes,
  edges,
  messages,
  compact = false,
  onUpdateMessages,
  onCommitIngestion,
  onHighlightSubgraph,
  onSelectNode,
  onCloseCompact,
}) => {
  const [input, setInput] = useState('')
  const [mode, setMode] = useState<'auto' | 'ingest' | 'qa'>('auto')
  const [suggestionSeed, setSuggestionSeed] = useState(() =>
    Math.floor(Math.random() * 100)
  )
  const [isThinking, setIsThinking] = useState(false)
  const [uploadingFile, setUploadingFile] = useState(false)
  const [committingMsgId, setCommittingMsgId] = useState<string | null>(null)
  const [edgeSelectionMap, setEdgeSelectionMap] = useState<
    Record<string, number[]>
  >({})
  const bottomRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const dynamicPrompts = React.useMemo(
    () => buildDynamicPrompts(nodes, edges, suggestionSeed, mode),
    [nodes, edges, suggestionSeed, mode]
  )

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || isThinking) return
    e.target.value = ''

    const userMsg: ChatMessage = {
      id: `m-${Date.now()}`,
      role: 'user',
      text: `📎 上传文件《${file.name}》（${Math.max(1, Math.round(file.size / 1024))} KB）请求解析并入库`,
      timestamp: new Date().toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
      }),
      intent: 'ingest',
    }
    onUpdateMessages((prev) => [...prev, userMsg])
    setIsThinking(true)
    setUploadingFile(true)
    try {
      const preview = await mindweaveApi.previewIngestFile(file)
      setEdgeSelectionMap((prev) => ({
        ...prev,
        [preview.id]: preview.proposedEdges.map((_, i) => i),
      }))
      onUpdateMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now() + 1}`,
          role: 'assistant',
          text: `已完成文件《${file.name}》解析（切分 ${preview.chunksCount || 1} 段），为你生成了 1 张「${NODE_TYPE_META[preview.proposedNode.type].label}」卡片草稿并匹配了 ${preview.proposedEdges.length} 条关联：`,
          timestamp: new Date().toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          }),
          intent: 'ingest',
          ingestionPreview: preview,
        },
      ])
    } catch (err) {
      onUpdateMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now() + 1}`,
          role: 'assistant',
          text: `文件解析失败：${err instanceof Error ? err.message : String(err)}`,
          timestamp: new Date().toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
      ])
    } finally {
      setIsThinking(false)
      setUploadingFile(false)
    }
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isThinking])

  const sendMessage = async (overrideText?: string, overrideMode?: 'ingest' | 'qa') => {
    const content = (overrideText ?? input).trim()
    if (!content || isThinking) return

    const resolvedIntent =
      overrideMode || (mode === 'auto' ? detectIntent(content) : mode)

    const userMsg: ChatMessage = {
      id: `m-${Date.now()}`,
      role: 'user',
      text: content,
      timestamp: new Date().toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
      }),
      intent: resolvedIntent,
    }

    onUpdateMessages((prev) => [...prev, userMsg])
    if (!overrideText) setInput('')
    setIsThinking(true)

    try {
      if (resolvedIntent === 'ingest') {
        const preview = await mindweaveApi.previewIngestTextOrUrl({ text: content })
        setEdgeSelectionMap((prev) => ({
          ...prev,
          [preview.id]: preview.proposedEdges.map((_, i) => i),
        }))
        const assistantMsg: ChatMessage = {
          id: `m-${Date.now() + 1}`,
          role: 'assistant',
          text: `已为你拆解为 1 张「${NODE_TYPE_META[preview.proposedNode.type].label}」卡片草稿，并匹配到 ${preview.proposedEdges.length} 条语义关联，确认后即可写入星图：`,
          timestamp: new Date().toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          }),
          intent: 'ingest',
          ingestionPreview: preview,
        }
        onUpdateMessages((prev) => [...prev, assistantMsg])
      } else {
        const qa = await mindweaveApi.askKnowledge(content, 2)
        const assistantMsg: ChatMessage = {
          id: `m-${Date.now() + 1}`,
          role: 'assistant',
          text: '',
          timestamp: new Date().toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          }),
          intent: 'qa',
          qaResult: qa,
        }
        onUpdateMessages((prev) => [...prev, assistantMsg])
        if (compact) {
          onHighlightSubgraph(
            qa.activatedNodeIds,
            qa.activatedEdgeIds,
            qa.pathNodeIds
          )
        }
      }
    } catch (err) {
      onUpdateMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now() + 1}`,
          role: 'assistant',
          text: `请求后端失败：${err instanceof Error ? err.message : String(err)}`,
          timestamp: new Date().toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
      ])
    } finally {
      setIsThinking(false)
      setUploadingFile(false)
    }
  }

  const toggleProposedEdge = (previewId: string, idx: number) => {
    setEdgeSelectionMap((prev) => {
      const curr = prev[previewId] || []
      return {
        ...prev,
        [previewId]: curr.includes(idx)
          ? curr.filter((x) => x !== idx)
          : [...curr, idx],
      }
    })
  }

  const handleConfirmIngestion = async (msgId: string, preview: IngestionPreview) => {
    if (committingMsgId) return
    setCommittingMsgId(msgId)
    try {
      const selected =
        edgeSelectionMap[preview.id] ?? preview.proposedEdges.map((_, i) => i)
      const savedId = await onCommitIngestion(preview, selected)
      onUpdateMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.ingestionPreview
            ? {
                ...m,
                ingestionPreview: {
                  ...m.ingestionPreview,
                  status: 'saved',
                  savedNodeId: savedId,
                },
              }
            : m
        )
      )
    } finally {
      setCommittingMsgId(null)
    }
  }

  const handleDiscardIngestion = (msgId: string) => {
    onUpdateMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.ingestionPreview
          ? {
              ...m,
              ingestionPreview: { ...m.ingestionPreview, status: 'discarded' },
            }
          : m
      )
    )
  }

  const renderMarkdownLines = (text: string) => {
    return text.split('\n').map((line, i) => {
      if (!line.trim()) return <div key={i} className="h-1.5" />
      if (line.startsWith('### ')) {
        return (
          <h4
            key={i}
            className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mt-2.5 mb-1"
          >
            {line.replace('### ', '')}
          </h4>
        )
      }
      // Bold & inline citation [1]
      const parts = line.split(/(\*\*[^*]+\*\*|\[\d+\])/g)
      return (
        <p key={i} className="leading-relaxed text-[13px]">
          {parts.map((part, idx) => {
            if (part.startsWith('**') && part.endsWith('**')) {
              return (
                <strong key={idx} className="font-semibold text-[var(--text-primary)]">
                  {part.slice(2, -2)}
                </strong>
              )
            }
            if (/^\[\d+\]$/.test(part)) {
              return (
                <span
                  key={idx}
                  className="inline-flex items-center justify-center mx-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-[var(--brand-soft)] text-[var(--brand)]"
                >
                  {part}
                </span>
              )
            }
            return <React.Fragment key={idx}>{part}</React.Fragment>
          })}
        </p>
      )
    })
  }

  return (
    <div className="flex flex-col h-full bg-[var(--bg-surface)]">
      {/* Header */}
      <div className="shrink-0 px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] flex items-center justify-center">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="text-sm font-semibold leading-tight">
              灵织知识助手
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              对话入库 · 关联问询 · 溯源洞察
            </div>
          </div>
        </div>
        {compact && onCloseCompact && (
          <button
            onClick={onCloseCompact}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="收起对话侧栏"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Messages Stream */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 && (
          <div className="py-6 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)] flex items-center justify-center">
              <Compass className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-semibold mb-1">
                随时向我倾诉灵感、粘贴文章，或发起跨书关联提问
              </h3>
              <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto leading-relaxed">
                我会把你的随手笔记自动拆解为结构化图谱节点并检测认知冲突；问答时严格基于你的个人知识库并高亮激活子图。
              </p>
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${
              msg.role === 'user' ? 'items-end' : 'items-start'
            }`}
          >
            {msg.role === 'user' ? (
              <div className="max-w-[88%] rounded-2xl rounded-tr-sm px-3.5 py-2.5 bg-[var(--brand)] text-white text-[13px] leading-relaxed shadow-xs">
                <div className="flex items-center gap-1.5 text-[10px] opacity-80 mb-1">
                  <span>{msg.intent === 'ingest' ? '📥 入库请求' : '🔍 关联问询'}</span>
                  <span>·</span>
                  <span>{msg.timestamp}</span>
                </div>
                {msg.text}
              </div>
            ) : (
              <div className="w-full space-y-2.5">
                {msg.text && (
                  <div className="rounded-2xl rounded-tl-sm px-3.5 py-2.5 bg-[var(--bg-subtle)] text-[13px] leading-relaxed text-[var(--text-primary)]">
                    {msg.text}
                  </div>
                )}

                {/* === 1. Conversational Ingestion Preview Card === */}
                {msg.ingestionPreview && (
                  <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 shadow-sm space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium"
                          style={{
                            backgroundColor:
                              NODE_TYPE_META[msg.ingestionPreview.proposedNode.type]
                                .bgSoft,
                            color:
                              NODE_TYPE_META[msg.ingestionPreview.proposedNode.type]
                                .color,
                          }}
                        >
                          {NODE_TYPE_META[msg.ingestionPreview.proposedNode.type].label}
                        </span>
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                          {msg.ingestionPreview.proposedNode.domain}
                        </span>
                        {msg.ingestionPreview.status === 'saved' && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            已入库并连入星图
                          </span>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="text-sm font-semibold">
                        {msg.ingestionPreview.proposedNode.title}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                        {msg.ingestionPreview.proposedNode.summary}
                      </p>
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {msg.ingestionPreview.proposedNode.tags.map((t) => (
                          <span
                            key={t}
                            className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Conflict / Duplicate Detection Alert */}
                    {msg.ingestionPreview.conflictAlert && (
                      <div className="rounded-xl px-3 py-2 bg-amber-500/10 border border-amber-500/25 text-xs flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold text-amber-700 dark:text-amber-300">
                            {msg.ingestionPreview.conflictAlert.kind === 'conflict'
                              ? '认知冲突 / 观点演进提醒'
                              : '检测到相似既有概念'}
                            ：{msg.ingestionPreview.conflictAlert.existingTitle}
                          </div>
                          <div className="text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                            {msg.ingestionPreview.conflictAlert.reason}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Proposed Graph Edges */}
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--text-secondary)] flex items-center gap-1">
                        <Link2 className="w-3.5 h-3.5" />
                        AI 抽取的图谱关系（点击勾选确认）
                      </div>
                      {msg.ingestionPreview.proposedEdges.map((edge, idx) => {
                        const checked = (
                          edgeSelectionMap[msg.ingestionPreview!.id] || []
                        ).includes(idx)
                        const rel = RELATION_TYPE_META[edge.relationType]
                        return (
                          <button
                            key={idx}
                            disabled={msg.ingestionPreview!.status !== 'pending'}
                            onClick={() =>
                              toggleProposedEdge(msg.ingestionPreview!.id, idx)
                            }
                            className={`w-full text-left rounded-xl px-2.5 py-2 border text-xs transition flex items-start gap-2 cursor-pointer ${
                              checked
                                ? 'border-[var(--brand)]/40 bg-[var(--brand-soft)]/45'
                                : 'border-[var(--border-subtle)] opacity-60'
                            }`}
                          >
                            <div
                              className={`w-4 h-4 rounded flex items-center justify-center shrink-0 mt-0.5 border ${
                                checked
                                  ? 'bg-[var(--brand)] border-[var(--brand)] text-white'
                                  : 'border-[var(--border-strong)]'
                              }`}
                            >
                              {checked && <Check className="w-3 h-3" />}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                                  style={{
                                    backgroundColor: rel.color + '1a',
                                    color: rel.color,
                                  }}
                                >
                                  {rel.label}
                                </span>
                                <span className="font-medium truncate">
                                  {edge.targetTitle}
                                </span>
                                <span className="ml-auto text-[10px] font-mono-code text-[var(--text-muted)]">
                                  {Math.round(edge.confidence * 100)}%
                                </span>
                              </div>
                              <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                                {edge.evidence}
                              </div>
                            </div>
                          </button>
                        )
                      })}
                    </div>

                    {/* Action Footer */}
                    {msg.ingestionPreview.status === 'pending' ? (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          onClick={() =>
                            void handleConfirmIngestion(msg.id, msg.ingestionPreview!)
                          }
                          disabled={committingMsgId === msg.id}
                          className="flex-1 py-2 px-3 rounded-xl bg-[var(--brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
                        >
                          {committingMsgId === msg.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          {committingMsgId === msg.id
                            ? '正在入库并写入星图…'
                            : '确认入库并生长到星图'}
                        </button>
                        <button
                          onClick={() => handleDiscardIngestion(msg.id)}
                          disabled={committingMsgId === msg.id}
                          className="py-2 px-3 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-40 text-xs text-[var(--text-secondary)] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    ) : msg.ingestionPreview.status === 'saved' &&
                      msg.ingestionPreview.savedNodeId ? (
                      <button
                        onClick={() =>
                          onSelectNode(msg.ingestionPreview!.savedNodeId!)
                        }
                        className="w-full py-1.5 px-3 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--brand)] flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        在星图中定位新节点
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <div className="text-xs text-[var(--text-muted)] text-center">
                        已取消本次入库草稿
                      </div>
                    )}
                  </div>
                )}

                {/* === 2. Graph-RAG Association Q&A Card === */}
                {msg.qaResult && (
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 shadow-sm space-y-3">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                        <BookOpen className="w-3 h-3" />
                        知识库溯源
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] font-mono-code">
                        激活 {msg.qaResult.activatedNodeIds.length} 节点 ·{' '}
                        {msg.qaResult.activatedEdgeIds.length} 边
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      {renderMarkdownLines(msg.qaResult.fromVault)}
                    </div>

                    {/* Matched Louvain Knowledge Communities */}
                    {msg.qaResult.matchedCommunities &&
                      msg.qaResult.matchedCommunities.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          <div className="text-[11px] font-medium text-[var(--text-muted)]">
                            宏观命中社区（点击在星图中聚焦整个社区）
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {msg.qaResult.matchedCommunities.map((mc) => (
                              <button
                                key={mc.id}
                                title={mc.summary}
                                onClick={() => {
                                  const nodeSet = new Set(mc.nodeIds)
                                  const commEdges = edges
                                    .filter(
                                      (e) =>
                                        nodeSet.has(e.sourceId) &&
                                        nodeSet.has(e.targetId)
                                    )
                                    .map((e) => e.id)
                                  onHighlightSubgraph(mc.nodeIds, commEdges)
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[var(--border-subtle)] hover:border-[var(--brand)] bg-[var(--bg-subtle)]/75 text-[11px] transition cursor-pointer"
                              >
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: mc.color }}
                                />
                                <span className="font-medium">{mc.name}</span>
                                <span className="text-[10px] font-mono-code text-[var(--text-muted)]">
                                  {mc.nodeIds.length}卡
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                    {msg.qaResult.aiExtension && (
                      <div className="rounded-xl p-2.5 bg-[var(--brand-soft)]/55 border border-[var(--brand)]/20 text-xs space-y-1">
                        <div className="font-semibold text-[var(--brand)] flex items-center gap-1">
                          <Wand2 className="w-3.5 h-3.5" />
                          延伸思考
                        </div>
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          {msg.qaResult.aiExtension}
                        </p>
                      </div>
                    )}

                    {/* Citations List */}
                    <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        引文溯源（点击查看原卡片）
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.qaResult.citations.map((c) => (
                          <button
                            key={c.nodeId}
                            onClick={() => onSelectNode(c.nodeId)}
                            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--brand)] bg-[var(--bg-subtle)]/60 text-[11px] transition cursor-pointer"
                          >
                            <span className="font-mono-code font-semibold text-[var(--brand)]">
                              [{c.index}]
                            </span>
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{
                                backgroundColor: NODE_TYPE_META[c.type].color,
                              }}
                            />
                            <span className="max-w-[160px] truncate font-medium">
                              {c.title}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      onClick={() =>
                        onHighlightSubgraph(
                          msg.qaResult!.activatedNodeIds,
                          msg.qaResult!.activatedEdgeIds,
                          msg.qaResult!.pathNodeIds
                        )
                      }
                      className="w-full py-2 px-3 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--brand)] flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <GitBranch className="w-3.5 h-3.5" />
                      在知识星图中高亮本次激活子图
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        {isThinking && (
          <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)] px-3 py-2 rounded-xl bg-[var(--bg-subtle)] w-fit">
            <span className="w-2 h-2 rounded-full bg-[var(--brand)] animate-ping" />
            正在检索向量库并执行图谱多跳推理…
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Dynamic Graph-Aware Recommendations + Refresh */}
      <div className="shrink-0 px-3.5 pt-2.5 pb-1.5 border-t border-[var(--border-subtle)]/60 space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>猜你想问 / 快捷记录</span>
          <button
            onClick={() => setSuggestionSeed((s) => s + 1)}
            className="inline-flex items-center gap-1 hover:text-[var(--brand)] transition cursor-pointer"
            title="基于你的最新图谱换一批推荐"
          >
            <RefreshCw className="w-3 h-3" />
            换一批
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {dynamicPrompts.map((p, idx) => (
            <button
              key={`${suggestionSeed}-${idx}`}
              onClick={() => {
                if (p.mode === 'ingest') {
                  setMode('ingest')
                  setInput(p.text)
                } else {
                  void sendMessage(p.text, 'qa')
                }
              }}
              className="shrink-0 px-2.5 py-1 rounded-full border border-[var(--border-subtle)] hover:border-[var(--brand)] bg-[var(--bg-subtle)]/60 text-[11px] text-[var(--text-secondary)] hover:text-[var(--brand)] transition cursor-pointer"
            >
              {p.mode === 'ingest' ? '✨ ' : '🔎 '}
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Composer with Integrated Distinct Mode Selector */}
      <div className="shrink-0 px-3 pb-3 pt-1">
        <input
          ref={fileInputRef}
          type="file"
          accept=".md,.txt,.pdf,.epub,.docx,.json,.csv,.png,.jpg,.jpeg,.webp"
          onChange={handleFilePick}
          className="hidden"
        />
        <div
          className={`rounded-2xl border bg-[var(--bg-canvas)] px-3 pt-2.5 pb-2 transition ${
            mode === 'ingest'
              ? 'border-emerald-500/50 focus-within:border-emerald-500'
              : mode === 'qa'
                ? 'border-[var(--brand)]/50 focus-within:border-[var(--brand)]'
                : 'border-[var(--border-strong)] focus-within:border-[var(--brand)]'
          }`}
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void sendMessage()
              }
            }}
            rows={2}
            placeholder={
              mode === 'ingest'
                ? '【强制入库】输入心得、粘贴链接或传文档，将直接拆解为知识卡片草稿…'
                : mode === 'qa'
                  ? '【强制问答】任何输入都将检索你的知识图谱并输出溯源关联分析…'
                  : '发一段心得/链接自动入库，或直接提问检索关联… (Enter 发送)'
            }
            className="w-full bg-transparent resize-none outline-none text-[13px] leading-relaxed placeholder:text-[var(--text-muted)]"
          />
          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--border-subtle)]/60">
            <div className="flex items-center gap-1">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={isThinking}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-50 text-[var(--text-secondary)] hover:text-[var(--brand)] transition cursor-pointer"
                title="上传文件入库（MD / PDF / EPUB / Word / TXT / 图片）"
              >
                {uploadingFile ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--brand)]" />
                ) : (
                  <Paperclip className="w-3.5 h-3.5" />
                )}
              </button>
              <div className="flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-lg text-[11px]">
                {(
                  [
                    { id: 'auto', label: '自动' },
                    { id: 'ingest', label: '强制入库' },
                    { id: 'qa', label: '强制问答' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    onClick={() => setMode(m.id)}
                    className={`px-2 py-0.5 rounded-md font-medium transition cursor-pointer ${
                      mode === m.id
                        ? m.id === 'ingest'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-[var(--brand)] text-white shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            <button
              onClick={() => void sendMessage()}
              disabled={!input.trim() || isThinking}
              className={`px-2.5 py-1.5 rounded-xl disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1 transition cursor-pointer shrink-0 ${
                mode === 'ingest'
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-[var(--brand)] hover:bg-[var(--brand-hover)]'
              }`}
            >
              {isThinking ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{isThinking ? '处理中…' : mode === 'ingest' ? '拆解' : '发送'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
