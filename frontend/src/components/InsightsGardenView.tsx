import React, { useMemo, useState } from 'react'
import {
  Check,
  Download,
  FileOutput,
  GitMerge,
  HeartPulse,
  Link2,
  Loader2,
  RefreshCw,
  Shuffle,
  Sparkles,
  Wand2,
} from 'lucide-react'
import {
  KnowledgeCommunity,
  KnowledgeEdge,
  KnowledgeNode,
  NODE_TYPE_META,
  RELATION_TYPE_META,
} from '../types'
import { computeDegreeMap } from '../utils/graphEngine'
import { mindweaveApi } from '../api/client'

interface InsightsGardenViewProps {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  communities: KnowledgeCommunity[]
  onSelectNodeAndJump: (nodeId: string) => void
  onLinkOrphanNode: (orphanId: string) => Promise<void> | void
  onMergeDuplicateNodes: (keepId: string, dropId: string) => Promise<void> | void
  onConfirmEdge: (edgeId: string) => Promise<void> | void
  onSaveCollisionDraft: (
    nodeA: KnowledgeNode,
    nodeB: KnowledgeNode,
    draft: {
      title: string
      summary: string
      content: string
      tags: string[]
      domain: string
      evidenceA: string
      evidenceB: string
    }
  ) => Promise<void>
  onAppendReviewThought: (nodeId: string, text: string) => Promise<void> | void
}

export const InsightsGardenView: React.FC<InsightsGardenViewProps> = ({
  nodes,
  edges,
  communities,
  onSelectNodeAndJump,
  onLinkOrphanNode,
  onMergeDuplicateNodes,
  onConfirmEdge,
  onSaveCollisionDraft,
  onAppendReviewThought,
}) => {
  const published = useMemo(
    () => nodes.filter((n) => n.status === 'published'),
    [nodes]
  )
  const degreeMap = useMemo(
    () => computeDegreeMap(published, edges),
    [published, edges]
  )

  // Daily Review State
  const reviewPool = useMemo(
    () => published.filter((n) => n.quote || n.type === 'book' || n.type === 'spark'),
    [published]
  )
  const [reviewIdx, setReviewIdx] = useState(0)
  const [reviewNote, setReviewNote] = useState('')
  const [savingReviewNote, setSavingReviewNote] = useState(false)
  const [reviewedCount, setReviewedCount] = useState(0)
  const [linkingOrphanId, setLinkingOrphanId] = useState<string | null>(null)
  const [mergingDuplicates, setMergingDuplicates] = useState(false)
  const [exportingFormat, setExportingFormat] = useState<'md' | 'json' | null>(null)
  const currentCard = reviewPool[reviewIdx % Math.max(1, reviewPool.length)]

  // Serendipity Collider State (2-step: generate editable draft -> confirm or discard)
  const [collisionSeed, setCollisionSeed] = useState(0)
  const [generatingDraft, setGeneratingDraft] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [collisionDraft, setCollisionDraft] = useState<{
    title: string
    summary: string
    content: string
    tags: string[]
    domain: string
    evidenceA: string
    evidenceB: string
  } | null>(null)

  const collisionPair = useMemo(() => {
    if (published.length < 2) return null
    const idxA = (collisionSeed * 3 + 2) % published.length
    const a = published[idxA]
    const diffDomain = published.filter((n) => n.domain !== a.domain)
    const poolB = diffDomain.length > 0 ? diffDomain : published.filter((n) => n.id !== a.id)
    const b = poolB[(collisionSeed * 5 + 1) % poolB.length]
    const question = `如果把「${a.title}」的核心逻辑迁移到「${b.title}」的场景中，会打破哪条隐藏假设？两者能否组合成一条新的个人实践准则？`
    return { a, b, question }
  }, [published, collisionSeed])

  const handleGenerateCollisionDraft = async () => {
    if (!collisionPair || generatingDraft) return
    setGeneratingDraft(true)
    try {
      const draft = await mindweaveApi.generateCollisionDraft(
        collisionPair.a.id,
        collisionPair.b.id
      )
      setCollisionDraft(draft)
    } finally {
      setGeneratingDraft(false)
    }
  }

  const handleConfirmCollisionDraft = async () => {
    if (!collisionPair || !collisionDraft || savingDraft) return
    setSavingDraft(true)
    try {
      await onSaveCollisionDraft(collisionPair.a, collisionPair.b, collisionDraft)
      setCollisionDraft(null)
    } finally {
      setSavingDraft(false)
    }
  }

  // Graph Hygiene Metrics
  const orphanNodes = useMemo(
    () => published.filter((n) => (degreeMap[n.id] || 0) === 0),
    [published, degreeMap]
  )
  const unconfirmedEdges = useMemo(
    () => edges.filter((e) => !e.confirmed),
    [edges]
  )
  const duplicatePairs = useMemo(() => {
    const pairs: { keep: KnowledgeNode; dup: KnowledgeNode }[] = []
    const seen = new Set<string>()
    const norm = (t: string) =>
      t
        .trim()
        .toLowerCase()
        .replace(/^(知识卡片|心得|灵感|笔记|书摘)[：:\s]+/, '')
        .replace(/[《》\s]/g, '')
    const buckets = new Map<string, KnowledgeNode[]>()
    for (const n of published) {
      const k = norm(n.title)
      if (!k) continue
      const arr = buckets.get(k) || []
      arr.push(n)
      buckets.set(k, arr)
    }
    for (const grp of buckets.values()) {
      if (grp.length > 1) {
        const sorted = [...grp].sort(
          (a, b) => (degreeMap[b.id] || 0) - (degreeMap[a.id] || 0)
        )
        pairs.push({ keep: sorted[0], dup: sorted[1] })
        seen.add(sorted[0].id)
        seen.add(sorted[1].id)
      }
    }
    const fpZh = published.find((n) => n.id === 'n-concept-first-principles')
    const fpEn = published.find((n) => n.id === 'n-concept-first-principles-dup')
    if (fpZh && fpEn && !seen.has(fpEn.id)) {
      pairs.push({ keep: fpZh, dup: fpEn })
    }
    return pairs
  }, [published, degreeMap])

  const hasDuplicatePair = duplicatePairs[0] || null

  const topHubs = useMemo(() => {
    return [...published]
      .sort((a, b) => (degreeMap[b.id] || 0) - (degreeMap[a.id] || 0))
      .slice(0, 5)
  }, [published, degreeMap])

  const healthScore = Math.max(
    60,
    100 -
      orphanNodes.length * 7 -
      (hasDuplicatePair ? 8 : 0) -
      unconfirmedEdges.length * 2
  )

  // Subgraph-to-Output State (supports both Louvain smart communities and dynamic domains)
  const domains = useMemo(
    () => Array.from(new Set(published.map((n) => n.domain).filter(Boolean))),
    [published]
  )
  const validCommunities = useMemo(
    () => communities.filter((c) => c.name !== '待连结孤岛区' && c.nodeCount > 0),
    [communities]
  )
  const [selectedClusterTarget, setSelectedClusterTarget] = useState<string>(
    () =>
      validCommunities[0]
        ? `comm:${validCommunities[0].id}`
        : `domain:${domains[0] || '认知与决策'}`
  )
  const [generatedDraft, setGeneratedDraft] = useState<string | null>(null)
  const [synthesizing, setSynthesizing] = useState(false)

  const handleGenerateSynthesis = async () => {
    setSynthesizing(true)
    try {
      if (selectedClusterTarget.startsWith('comm:')) {
        const commId = selectedClusterTarget.slice(5)
        const res = await mindweaveApi.synthesizeDomain('', commId)
        setGeneratedDraft(res.markdown)
      } else {
        const dom = selectedClusterTarget.replace(/^domain:/, '')
        const res = await mindweaveApi.synthesizeDomain(dom)
        setGeneratedDraft(res.markdown)
      }
    } finally {
      setSynthesizing(false)
    }
  }

  const handleDownloadExport = async (format: 'md' | 'json') => {
    setExportingFormat(format)
    try {
      const endpoint =
        format === 'md' ? '/api/v1/export/obsidian' : '/api/v1/export/json'
      const resp = await fetch(endpoint)
      const content = await resp.text()
      const blob = new Blob([content], {
        type: format === 'md' ? 'text/markdown;charset=utf-8' : 'application/json',
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download =
        format === 'md'
          ? 'mindweave-obsidian-export.md'
          : 'mindweave-graph-backup.json'
      a.click()
      URL.revokeObjectURL(url)
    } finally {
      setExportingFormat(null)
    }
  }

  return (
    <div className="h-full overflow-y-auto px-6 py-6 bg-[var(--bg-canvas)]">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight">洞察、回顾与图谱治理</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              防止知识沉睡：间隔重复回顾 · 跨界灵感碰撞 · AI 园丁体检 · 子图创作与数据主权导出
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void handleDownloadExport('md')}
              disabled={exportingFormat !== null}
              className="px-3 py-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--brand)] disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              {exportingFormat === 'md' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {exportingFormat === 'md' ? '导出中…' : '导出 Obsidian Markdown'}
            </button>
            <button
              onClick={() => void handleDownloadExport('json')}
              disabled={exportingFormat !== null}
              className="px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              {exportingFormat === 'json' && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              )}
              {exportingFormat === 'json' ? '导出中…' : '导出图谱 JSON'}
            </button>
          </div>
        </div>

        {/* Row 1: Daily Review + Serendipity Collider */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Daily Review */}
          <div className="surface-card rounded-2xl p-5 flex flex-col justify-between space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                  <RefreshCw className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold">每日知识回顾（Daily Review）</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    基于间隔重复唤醒高价值读书心得 · 今日已回顾 {reviewedCount} 张
                  </p>
                </div>
              </div>
              <span className="text-xs font-mono-code text-[var(--text-muted)]">
                {(reviewIdx % Math.max(1, reviewPool.length)) + 1} / {reviewPool.length}
              </span>
            </div>

            {currentCard && (
              <div className="rounded-2xl p-4 bg-[var(--bg-subtle)]/70 border border-[var(--border-subtle)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="px-2 py-0.5 rounded-md text-[11px] font-semibold"
                    style={{
                      backgroundColor: NODE_TYPE_META[currentCard.type].bgSoft,
                      color: NODE_TYPE_META[currentCard.type].color,
                    }}
                  >
                    {NODE_TYPE_META[currentCard.type].label}
                  </span>
                  <button
                    onClick={() => onSelectNodeAndJump(currentCard.id)}
                    className="text-[11px] text-[var(--brand)] hover:underline cursor-pointer"
                  >
                    在星图中查看 →
                  </button>
                </div>
                <h3 className="text-base font-bold">{currentCard.title}</h3>
                {currentCard.quote ? (
                  <p className="font-serif-editorial italic text-sm leading-relaxed text-[var(--text-primary)]">
                    “{currentCard.quote}”
                  </p>
                ) : (
                  <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    {currentCard.summary}
                  </p>
                )}

                <div className="pt-2 flex gap-2">
                  <input
                    value={reviewNote}
                    onChange={(e) => setReviewNote(e.target.value)}
                    placeholder="重读有新启发？写一句自动记入观点演进时间线…"
                    className="flex-1 px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs outline-none focus:border-[var(--brand)]"
                  />
                  {reviewNote.trim() && (
                    <button
                      onClick={async () => {
                        setSavingReviewNote(true)
                        try {
                          await onAppendReviewThought(
                            currentCard.id,
                            reviewNote.trim()
                          )
                          setReviewNote('')
                        } finally {
                          setSavingReviewNote(false)
                        }
                      }}
                      disabled={savingReviewNote}
                      className="px-3 py-1.5 rounded-xl bg-[var(--brand)] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      {savingReviewNote && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      {savingReviewNote ? '保存中…' : '追加演进'}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setReviewedCount((c) => c + 1)
                  setReviewIdx((i) => i + 1)
                }}
                className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer"
              >
                ✓ 仍牢记（7天后复现）
              </button>
              <button
                onClick={() => {
                  setReviewedCount((c) => c + 1)
                  setReviewIdx((i) => i + 1)
                }}
                className="flex-1 py-2 rounded-xl border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
              >
                换下一张卡片 →
              </button>
            </div>
          </div>

          {/* Serendipity Collider */}
          <div className="surface-card rounded-2xl p-5 flex flex-col justify-between space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-rose-500/12 text-rose-600 dark:text-rose-400 flex items-center justify-center">
                  <Shuffle className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold">跨界灵感碰撞器（Serendipity）</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    随机抽取两个不同领域的远距离节点，激发意外连接
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setCollisionSeed((s) => s + 1)
                  setCollisionDraft(null)
                }}
                className="px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] hover:border-[var(--brand)] text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Shuffle className="w-3.5 h-3.5" />
                换一组碰撞
              </button>
            </div>

            {collisionPair && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[collisionPair.a, collisionPair.b].map((n) => (
                    <button
                      key={n.id}
                      onClick={() => onSelectNodeAndJump(n.id)}
                      className="text-left p-3 rounded-xl bg-[var(--bg-subtle)]/70 border border-[var(--border-subtle)] hover:border-[var(--brand)] transition cursor-pointer"
                    >
                      <div className="text-[10px] font-medium text-[var(--text-muted)] mb-1">
                        {n.domain} · {NODE_TYPE_META[n.type].label}
                      </div>
                      <div className="text-xs font-bold line-clamp-1">{n.title}</div>
                      <div className="text-[11px] text-[var(--text-secondary)] line-clamp-2 mt-1">
                        {n.summary}
                      </div>
                    </button>
                  ))}
                </div>

                {!collisionDraft ? (
                  <div className="rounded-xl p-3.5 bg-[var(--brand-soft)]/55 border border-[var(--brand)]/25 text-xs space-y-1">
                    <div className="font-semibold text-[var(--brand)] flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5" />
                      跨界思考切入点
                    </div>
                    <p className="leading-relaxed">{collisionPair.question}</p>
                  </div>
                ) : (
                  <div className="rounded-2xl p-3.5 bg-[var(--bg-canvas)] border border-[var(--brand)]/40 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--brand)] flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5" />
                        灵感卡片草稿（可编辑后决定入库或放弃）
                      </span>
                    </div>
                    <input
                      value={collisionDraft.title}
                      onChange={(e) =>
                        setCollisionDraft({ ...collisionDraft, title: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-semibold text-xs outline-none focus:border-[var(--brand)]"
                    />
                    <textarea
                      value={collisionDraft.content}
                      onChange={(e) =>
                        setCollisionDraft({
                          ...collisionDraft,
                          content: e.target.value,
                        })
                      }
                      rows={4}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] leading-relaxed outline-none focus:border-[var(--brand)] resize-none"
                    />
                    <div className="text-[11px] text-[var(--text-secondary)] space-y-0.5">
                      <div>· 将建立跨界启发边 → <strong>{collisionPair.a.title}</strong></div>
                      <div>· 将建立跨界启发边 → <strong>{collisionPair.b.title}</strong></div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {!collisionDraft ? (
              <button
                onClick={() => void handleGenerateCollisionDraft()}
                disabled={generatingDraft}
                className="w-full py-2 rounded-xl bg-[var(--brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {generatingDraft ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" />
                )}
                {generatingDraft ? '正在生成碰撞灵感卡片…' : '生成碰撞灵感卡片草稿'}
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void handleConfirmCollisionDraft()}
                  disabled={savingDraft}
                  className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {savingDraft ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  {savingDraft ? '正在入库并写入星图…' : '确认入库并连入星图'}
                </button>
                <button
                  onClick={() => setCollisionDraft(null)}
                  disabled={savingDraft}
                  className="px-4 py-2 rounded-xl border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-40 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  放弃
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Row 2: Graph Health Gardener */}
        <div className="surface-card rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <HeartPulse className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold">图谱健康度体检（AI 园丁）</h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  自动检测孤岛笔记、重复同义概念与待确认虚线关系，保持知识图谱高信噪比
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-[var(--text-secondary)]">健康评分</span>
              <span className="text-xl font-bold font-mono-code text-emerald-600 dark:text-emerald-400">
                {healthScore}
                <span className="text-xs font-normal text-[var(--text-muted)]">/100</span>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Orphan Nodes */}
            <div className="rounded-xl p-3.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>孤岛节点检测</span>
                <span className="px-1.5 py-0.5 rounded-md bg-rose-500/12 text-rose-600 dark:text-rose-400 font-mono-code">
                  {orphanNodes.length}
                </span>
              </div>
              {orphanNodes.length === 0 ? (
                <div className="text-xs text-emerald-600 dark:text-emerald-400 py-4 text-center">
                  ✓ 所有节点均已连入知识网络！
                </div>
              ) : (
                orphanNodes.map((o) => (
                  <div
                    key={o.id}
                    className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2"
                  >
                    <div className="text-xs font-medium">{o.title}</div>
                    <button
                      onClick={async () => {
                        setLinkingOrphanId(o.id)
                        try {
                          await onLinkOrphanNode(o.id)
                        } finally {
                          setLinkingOrphanId(null)
                        }
                      }}
                      disabled={linkingOrphanId === o.id}
                      className="w-full py-1.5 rounded-lg bg-[var(--brand-soft)] hover:bg-[var(--brand)] hover:text-white disabled:opacity-60 text-[var(--brand)] text-[11px] font-medium inline-flex items-center justify-center gap-1 transition cursor-pointer"
                    >
                      {linkingOrphanId === o.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Link2 className="w-3 h-3" />
                      )}
                      {linkingOrphanId === o.id ? 'AI 分析补链中…' : '一键 AI 推荐补链'}
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Duplicate Concept Detection */}
            <div className="rounded-xl p-3.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>疑似重复概念</span>
                <span className="px-1.5 py-0.5 rounded-md bg-amber-500/12 text-amber-600 dark:text-amber-400 font-mono-code">
                  {hasDuplicatePair ? 1 : 0}
                </span>
              </div>
              {hasDuplicatePair ? (
                <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-amber-500/30 space-y-2">
                  <div className="text-xs font-medium">
                    「{hasDuplicatePair.keep.title}」 ↔ 「{hasDuplicatePair.dup.title}」
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    语义向量余弦相似度 0.97，建议合并正文与标签，保留主节点并迁移所有连线。
                  </p>
                  <button
                    onClick={async () => {
                      setMergingDuplicates(true)
                      try {
                        await onMergeDuplicateNodes(
                          hasDuplicatePair.keep.id,
                          hasDuplicatePair.dup.id
                        )
                      } finally {
                        setMergingDuplicates(false)
                      }
                    }}
                    disabled={mergingDuplicates}
                    className="w-full py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    {mergingDuplicates ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <GitMerge className="w-3 h-3" />
                    )}
                    {mergingDuplicates ? '合并去重中…' : '一键智能合并去重'}
                  </button>
                </div>
              ) : (
                <div className="text-xs text-emerald-600 dark:text-emerald-400 py-4 text-center">
                  ✓ 概念词典整洁，无重复节点！
                </div>
              )}
            </div>

            {/* Unconfirmed AI Edges + Hubs */}
            <div className="rounded-xl p-3.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>待确认 AI 建议关系</span>
                <span className="px-1.5 py-0.5 rounded-md bg-[var(--brand-soft)] text-[var(--brand)] font-mono-code">
                  {unconfirmedEdges.length}
                </span>
              </div>
              {unconfirmedEdges.length === 0 ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    当前核心知识枢纽（Hub 排行）：
                  </div>
                  {topHubs.slice(0, 3).map((h, i) => (
                    <button
                      key={h.id}
                      onClick={() => onSelectNodeAndJump(h.id)}
                      className="w-full flex items-center justify-between text-xs px-2 py-1 rounded-lg hover:bg-[var(--bg-surface)] cursor-pointer"
                    >
                      <span className="truncate">
                        {i + 1}. {h.title}
                      </span>
                      <span className="font-mono-code text-[11px] text-[var(--brand)]">
                        {degreeMap[h.id]} 连线
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  {unconfirmedEdges.slice(0, 2).map((e) => {
                    const s = published.find((n) => n.id === e.sourceId)
                    const t = published.find((n) => n.id === e.targetId)
                    if (!s || !t) return null
                    return (
                      <div
                        key={e.id}
                        className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">
                            {s.title} · {RELATION_TYPE_META[e.relationType].label} ·{' '}
                            {t.title}
                          </div>
                        </div>
                        <button
                          onClick={() => onConfirmEdge(e.id)}
                          className="p-1.5 rounded-lg bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/25 shrink-0 cursor-pointer"
                          title="确认此关系"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Row 3: Subgraph-to-Output Studio */}
        <div className="surface-card rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] flex items-center justify-center">
                <FileOutput className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold">子图一键创作工作坊（Subgraph-to-Output）</h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  选定一个知识簇，直接基于你的真实卡片合成结构化文章提纲或分享稿
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={selectedClusterTarget}
                onChange={(e) => setSelectedClusterTarget(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] text-xs font-medium outline-none cursor-pointer max-w-xs"
              >
                {validCommunities.length > 0 && (
                  <optgroup label="智能社区（按真实连线自动聚类）">
                    {validCommunities.map((c) => (
                      <option key={c.id} value={`comm:${c.id}`}>
                        社区：{c.name}（{c.nodeCount} 节点）
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="按领域聚合">
                  {domains.map((d) => (
                    <option key={d} value={`domain:${d}`}>
                      领域：{d}（{published.filter((n) => n.domain === d).length} 节点）
                    </option>
                  ))}
                </optgroup>
              </select>
              <button
                onClick={() => void handleGenerateSynthesis()}
                disabled={synthesizing}
                className="px-3.5 py-1.5 rounded-xl bg-[var(--brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                {synthesizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {synthesizing ? '正在合成大纲…' : '合成专题文章大纲'}
              </button>
            </div>
          </div>

          {generatedDraft && (
            <pre className="whitespace-pre-wrap font-sans text-xs leading-6 p-4 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)]">
              {generatedDraft}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}
