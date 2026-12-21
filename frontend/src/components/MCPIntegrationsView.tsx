import React, { useState } from 'react'
import {
  Activity,
  Check,
  Copy,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react'
import { KnowledgeEdge, KnowledgeNode, MCPLogEntry } from '../types'
import { mindweaveApi } from '../api/client'

interface MCPIntegrationsViewProps {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  endpoint: string
  token: string
  storageBackend: string
  logs: MCPLogEntry[]
  onUpdateLogs: (logs: MCPLogEntry[]) => void
  onUpdateToken: (token: string) => void
  onRefreshGraph: () => Promise<void>
  onNotify: (msg: string) => void
}

type ClientTab = 'claude' | 'cursor' | 'antigravity' | 'cherry'

const MCP_TOOLS = [
  {
    name: 'ask_knowledge',
    desc: '混合 Graph-RAG 检索与关联分析（pgvector 语义 + 关键词 + 图谱多跳）',
    sampleArgs: '{"query": "思考快与慢的系统1和反脆弱有什么冲突？", "depth": 2}',
  },
  {
    name: 'list_nodes',
    desc: '按状态/类型/领域/标签列举已有节点，供外部智能体精准获取 ID 与标题',
    sampleArgs: '{"status": "published", "limit": 10}',
  },
  {
    name: 'link_nodes',
    desc: '专门给两个【已存在】节点新建或更新语义关联边（带关系类型与具体依据，绝不新建重复节点）',
    sampleArgs:
      '{"source": "《刻意练习》", "target": "复利效应", "relation_type": "SUPPORTS", "evidence": "高频即时反馈驱动的心理表征迭代，是个人能力复利增长的微观引擎。"}',
  },
  {
    name: 'update_node',
    desc: '精细修改已有节点的标题/摘要/正文/标签/状态，或追加「观点演进时间线」',
    sampleArgs:
      '{"node_id_or_title": "系统1与系统2", "append_evolution": {"text": "结合 MCP 与知识图谱，为外部智能体提供稳定可控的外部记忆。"}}',
  },
  {
    name: 'save_structured_note',
    desc: '【外部平台协同通道 · 同名防重 Upsert】结构化建卡并通过 links 指定每条边的关系类型与依据',
    sampleArgs:
      '{"title": "灵感：MCP 双通道协同", "summary": "外部智能体负责深度讨论提炼，本服务负责统一图谱存储与向量检索。", "content": "结合 MCP 双通道架构实现零冗余提炼。", "type": "spark", "links": [{"target": "MCP 模型上下文协议", "relation_type": "APPLIES_TO", "evidence": "利用标准 MCP 工具规范解耦外部推理与本地图谱存储。"}]}',
  },
  {
    name: 'ingest_raw',
    desc: '【本服务处理通道】原始读书心得/灵感自动拆解、抽取关系与认知冲突并入库',
    sampleArgs:
      '{"content": "好的个人知识系统架构应该像杠铃策略一样，数据底座稳健，智能体协议层灵活。", "auto_publish": true}',
  },
  {
    name: 'find_connections',
    desc: '图谱最短路径与隐性跨领域桥接发现',
    sampleArgs: '{"concept_a": "复利效应", "concept_b": "刻意练习"}',
  },
  {
    name: 'get_graph_health',
    desc: 'AI 园丁图谱健康体检：返回孤岛节点、重复节点组、待确认虚线边与核心 Hub',
    sampleArgs: '{}',
  },
  {
    name: 'explore_communities',
    desc: '获取 Louvain 自动发现的知识社区与 AI 宏观综述（支持 refresh=true 触发重新聚类）',
    sampleArgs: '{"refresh": false}',
  },
  {
    name: 'merge_nodes',
    desc: '无损合并两个重复节点（保留主节点并迁移正文、标签与全部关联边）',
    sampleArgs: '{"keep": "第一性原理", "drop": "First Principles Thinking"}',
  },
  {
    name: 'explore_node',
    desc: '查看指定节点的完整正文、观点演进时间线及 k-hop 邻居与关联边详情',
    sampleArgs: '{"query_or_id": "系统1与系统2", "hops": 1}',
  },
  {
    name: 'ingest_url',
    desc: '抓取网页或文章链接正文并结合个人思考入库（默认存入 Inbox 待审）',
    sampleArgs: '{"url": "https://example.com", "user_thought": "核心框架值得参考", "auto_publish": false}',
  },
  {
    name: 'unlink_nodes',
    desc: '删除指定关联边（支持传 edge_id 或 source + target）',
    sampleArgs: '{"source": "系统1与系统2", "target": "Graph-RAG 检索增强"}',
  },
  {
    name: 'delete_node',
    desc: '删除单个或批量删除知识节点，自动级联清理关联边与文档切片并实时推送前端',
    sampleArgs: '{"node_id_or_title": "请替换为要删除的节点ID或标题"}',
  },
  {
    name: 'get_daily_review',
    desc: '拉取今日待回顾读书心得卡片',
    sampleArgs: '{"count": 3}',
  },
]

export const MCPIntegrationsView: React.FC<MCPIntegrationsViewProps> = ({
  nodes,
  edges,
  endpoint: initialEndpoint,
  token,
  storageBackend,
  logs,
  onUpdateLogs,
  onUpdateToken,
  onRefreshGraph,
  onNotify,
}) => {
  const [endpoint, setEndpoint] = useState(initialEndpoint)
  const [showToken, setShowToken] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [clientTab, setClientTab] = useState<ClientTab>('cursor')
  const [selectedTool, setSelectedTool] = useState(MCP_TOOLS[0].name)
  const [toolOutput, setToolOutput] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [rotating, setRotating] = useState(false)

  const copyText = (id: string, text: string) => {
    navigator.clipboard?.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 1600)
  }

  const rotateToken = async () => {
    if (rotating) return
    setRotating(true)
    try {
      const res = await mindweaveApi.rotateMcpToken()
      onUpdateToken(res.token)
      onNotify('已重新生成远程 MCP Bearer Token，旧密钥已失效')
    } catch (err) {
      onNotify(`密钥轮换失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setRotating(false)
    }
  }

  const getClientConfig = (client: ClientTab) => {
    const maskedToken = showToken ? token : 'mw_live_********************************'
    if (client === 'cursor' || client === 'antigravity') {
      return JSON.stringify(
        {
          mcpServers: {
            mindweave: {
              url: endpoint,
              transport: 'streamable-http',
              headers: {
                Authorization: `Bearer ${maskedToken}`,
              },
            },
          },
        },
        null,
        2
      )
    }
    if (client === 'claude') {
      return JSON.stringify(
        {
          mcpServers: {
            mindweave: {
              command: 'npx',
              args: [
                '-y',
                'mcp-remote',
                endpoint,
                '--header',
                `Authorization: Bearer ${maskedToken}`,
              ],
            },
          },
        },
        null,
        2
      )
    }
    return `名称: MindWeave 个人知识图谱\n类型: Streamable HTTP (Remote MCP)\nURL: ${endpoint}\nHeader: Authorization: Bearer ${maskedToken}`
  }

  const runPlaygroundTool = async () => {
    const toolMeta = MCP_TOOLS.find((t) => t.name === selectedTool)
    if (!toolMeta || running) return
    setRunning(true)
    try {
      const parsedArgs = JSON.parse(toolMeta.sampleArgs)
      const res = await mindweaveApi.runMcpPlayground(selectedTool, parsedArgs)
      setToolOutput(JSON.stringify(res.result, null, 2))
      onUpdateLogs(res.logs)
      if (
        [
          'ingest_raw',
          'save_structured_note',
          'link_nodes',
          'update_node',
          'merge_nodes',
          'delete_node',
          'unlink_nodes',
          'explore_communities',
        ].includes(selectedTool)
      ) {
        await onRefreshGraph()
      }
      onNotify(`MCP 工具「${selectedTool}」调用完成`)
    } catch (err) {
      setToolOutput(
        JSON.stringify(
          { error: err instanceof Error ? err.message : String(err) },
          null,
          2
        )
      )
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto px-6 py-6 bg-[var(--bg-canvas)]">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight flex items-center gap-2.5">
              多平台智能体与远程 MCP 接入
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                服务运行中
              </span>
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              通过标准 MCP 协议在 Claude、Cursor、Antigravity、Cherry Studio 等多端随时读写你的个人知识图谱
            </p>
          </div>
        </div>

        {/* Cloud Infrastructure Status Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="surface-card rounded-2xl p-4 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-[var(--text-muted)]">当前后端存储引擎</div>
              <div className="text-sm font-bold">{storageBackend}</div>
              <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
                实时在线 · 支持向量与全文检索
              </div>
            </div>
          </div>

          <div className="surface-card rounded-2xl p-4 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-teal-500/12 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
              <Server className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-[var(--text-muted)]">远程 MCP 传输协议</div>
              <div className="text-sm font-bold">Streamable HTTP / SSE</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                支持多设备直连个人云服务器
              </div>
            </div>
          </div>

          <div className="surface-card rounded-2xl p-4 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-[var(--text-muted)]">当前知识库规模</div>
              <div className="text-sm font-bold font-mono-code">
                {nodes.filter((n) => n.status === 'published').length} 节点 · {edges.length} 语义边
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                另有 {nodes.filter((n) => n.status === 'inbox').length} 条待审 · Bearer Token 保护
              </div>
            </div>
          </div>
        </div>

        {/* Endpoint & Client Config Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Endpoint + Auth Token */}
          <div className="surface-card rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-bold flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[var(--brand)]" />
              远程 MCP 端点与鉴权密钥
            </h2>

            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                个人云服务器 MCP Endpoint（HTTPS）
              </label>
              <div className="flex gap-2">
                <input
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-code text-xs outline-none focus:border-[var(--brand)]"
                />
                <button
                  onClick={() => copyText('ep', endpoint)}
                  className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedId === 'ep' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Personal Access Token（Bearer 鉴权）
              </label>
              <div className="flex gap-2">
                <div className="flex-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-code text-xs truncate">
                  {showToken ? token : 'mw_live_••••••••••••••••••••••••••••'}
                </div>
                <button
                  onClick={() => setShowToken((s) => !s)}
                  className="px-2.5 py-2 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="显示/隐藏"
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => copyText('tok', token)}
                  className="px-2.5 py-2 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="复制密钥"
                >
                  {copiedId === 'tok' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => void rotateToken()}
                  disabled={rotating}
                  className="px-2.5 py-2 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                  title="重新生成密钥"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Client Config Snippets */}
            <div className="pt-2 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl">
                  {(
                    [
                      { id: 'cursor', label: 'Cursor' },
                      { id: 'antigravity', label: 'Antigravity' },
                      { id: 'claude', label: 'Claude' },
                      { id: 'cherry', label: 'Cherry Studio' },
                    ] as { id: ClientTab; label: string }[]
                  ).map((c) => (
                    <button
                      key={c.id}
                      onClick={() => setClientTab(c.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                        clientTab === c.id
                          ? 'bg-[var(--bg-surface)] text-[var(--brand)] shadow-xs'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => copyText('cfg', getClientConfig(clientTab))}
                  className="text-xs text-[var(--brand)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedId === 'cfg' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === 'cfg' ? '已复制配置' : '复制配置'}
                </button>
              </div>
              <pre className="p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--text-primary)]">
                {getClientConfig(clientTab)}
              </pre>
            </div>
          </div>

          {/* Interactive MCP Tool Playground */}
          <div className="surface-card rounded-2xl p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-[var(--brand)]" />
                  MCP 工具能力（15 项）
                </h2>
                <button
                  onClick={() => void runPlaygroundTool()}
                  disabled={running}
                  className="px-3 py-1.5 rounded-xl bg-[var(--brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {running ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  {running ? '调用中…' : '在线调用'}
                </button>
              </div>

              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                {MCP_TOOLS.map((t) => (
                  <button
                    key={t.name}
                    onClick={() => {
                      setSelectedTool(t.name)
                      setToolOutput(null)
                    }}
                    className={`w-full text-left p-2.5 rounded-xl border transition cursor-pointer ${
                      selectedTool === t.name
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)]/45'
                        : 'border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono-code text-xs font-semibold text-[var(--brand)]">
                        {t.name}()
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      {t.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                {toolOutput ? '工具返回结果' : '示例调用参数（点击上方“在线调用”可立即执行）'}
              </div>
              <pre className="p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-code text-[11px] leading-relaxed overflow-x-auto max-h-44">
                {toolOutput ||
                  MCP_TOOLS.find((t) => t.name === selectedTool)?.sampleArgs}
              </pre>
            </div>
          </div>
        </div>

        {/* Live MCP Activity Logs */}
        <div className="surface-card rounded-2xl p-5 space-y-3">
          <h2 className="text-sm font-bold flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-500" />
            多平台 MCP 近期调用审计日志
          </h2>
          <div className="divide-y divide-[var(--border-subtle)]">
            {logs.map((log) => (
              <div
                key={log.id}
                className="py-2.5 flex flex-wrap items-center gap-3 text-xs"
              >
                <span className="font-mono-code text-[11px] text-[var(--text-muted)] w-20">
                  {log.time}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] font-medium text-[11px] w-28 text-center">
                  {log.client}
                </span>
                <span className="font-mono-code text-[11px] text-[var(--brand)] font-semibold w-36">
                  {log.tool}
                </span>
                <span className="flex-1 text-[var(--text-secondary)] truncate">
                  {log.summary}
                </span>
                <span className="font-mono-code text-[11px] text-emerald-600 dark:text-emerald-400">
                  {log.latencyMs}ms
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
