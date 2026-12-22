import React from 'react'
import {
  Check,
  Clock,
  Edit3,
  ExternalLink,
  Link2,
  Quote,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import {
  KnowledgeEdge,
  KnowledgeNode,
  NODE_TYPE_META,
  RELATION_TYPE_META,
} from '../types'

interface NodeInspectorDrawerProps {
  node: KnowledgeNode
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  focusEgoHops: 0 | 1 | 2
  onSetFocusEgoHops: (hops: 0 | 1 | 2) => void
  onClose: () => void
  onSelectNode: (id: string) => void
  onOpenInEditor: (id: string) => void
  onStartLinkMode: (sourceId: string) => void
  onConfirmEdge: (edgeId: string) => void
  onDeleteEdge: (edgeId: string) => void
  onDeleteNode: (node: KnowledgeNode) => void
  onAskAboutNode: (node: KnowledgeNode) => void
}

export const NodeInspectorDrawer: React.FC<NodeInspectorDrawerProps> = ({
  node,
  nodes,
  edges,
  focusEgoHops,
  onSetFocusEgoHops,
  onClose,
  onSelectNode,
  onOpenInEditor,
  onStartLinkMode,
  onConfirmEdge,
  onDeleteEdge,
  onDeleteNode,
  onAskAboutNode,
}) => {
  const typeMeta = NODE_TYPE_META[node.type]
  const connectedEdges = edges.filter(
    (e) => e.sourceId === node.id || e.targetId === node.id
  )

  return (
    <div className="w-[370px] max-w-[92vw] h-full border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col shadow-lg z-20">
      {/* Top Header */}
      <div className="shrink-0 px-4 py-3.5 border-b border-[var(--border-subtle)] flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
            <span
              className="px-2 py-0.5 rounded-md text-[11px] font-semibold"
              style={{ backgroundColor: typeMeta.bgSoft, color: typeMeta.color }}
            >
              {typeMeta.label}
            </span>
            <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
              {node.domain}
            </span>
            <span className="text-[11px] font-mono-code text-[var(--text-muted)]">
              {node.createdAt}
            </span>
          </div>
          <h3 className="text-base font-bold leading-snug">{node.title}</h3>
          {node.author && (
            <div className="text-xs text-[var(--text-secondary)] mt-0.5">
              作者：{node.author}
            </div>
          )}
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Action Strip */}
      <div className="shrink-0 px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 flex items-center gap-1.5 flex-wrap">
        <button
          onClick={() => onOpenInEditor(node.id)}
          className="px-2.5 py-1.5 rounded-lg bg-[var(--brand)] hover:bg-[var(--brand-hover)] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Edit3 className="w-3.5 h-3.5" />
          编辑卡片
        </button>
        <button
          onClick={() => onStartLinkMode(node.id)}
          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Link2 className="w-3.5 h-3.5" />
          画布连线
        </button>
        <button
          onClick={() => onAskAboutNode(node)}
          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--brand)] text-xs font-medium text-[var(--brand)] inline-flex items-center gap-1 cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5" />
          深度联想
        </button>
        <button
          onClick={() => onDeleteNode(node)}
          className="ml-auto px-2 py-1.5 rounded-lg border border-rose-500/25 hover:bg-rose-500/12 text-xs font-medium text-rose-600 dark:text-rose-400 inline-flex items-center gap-1 transition cursor-pointer"
          title="删除此知识节点"
        >
          <Trash2 className="w-3.5 h-3.5" />
          删除
        </button>
      </div>

      {/* Ego Focus Bar */}
      <div className="shrink-0 px-4 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between text-xs">
        <span className="text-[var(--text-secondary)]">局部聚焦视野</span>
        <div className="flex items-center gap-1 bg-[var(--bg-subtle)] p-0.5 rounded-lg">
          {([0, 1, 2] as const).map((h) => (
            <button
              key={h}
              onClick={() => onSetFocusEgoHops(h)}
              className={`px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition ${
                focusEgoHops === h
                  ? 'bg-[var(--bg-surface)] text-[var(--brand)] shadow-xs'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              {h === 0 ? '全局' : `${h}-hop`}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* Summary */}
        <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {node.summary}
        </p>

        {/* Editorial Quote */}
        {node.quote && (
          <div className="rounded-xl p-3.5 bg-[var(--bg-subtle)]/80 border-l-[3px] border-[var(--brand)] space-y-1">
            <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
              <Quote className="w-3 h-3" />
              原文摘录 / 金句
            </div>
            <p className="font-serif-editorial text-[13px] leading-relaxed italic">
              “{node.quote}”
            </p>
          </div>
        )}

        {/* Tags & URL */}
        <div className="flex flex-wrap gap-1.5">
          {node.tags.map((t) => (
            <span
              key={t}
              className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
            >
              #{t}
            </span>
          ))}
        </div>

        {node.url && (
          <a
            href={node.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-[var(--brand)] hover:underline break-all"
          >
            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            {node.url}
          </a>
        )}

        {/* Connected Relations */}
        <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-[var(--text-secondary)]">
              知识图谱关联 ({connectedEdges.length})
            </h4>
          </div>

          {connectedEdges.length === 0 ? (
            <div className="rounded-xl p-3 bg-rose-500/8 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400">
              当前为「孤岛节点」，暂无任何图谱关联。点击上方「画布连线」或前往「洞察体检」一键补链。
            </div>
          ) : (
            <div className="space-y-2">
              {connectedEdges.map((e) => {
                const isOut = e.sourceId === node.id
                const otherId = isOut ? e.targetId : e.sourceId
                const other = nodes.find((n) => n.id === otherId)
                if (!other) return null
                const rel = RELATION_TYPE_META[e.relationType]
                return (
                  <div
                    key={e.id}
                    className={`rounded-xl p-2.5 border text-xs space-y-1.5 ${
                      e.confirmed
                        ? 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                        : 'border-amber-500/35 bg-amber-500/5 border-dashed'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0"
                        style={{
                          backgroundColor: rel.color + '1c',
                          color: rel.color,
                        }}
                      >
                        {isOut ? `${rel.label} →` : `← ${rel.label}`}
                      </span>
                      <button
                        onClick={() => onSelectNode(other.id)}
                        className="font-medium hover:text-[var(--brand)] truncate text-left cursor-pointer flex-1"
                      >
                        {other.title}
                      </button>
                      {!e.confirmed && (
                        <button
                          onClick={() => onConfirmEdge(e.id)}
                          title="确认此 AI 建议关系"
                          className="p-1 rounded-md bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/25 cursor-pointer"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                      )}
                      <button
                        onClick={() => onDeleteEdge(e.id)}
                        title="删除关系"
                        className="p-1 rounded-md hover:bg-rose-500/15 text-[var(--text-muted)] hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                      {e.evidence}
                    </p>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Idea Evolution Timeline */}
        {node.evolution && node.evolution.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
            <h4 className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              观点演进时间线 ({node.evolution.length})
            </h4>
            <div className="relative pl-4 space-y-3 before:content-[''] before:absolute before:left-1.5 before:top-1.5 before:bottom-1.5 before:w-px before:bg-[var(--border-strong)]">
              {node.evolution.map((ev) => (
                <div key={ev.id} className="relative text-xs">
                  <span className="absolute -left-[13px] top-1.5 w-2 h-2 rounded-full bg-[var(--brand)]" />
                  <div className="font-mono-code text-[10px] text-[var(--text-muted)] flex items-center gap-2">
                    <span>{ev.date}</span>
                    {ev.context && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)]">
                        {ev.context}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 leading-relaxed text-[var(--text-primary)]">
                    {ev.text}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
