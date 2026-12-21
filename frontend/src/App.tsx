import React, { useEffect, useMemo, useState } from 'react'
import {
  BookMarked,
  Clock,
  Compass,
  GitBranch,
  HeartPulse,
  Link2,
  Loader2,
  MessageSquareText,
  Moon,
  Network,
  PanelRightClose,
  PanelRightOpen,
  Plug,
  Plus,
  RefreshCw,
  Route,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import {
  AppView,
  ChatMessage,
  IngestionPreview,
  KnowledgeCommunity,
  KnowledgeEdge,
  KnowledgeNode,
  MCPLogEntry,
  ModelSettingsState,
  NODE_TYPE_META,
  NodeType,
  RELATION_TYPE_META,
  RelationType,
} from './types'
import {
  INITIAL_EDGES,
  INITIAL_MCP_LOGS,
  INITIAL_NODES,
} from './data/mockKnowledge'
import { GraphCanvas, GraphLayoutMode } from './components/GraphCanvas'
import { AgentChatPanel } from './components/AgentChatPanel'
import { NodeInspectorDrawer } from './components/NodeInspectorDrawer'
import { LibraryEditorView } from './components/LibraryEditorView'
import { InsightsGardenView } from './components/InsightsGardenView'
import { MCPIntegrationsView } from './components/MCPIntegrationsView'
import { ModelSettingsView } from './components/ModelSettingsView'
import { mindweaveApi } from './api/client'

export function App() {
  // Theme: Light Warm Paper by default + 1-click Dark Cosmos toggle
  const [darkMode, setDarkMode] = useState(false)
  const [activeView, setActiveView] = useState<AppView>('graph')

  // Core Knowledge Graph State (loaded live from FastAPI backend)
  const [nodes, setNodes] = useState<KnowledgeNode[]>(INITIAL_NODES)
  const [edges, setEdges] = useState<KnowledgeEdge[]>(INITIAL_EDGES)
  const [communities, setCommunities] = useState<KnowledgeCommunity[]>([])
  const [rebuildingCommunities, setRebuildingCommunities] = useState(false)
  const [activeCommunitySummary, setActiveCommunitySummary] =
    useState<KnowledgeCommunity | null>(null)
  const [mcpLogs, setMcpLogs] = useState<MCPLogEntry[]>(INITIAL_MCP_LOGS)
  const [mcpEndpoint, setMcpEndpoint] = useState('http://localhost:8000/mcp')
  const [mcpToken, setMcpToken] = useState('mw_live_9f8a72c4e1b04d6f89a1c3e5b7d9024a')
  const [storageBackend, setStorageBackend] = useState('PostgreSQL 16 + pgvector')
  const [backendConnected, setBackendConnected] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [modelSettings, setModelSettings] = useState<ModelSettingsState>({
    chatLlm: {
      provider: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-reasoner',
      temperature: 0.4,
      enabled: true,
      lastTestStatus: 'idle',
    },
    extractLlm: {
      provider: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      temperature: 0.1,
      enabled: true,
      lastTestStatus: 'idle',
    },
    embedding: {
      provider: '通义千问 DashScope',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: '',
      model: 'text-embedding-v3',
      dimensions: 1024,
      enabled: true,
      lastTestStatus: 'idle',
    },
    multimodal: {
      provider: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      apiKey: '',
      model: 'gemini-2.5-flash',
      temperature: 0.2,
      enabled: false,
      lastTestStatus: 'idle',
    },
    allowMcpStructuredBypass: true,
    autoConflictCheck: true,
  })

  // Graph Explorer UI State
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    'n-concept-sys12'
  )
  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>('force')
  const [focusEgoHops, setFocusEgoHops] = useState<0 | 1 | 2>(0)
  const [showEdgeLabels, setShowEdgeLabels] = useState(false)
  const [typeFilter, setTypeFilter] = useState<NodeType | 'all'>('all')
  const [timelineCutoffIdx, setTimelineCutoffIdx] = useState<number>(100) // percentage 0..100
  const [showTimelineBar, setShowTimelineBar] = useState(false)

  // Subgraph Highlighting & Path Finder
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<string[]>([])
  const [highlightedEdgeIds, setHighlightedEdgeIds] = useState<string[]>([])
  const [pathNodeIds, setPathNodeIds] = useState<string[]>([])
  const [showPathFinder, setShowPathFinder] = useState(false)
  const [pathStartId, setPathStartId] = useState('n-concept-compound')
  const [pathEndId, setPathEndId] = useState('n-book-peak')

  // Interactive Canvas Edge Creation
  const [linkModeSourceId, setLinkModeSourceId] = useState<string | null>(null)
  const [pendingLinkPair, setPendingLinkPair] = useState<{
    sourceId: string
    targetId: string
  } | null>(null)
  const [newEdgeType, setNewEdgeType] = useState<RelationType>('SUPPORTS')
  const [newEdgeEvidence, setNewEdgeEvidence] = useState('')

  // Docked AI Co-pilot beside Graph Studio
  const [copilotOpen, setCopilotOpen] = useState(true)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-1',
      role: 'assistant',
      timestamp: '刚刚',
      text: '你好，我是灵织。发我一段读书心得、文章链接或上传文档，我帮你整理并连入知识星图；也可以随时向我提问，挖掘你过往笔记之间的深层关联。',
    },
  ])

  // Command Palette & Quick Capture Modal
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  const [cmdQuery, setCmdQuery] = useState('')
  const [showQuickCapture, setShowQuickCapture] = useState(false)
  const [quickCaptureText, setQuickCaptureText] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [creatingLink, setCreatingLink] = useState(false)
  const [findingPath, setFindingPath] = useState(false)
  const [deletingNode, setDeletingNode] = useState(false)
  const [pendingDeleteNode, setPendingDeleteNode] = useState<KnowledgeNode | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const notify = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 2800)
  }

  const refreshGraphFromBackend = async (silent: boolean = true) => {
    if (!silent) setSyncing(true)
    try {
      const [snap, mcpCfg] = await Promise.all([
        mindweaveApi.getGraph(),
        mindweaveApi.getMcpConfig(),
      ])
      setNodes(snap.nodes)
      setEdges(snap.edges)
      setCommunities(snap.communities || [])
      setStorageBackend(snap.storageBackend)
      setMcpEndpoint(mcpCfg.endpoint)
      setMcpToken(mcpCfg.token)
      setMcpLogs(mcpCfg.logs)
      setBackendConnected(true)
      if (!silent) notify('已从后端同步最新知识图谱')
    } finally {
      if (!silent) setSyncing(false)
    }
  }

  // Hydrate full state from FastAPI backend on startup + subscribe to SSE real-time updates
  useEffect(() => {
    ;(async () => {
      try {
        const [snap, mCfg, mcpCfg] = await Promise.all([
          mindweaveApi.getGraph(),
          mindweaveApi.getModelSettings(),
          mindweaveApi.getMcpConfig(),
        ])
        setNodes(snap.nodes)
        setEdges(snap.edges)
        setCommunities(snap.communities || [])
        setStorageBackend(snap.storageBackend)
        setModelSettings(mCfg)
        setMcpEndpoint(mcpCfg.endpoint)
        setMcpToken(mcpCfg.token)
        setMcpLogs(mcpCfg.logs)
        setBackendConnected(true)
      } catch (err) {
        console.warn('Backend hydration failed, using local fallback:', err)
      }
    })()

    // Subscribe to real-time SSE events so external MCP writes appear immediately without refresh
    const es = new EventSource('/api/v1/events')
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data)
        if (data.type === 'graph_changed') {
          void refreshGraphFromBackend(true)
          if (data.source === 'mcp') {
            notify(`⚡ 实时同步：${data.summary || 'MCP 更新了知识图谱'}`)
          }
        }
      } catch {
        // Ignore heartbeat or malformed frames
      }
    }

    // Fallback sync when switching browser tab back from Cursor/Claude/etc.
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshGraphFromBackend(true)
      }
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      es.close()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
  }, [darkMode])

  // Keyboard shortcut Cmd/Ctrl + K
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setShowCommandPalette((v) => !v)
      }
      if (e.key === 'Escape') {
        setShowCommandPalette(false)
        setShowQuickCapture(false)
        setLinkModeSourceId(null)
        setPendingLinkPair(null)
        setPendingDeleteNode(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Published nodes filtered by type and timeline growth slider
  const publishedNodes = useMemo(
    () => nodes.filter((n) => n.status === 'published'),
    [nodes]
  )

  const sortedDates = useMemo(
    () => Array.from(new Set(publishedNodes.map((n) => n.createdAt))).sort(),
    [publishedNodes]
  )

  const cutoffDate = useMemo(() => {
    if (timelineCutoffIdx >= 100 || sortedDates.length === 0) return '9999-12-31'
    const idx = Math.min(
      sortedDates.length - 1,
      Math.max(0, Math.floor((timelineCutoffIdx / 100) * sortedDates.length))
    )
    return sortedDates[idx]
  }, [timelineCutoffIdx, sortedDates])

  const visibleGraphNodes = useMemo(() => {
    return publishedNodes.filter((n) => {
      if (typeFilter !== 'all' && n.type !== typeFilter) return false
      if (showTimelineBar && n.createdAt > cutoffDate) return false
      return true
    })
  }, [publishedNodes, typeFilter, showTimelineBar, cutoffDate])

  const visibleGraphEdges = useMemo(() => {
    const visibleIds = new Set(visibleGraphNodes.map((n) => n.id))
    return edges.filter(
      (e) => visibleIds.has(e.sourceId) && visibleIds.has(e.targetId)
    )
  }, [edges, visibleGraphNodes])

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) || null,
    [nodes, selectedNodeId]
  )

  const inboxCount = useMemo(
    () => nodes.filter((n) => n.status === 'inbox').length,
    [nodes]
  )

  // === Real Backend-Backed Mutations ===
  const handleCommitIngestion = async (
    preview: IngestionPreview,
    selectedEdgeIndices: number[]
  ): Promise<string> => {
    const selectedEdges = selectedEdgeIndices
      .map((idx) => preview.proposedEdges[idx])
      .filter(Boolean)
    const committed = await mindweaveApi.commitIngestion({
      proposedNode: preview.proposedNode,
      selectedEdges,
      rawChunks: preview.rawChunks || [],
    })
    setNodes((prev) => [committed.node, ...prev])
    setEdges((prev) => [...prev, ...committed.edges])
    setSelectedNodeId(committed.node.id)
    setHighlightedNodeIds([
      committed.node.id,
      ...committed.edges.map((e) => e.targetId),
    ])
    setHighlightedEdgeIds(committed.edges.map((e) => e.id))
    setPathNodeIds([])
    notify(
      `已持久化入库「${committed.node.title}」并新建 ${committed.edges.length} 条图谱连线`
    )
    return committed.node.id
  }

  const handleHighlightSubgraph = (
    nodeIds: string[],
    edgeIds: string[],
    pathIds?: string[]
  ) => {
    setHighlightedNodeIds(nodeIds)
    setHighlightedEdgeIds(edgeIds)
    setPathNodeIds(pathIds || [])
    setFocusEgoHops(0)
    if (activeView !== 'graph') setActiveView('graph')
    notify(`已在知识星图中高亮 ${nodeIds.length} 个关联节点`)
  }

  const clearHighlights = () => {
    setHighlightedNodeIds([])
    setHighlightedEdgeIds([])
    setPathNodeIds([])
    setFocusEgoHops(0)
    setActiveCommunitySummary(null)
  }

  const handleRebuildCommunities = async () => {
    if (rebuildingCommunities) return
    setRebuildingCommunities(true)
    try {
      const res = await mindweaveApi.rebuildCommunities()
      setCommunities(res.communities)
      setLayoutMode('cluster')
      notify(`已完成智能聚类与 AI 综述，发现 ${res.communities.length} 个知识社区`)
    } catch (err) {
      notify(`聚类失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setRebuildingCommunities(false)
    }
  }

  const handleRunPathFinder = async () => {
    setFindingPath(true)
    try {
      const res = await mindweaveApi.findPath(pathStartId, pathEndId)
      if (!res.found) {
        notify('两个节点之间暂无连通路径，可尝试手动连线或通过灵感碰撞桥接')
        return
      }
      setHighlightedNodeIds(res.nodeIds)
      setHighlightedEdgeIds(res.edgeIds)
      setPathNodeIds(res.nodeIds)
      setFocusEgoHops(0)
      notify(`已发现关联路径：共经过 ${res.hops} 跳`)
    } catch (err) {
      notify(`路径计算失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setFindingPath(false)
    }
  }

  const handleAddEdge = async (
    sourceId: string,
    targetId: string,
    relationType: RelationType,
    evidence: string
  ) => {
    if (sourceId === targetId) return
    try {
      const created = await mindweaveApi.createEdge({
        sourceId,
        targetId,
        relationType,
        evidence: evidence.trim() || '用户在图谱工作台手动建立语义关联。',
        createdBy: 'user',
        confirmed: true,
      })
      setEdges((prev) =>
        prev.some((e) => e.id === created.id) ? prev : [...prev, created]
      )
      notify('已持久化建立新的知识图谱语义连线')
    } catch (err) {
      notify(`创建连线失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleApproveInboxNode = async (id: string) => {
    try {
      const res = await mindweaveApi.approveInboxNode(id)
      setNodes((prev) => prev.map((n) => (n.id === id ? res.node : n)))
      setEdges((prev) => [...prev, ...res.edges])
      notify(`已审核发布到主星图，并自动建立 ${res.edges.length} 条语义关联`)
    } catch (err) {
      notify(`审核发布失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleLinkOrphanNode = async (orphanId: string) => {
    try {
      const res = await mindweaveApi.linkOrphan(orphanId)
      setEdges((prev) => [...prev, ...res.edges])
      notify(`AI 园丁已为该孤岛节点自动补建 ${res.edges.length} 条语义关联`)
    } catch (err) {
      notify(`自动补链失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleMergeDuplicateNodes = async (keepId: string, dropId: string) => {
    try {
      const res = await mindweaveApi.mergeNodes(keepId, dropId)
      setNodes((prev) =>
        prev.filter((n) => n.id !== dropId).map((n) => (n.id === keepId ? res.node : n))
      )
      setEdges(res.edges)
      notify(`已持久化合并去重至「${res.node.title}」，图谱健康度提升！`)
    } catch (err) {
      notify(`合并失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleSaveCollisionDraft = async (
    a: KnowledgeNode,
    b: KnowledgeNode,
    draft: {
      title: string
      summary: string
      content: string
      tags: string[]
      domain: string
      evidenceA: string
      evidenceB: string
    }
  ) => {
    try {
      const committed = await mindweaveApi.commitIngestion({
        proposedNode: {
          type: 'spark',
          title: draft.title.trim() || `跨界灵感：${a.title.slice(0, 10)} × ${b.title.slice(0, 10)}`,
          summary: draft.summary.trim() || draft.content.slice(0, 80),
          content: draft.content,
          tags: draft.tags.length > 0 ? draft.tags : ['跨界碰撞', '灵感'],
          domain: draft.domain || a.domain,
          source: '跨界灵感碰撞器',
        },
        selectedEdges: [
          {
            targetNodeId: a.id,
            targetTitle: a.title,
            relationType: 'INSPIRES',
            evidence: draft.evidenceA,
            confidence: 0.9,
          },
          {
            targetNodeId: b.id,
            targetTitle: b.title,
            relationType: 'INSPIRES',
            evidence: draft.evidenceB,
            confidence: 0.9,
          },
        ],
      })
      setNodes((prev) => [committed.node, ...prev])
      setEdges((prev) => [...prev, ...committed.edges])
      setSelectedNodeId(committed.node.id)
      setActiveView('graph')
      setHighlightedNodeIds([committed.node.id, a.id, b.id])
      notify('已确认入库跨界灵感卡片并连入知识星图')
    } catch (err) {
      notify(`入库失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleConfirmDeleteNode = async () => {
    if (!pendingDeleteNode || deletingNode) return
    const target = pendingDeleteNode
    setDeletingNode(true)
    try {
      await mindweaveApi.deleteNode(target.id)
      setNodes((prev) => prev.filter((n) => n.id !== target.id))
      setEdges((prev) =>
        prev.filter((e) => e.sourceId !== target.id && e.targetId !== target.id)
      )
      if (selectedNodeId === target.id) setSelectedNodeId(null)
      setHighlightedNodeIds((prev) => prev.filter((id) => id !== target.id))
      setPathNodeIds((prev) => prev.filter((id) => id !== target.id))
      setPendingDeleteNode(null)
      notify(`已删除「${target.title}」及其关联边`)
    } catch (err) {
      notify(`删除失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setDeletingNode(false)
    }
  }

  const handleQuickCaptureSubmit = async () => {
    const txt = quickCaptureText.trim()
    if (!txt || capturing) return
    setCapturing(true)
    try {
      const created = await mindweaveApi.createNode({
        type: txt.includes('http') ? 'article' : 'spark',
        title: `快捕：${txt.slice(0, 22)}${txt.length > 22 ? '…' : ''}`,
        summary: txt.slice(0, 80),
        content: txt,
        tags: ['快捕', '待整理'],
        domain: '认知与决策',
        source: 'Web 快捷入口',
        status: 'inbox',
      })
      setNodes((prev) => [created, ...prev])
      setQuickCaptureText('')
      setShowQuickCapture(false)
      notify('已存入「收件箱 Inbox」，可在知识库整理中一键审核建连')
    } catch (err) {
      notify(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCapturing(false)
    }
  }

  const navItems: {
    id: AppView
    label: string
    icon: React.ReactNode
    badge?: number
  }[] = [
    { id: 'graph', label: '知识星图', icon: <Network className="w-4 h-4" /> },
    {
      id: 'library',
      label: '知识库',
      icon: <BookMarked className="w-4 h-4" />,
      badge: inboxCount,
    },
    {
      id: 'chat',
      label: '对话助手',
      icon: <MessageSquareText className="w-4 h-4" />,
    },
    {
      id: 'insights',
      label: '洞察体检',
      icon: <HeartPulse className="w-4 h-4" />,
    },
    { id: 'mcp', label: '多平台 MCP', icon: <Plug className="w-4 h-4" /> },
    { id: 'models', label: '模型配置', icon: <SlidersHorizontal className="w-4 h-4" /> },
  ]

  const cmdMatches = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase()
    if (!q) return nodes.slice(0, 7)
    return nodes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.summary.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q))
      )
      .slice(0, 8)
  }, [cmdQuery, nodes])

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* === Top App Header === */}
      <header className="h-13 shrink-0 px-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 z-30">
        {/* Brand */}
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center shadow-xs">
            <Compass className="w-4.5 h-4.5" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-tight flex items-center gap-1.5">
              MindWeave <span className="font-normal text-[var(--text-secondary)]">灵织</span>
            </div>
          </div>
        </div>

        {/* Center Command Search */}
        <button
          onClick={() => setShowCommandPalette(true)}
          className="hidden sm:flex items-center gap-2.5 w-80 max-w-md px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs text-[var(--text-muted)] transition cursor-pointer"
        >
          <Search className="w-3.5 h-3.5" />
          <span className="flex-1 text-left">快速搜索知识卡片、概念或命令…</span>
          <kbd className="font-mono-code text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            ⌘K
          </kbd>
        </button>

        {/* Right Controls */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => void refreshGraphFromBackend(false)}
            className="p-1.5 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] transition cursor-pointer"
            title="立即同步后端最新图谱（已开启 SSE 自动实时推送）"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-[var(--brand)]' : ''}`} />
          </button>

          <button
            onClick={() => setShowQuickCapture(true)}
            className="px-3 py-1.5 rounded-xl bg-[var(--brand)] hover:bg-[var(--brand-hover)] text-white text-xs font-medium inline-flex items-center gap-1.5 shadow-xs transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">快速记录</span>
          </button>

          {activeView === 'graph' && (
            <button
              onClick={() => setCopilotOpen((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer ${
                copilotOpen
                  ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                  : 'border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]'
              }`}
              title="切换右侧 AI 对话协作面板"
            >
              {copilotOpen ? (
                <PanelRightClose className="w-3.5 h-3.5" />
              ) : (
                <PanelRightOpen className="w-3.5 h-3.5" />
              )}
              <span className="hidden md:inline">AI 对话窗</span>
            </button>
          )}

          <button
            onClick={() => setDarkMode((d) => !d)}
            className="px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium inline-flex items-center gap-1.5 text-[var(--text-secondary)] transition cursor-pointer"
            title="一键切换浅色纸墨 / 深色星图"
          >
            {darkMode ? (
              <>
                <Sun className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden lg:inline">浅色纸墨</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-indigo-500" />
                <span className="hidden lg:inline">深色星图</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* === Body Shell === */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Navigation Rail */}
        <nav className="w-[74px] sm:w-[152px] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 flex flex-col justify-between">
          <div className="space-y-1">
            {navItems.map((item) => {
              const active = activeView === item.id
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveView(item.id)}
                  className={`w-full flex items-center justify-center sm:justify-start gap-2.5 px-2.5 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer relative ${
                    active
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {item.icon}
                  <span className="hidden sm:inline">{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="sm:ml-auto px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-mono-code">
                      {item.badge}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          {/* Mini Bottom Stats */}
          <div className="hidden sm:block rounded-xl p-2.5 bg-[var(--bg-subtle)]/75 border border-[var(--border-subtle)] space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between text-[var(--text-secondary)]">
              <span>知识节点</span>
              <span className="font-mono-code font-semibold text-[var(--text-primary)]">
                {publishedNodes.length}
              </span>
            </div>
            <div className="flex items-center justify-between text-[var(--text-secondary)]">
              <span>语义连线</span>
              <span className="font-mono-code font-semibold text-[var(--text-primary)]">
                {edges.length}
              </span>
            </div>
            <div className="pt-1 border-t border-[var(--border-subtle)] flex items-center gap-1.5 text-[10px] text-emerald-600 dark:text-emerald-400">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Remote MCP 就绪
            </div>
          </div>
        </nav>

        {/* Main Active Workspace */}
        <main className="flex-1 flex min-w-0 overflow-hidden relative">
          {/* === VIEW 1: KNOWLEDGE GRAPH STUDIO === */}
          {activeView === 'graph' && (
            <>
              <div className="flex-1 relative min-w-0 h-full">
                {/* Floating Top Toolbar & Dynamic Status Banner Stack */}
                <div className="absolute top-3.5 left-4 right-4 z-20 flex flex-col gap-2 pointer-events-none">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {/* Left: Node Type Filter Pills */}
                    <div className="pointer-events-auto flex items-center gap-1 p-1 rounded-xl glass-panel overflow-x-auto max-w-full">
                      <button
                        onClick={() => setTypeFilter('all')}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                          typeFilter === 'all'
                            ? 'bg-[var(--brand)] text-white'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        全部 ({publishedNodes.length})
                      </button>
                      {(Object.keys(NODE_TYPE_META) as NodeType[]).map((t) => (
                        <button
                          key={t}
                          onClick={() => setTypeFilter(t)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition ${
                            typeFilter === t
                              ? 'bg-[var(--bg-hover)] text-[var(--text-primary)] font-semibold'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{
                              backgroundColor: darkMode
                                ? NODE_TYPE_META[t].darkColor
                                : NODE_TYPE_META[t].color,
                            }}
                          />
                          {NODE_TYPE_META[t].label}
                        </button>
                      ))}
                    </div>

                    {/* Right: Layout Mode + Path Finder + Timeline */}
                    <div className="pointer-events-auto flex items-center gap-1.5">
                      <div className="flex items-center gap-0.5 p-1 rounded-xl glass-panel text-[11px]">
                        {(
                          [
                            { id: 'force', label: '星图' },
                            { id: 'cluster', label: '智能社区' },
                            { id: 'timeline', label: '时间轴' },
                          ] as { id: GraphLayoutMode; label: string }[]
                        ).map((l) => (
                          <button
                            key={l.id}
                            onClick={() => setLayoutMode(l.id)}
                            className={`px-2 py-1 rounded-lg font-medium cursor-pointer transition ${
                              layoutMode === l.id
                                ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {l.label}
                          </button>
                        ))}
                      </div>

                      {layoutMode === 'cluster' && (
                        <button
                          onClick={() => void handleRebuildCommunities()}
                          disabled={rebuildingCommunities}
                          className="px-2.5 py-1.5 rounded-xl glass-panel text-[11px] font-medium text-[var(--brand)] border-[var(--brand)]/40 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60 transition"
                          title="基于最新图谱连线执行 Louvain 社区发现并生成 AI 宏观综述（同时用于检索增强召回）"
                        >
                          {rebuildingCommunities ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5" />
                          )}
                          {rebuildingCommunities ? '聚类综述中…' : 'AI 重新聚类'}
                        </button>
                      )}

                      <button
                        onClick={() => setShowEdgeLabels((v) => !v)}
                        className={`px-2.5 py-1.5 rounded-xl glass-panel text-[11px] font-medium cursor-pointer transition ${
                          showEdgeLabels ? 'text-[var(--brand)] border-[var(--brand)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        关系标签
                      </button>

                      <button
                        onClick={() => setShowPathFinder((v) => !v)}
                        className={`px-2.5 py-1.5 rounded-xl glass-panel text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                          showPathFinder ? 'text-[var(--brand)] border-[var(--brand)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <Route className="w-3.5 h-3.5" />
                        路径发现
                      </button>

                      <button
                        onClick={() => setShowTimelineBar((v) => !v)}
                        className={`px-2.5 py-1.5 rounded-xl glass-panel text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                          showTimelineBar ? 'text-[var(--brand)] border-[var(--brand)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <Clock className="w-3.5 h-3.5" />
                        生长回放
                      </button>
                    </div>
                  </div>

                  {/* Smart Community Bar (shown in 智能社区 mode) */}
                  {layoutMode === 'cluster' && communities.length > 0 && (
                    <div className="pointer-events-auto flex flex-col gap-1.5 max-w-2xl">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {communities.map((c) => {
                          const isSelectedComm = activeCommunitySummary?.id === c.id
                          return (
                            <button
                              key={c.id}
                              onClick={() => {
                                if (isSelectedComm) {
                                  clearHighlights()
                                } else {
                                  const nSet = new Set(c.nodeIds)
                                  const eIds = edges
                                    .filter(
                                      (e) =>
                                        nSet.has(e.sourceId) && nSet.has(e.targetId)
                                    )
                                    .map((e) => e.id)
                                  setHighlightedNodeIds(c.nodeIds)
                                  setHighlightedEdgeIds(eIds)
                                  setPathNodeIds([])
                                  setFocusEgoHops(0)
                                  setActiveCommunitySummary(c)
                                }
                              }}
                              className={`px-2.5 py-1 rounded-full glass-panel text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition ${
                                isSelectedComm
                                  ? 'ring-1 ring-[var(--brand)] text-[var(--brand)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: c.color }}
                              />
                              <span>{c.name}</span>
                              <span className="text-[10px] font-mono-code opacity-70">
                                {c.nodeCount}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                      {activeCommunitySummary && (
                        <div className="rounded-xl glass-panel px-3.5 py-2.5 text-xs space-y-1 max-w-xl">
                          <div className="flex items-center justify-between gap-2">
                            <div className="font-semibold flex items-center gap-1.5">
                              <span
                                className="w-2.5 h-2.5 rounded-full"
                                style={{ backgroundColor: activeCommunitySummary.color }}
                              />
                              {activeCommunitySummary.name}
                              <span className="text-[10px] font-normal text-[var(--text-muted)]">
                                {activeCommunitySummary.nodeCount} 节点 ·{' '}
                                {activeCommunitySummary.internalEdges} 内部关联
                              </span>
                            </div>
                            <button
                              onClick={clearHighlights}
                              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                            {activeCommunitySummary.summary}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Active Highlight / Link Mode Banner (stacks cleanly below toolbar, never overlaps) */}
                  {(linkModeSourceId ||
                    highlightedNodeIds.length > 0 ||
                    focusEgoHops > 0) && (
                    <div className="pointer-events-auto self-start flex items-center gap-2 px-3 py-1.5 rounded-xl glass-panel text-xs">
                      {linkModeSourceId ? (
                        <>
                          <Link2 className="w-3.5 h-3.5 text-rose-500 animate-pulse" />
                          <span>
                            连线模式：请点击画布上另一个目标节点，与「
                            <strong>
                              {nodes.find((n) => n.id === linkModeSourceId)?.title}
                            </strong>
                            」建立语义关系
                          </span>
                          <button
                            onClick={() => setLinkModeSourceId(null)}
                            className="ml-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <GitBranch className="w-3.5 h-3.5 text-[var(--brand)]" />
                          <span>
                            {pathNodeIds.length > 0
                              ? `路径高亮：共 ${pathNodeIds.length - 1} 跳关联`
                              : highlightedNodeIds.length > 0
                                ? `激活子图：已聚焦 ${highlightedNodeIds.length} 个相关节点`
                                : `局部聚焦：${focusEgoHops}-hop 邻域`}
                          </span>
                          <button
                            onClick={clearHighlights}
                            className="ml-1 px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
                          >
                            恢复全景
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {/* Path Finder Popover (stacks cleanly right-aligned) */}
                  {showPathFinder && (
                    <div className="pointer-events-auto self-end w-80 rounded-2xl glass-panel p-3.5 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between font-semibold">
                        <span className="flex items-center gap-1.5">
                          <Route className="w-3.5 h-3.5 text-[var(--brand)]" />
                          概念关联路径发现（Path Finder）
                        </span>
                        <button
                          onClick={() => setShowPathFinder(false)}
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="space-y-2">
                        <select
                          value={pathStartId}
                          onChange={(e) => setPathStartId(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-xs outline-none"
                        >
                          {publishedNodes.map((n) => (
                            <option key={n.id} value={n.id}>
                              起点：{n.title}
                            </option>
                          ))}
                        </select>
                        <select
                          value={pathEndId}
                          onChange={(e) => setPathEndId(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-xs outline-none"
                        >
                          {publishedNodes.map((n) => (
                            <option key={n.id} value={n.id}>
                              终点：{n.title}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => void handleRunPathFinder()}
                          disabled={findingPath}
                          className="w-full py-1.5 rounded-xl bg-[var(--brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60 text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          {findingPath && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          {findingPath ? '计算路径中…' : '计算并高亮最短关联路径'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Timeline Growth Slider Bar */}
                {showTimelineBar && (
                  <div className="absolute bottom-4 left-36 right-4 z-20 max-w-md rounded-2xl glass-panel px-4 py-2.5 flex items-center gap-3 text-xs">
                    <span className="font-medium shrink-0 text-[var(--text-secondary)]">
                      知识生长回放
                    </span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      value={timelineCutoffIdx}
                      onChange={(e) => setTimelineCutoffIdx(Number(e.target.value))}
                      className="flex-1 accent-[var(--brand)] cursor-pointer"
                    />
                    <span className="font-mono-code text-[11px] text-[var(--brand)] shrink-0">
                      {timelineCutoffIdx >= 100 ? '至今' : `≤ ${cutoffDate}`}
                    </span>
                  </div>
                )}

                {/* The Interactive Canvas */}
                <GraphCanvas
                  nodes={visibleGraphNodes}
                  edges={visibleGraphEdges}
                  communities={communities}
                  darkMode={darkMode}
                  selectedNodeId={selectedNodeId}
                  highlightedNodeIds={highlightedNodeIds}
                  highlightedEdgeIds={highlightedEdgeIds}
                  pathNodeIds={pathNodeIds}
                  focusEgoHops={focusEgoHops}
                  layoutMode={layoutMode}
                  showEdgeLabels={showEdgeLabels}
                  linkModeSourceId={linkModeSourceId}
                  onSelectNode={(id) => {
                    setSelectedNodeId(id)
                    if (!id) setFocusEgoHops(0)
                  }}
                  onCreateLinkTarget={(targetId) => {
                    if (linkModeSourceId) {
                      setPendingLinkPair({ sourceId: linkModeSourceId, targetId })
                      setLinkModeSourceId(null)
                    }
                  }}
                />
              </div>

              {/* Right Slide-Over Inspector Drawer (when a node is selected & copilot closed or toggled) */}
              {selectedNode && !copilotOpen && (
                <NodeInspectorDrawer
                  node={selectedNode}
                  nodes={nodes}
                  edges={edges}
                  focusEgoHops={focusEgoHops}
                  onSetFocusEgoHops={setFocusEgoHops}
                  onClose={() => {
                    setSelectedNodeId(null)
                    setFocusEgoHops(0)
                  }}
                  onSelectNode={(id) => setSelectedNodeId(id)}
                  onOpenInEditor={(id) => {
                    setSelectedNodeId(id)
                    setActiveView('library')
                  }}
                  onStartLinkMode={(sourceId) => {
                    setLinkModeSourceId(sourceId)
                    notify('请点击星图上的另一个目标节点以建立语义关联')
                  }}
                  onConfirmEdge={async (eid) => {
                    await mindweaveApi.updateEdge(eid, { confirmed: true })
                    setEdges((prev) =>
                      prev.map((e) =>
                        e.id === eid ? { ...e, confirmed: true } : e
                      )
                    )
                    notify('已持久化确认该 AI 建议语义边')
                  }}
                  onDeleteEdge={async (eid) => {
                    await mindweaveApi.deleteEdge(eid)
                    setEdges((prev) => prev.filter((e) => e.id !== eid))
                    notify('已删除该条图谱连线')
                  }}
                  onDeleteNode={(n) => setPendingDeleteNode(n)}
                  onAskAboutNode={(node) => {
                    setCopilotOpen(true)
                    setChatMessages((prev) => [
                      ...prev,
                      {
                        id: `m-auto-${Date.now()}`,
                        role: 'assistant',
                        timestamp: '刚刚',
                        text: `已锁定节点「${node.title}」。你可以问我：“哪些读书心得与《${node.title}》互相呼应或冲突？”，或直接补充新的思考入库。`,
                      },
                    ])
                  }}
                />
              )}

              {/* Compact Selected Node Pill when Copilot is open so user can inspect anytime */}
              {selectedNode && copilotOpen && (
                <div className="absolute bottom-4 right-[400px] z-20 max-w-xs rounded-2xl glass-panel p-3 space-y-1.5 hidden xl:block">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        backgroundColor: NODE_TYPE_META[selectedNode.type].bgSoft,
                        color: NODE_TYPE_META[selectedNode.type].color,
                      }}
                    >
                      {NODE_TYPE_META[selectedNode.type].label}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setCopilotOpen(false)}
                        className="text-[11px] text-[var(--brand)] hover:underline cursor-pointer"
                      >
                        展开详情
                      </button>
                      <button
                        onClick={() => setSelectedNodeId(null)}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="text-xs font-bold">{selectedNode.title}</div>
                  <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                    {selectedNode.summary}
                  </p>
                </div>
              )}

              {/* Docked AI Co-pilot Panel */}
              {copilotOpen && (
                <div className="w-[385px] max-w-[92vw] shrink-0 border-l border-[var(--border-subtle)] h-full z-20">
                  <AgentChatPanel
                    nodes={nodes}
                    edges={edges}
                    messages={chatMessages}
                    compact
                    onUpdateMessages={setChatMessages}
                    onCommitIngestion={handleCommitIngestion}
                    onHighlightSubgraph={handleHighlightSubgraph}
                    onSelectNode={(id) => {
                      setSelectedNodeId(id)
                      setCopilotOpen(false)
                    }}
                    onCloseCompact={() => setCopilotOpen(false)}
                  />
                </div>
              )}
            </>
          )}

          {/* === VIEW 2: LIBRARY & BI-DIRECTIONAL EDITOR === */}
          {activeView === 'library' && (
            <div className="flex-1 h-full">
              <LibraryEditorView
                nodes={nodes}
                edges={edges}
                selectedNodeId={selectedNodeId}
                onSelectNode={(id) => setSelectedNodeId(id)}
                onUpdateNode={(id, patch) => {
                  setNodes((prev) =>
                    prev.map((n) => (n.id === id ? { ...n, ...patch } : n))
                  )
                  void mindweaveApi.updateNode(id, patch)
                }}
                onApproveInboxNode={handleApproveInboxNode}
                onDeleteNode={(n) => setPendingDeleteNode(n)}
                onAddEdge={handleAddEdge}
                onCreateBlankNode={async (type) => {
                  const created = await mindweaveApi.createNode({
                    type,
                    title: '未命名读书心得',
                    summary: '在此输入简短摘要，便于 Graph-RAG 语义召回…',
                    content:
                      '## 我的思考\n\n输入 `[[` 可以快速关联已有节点并实时同步到知识星图。',
                    tags: ['新笔记'],
                    domain: '认知与决策',
                    status: 'published',
                  })
                  setNodes((prev) => [created, ...prev])
                  setSelectedNodeId(created.id)
                  notify('已持久化新建空白知识卡片')
                }}
                onJumpToGraph={(id) => {
                  setSelectedNodeId(id)
                  setActiveView('graph')
                  setCopilotOpen(false)
                }}
              />
            </div>
          )}

          {/* === VIEW 3: FULL DEDICATED AI AGENT CHAT === */}
          {activeView === 'chat' && (
            <div className="flex-1 h-full max-w-4xl mx-auto border-x border-[var(--border-subtle)]">
              <AgentChatPanel
                nodes={nodes}
                edges={edges}
                messages={chatMessages}
                onUpdateMessages={setChatMessages}
                onCommitIngestion={handleCommitIngestion}
                onHighlightSubgraph={handleHighlightSubgraph}
                onSelectNode={(id) => {
                  setSelectedNodeId(id)
                  setActiveView('library')
                }}
              />
            </div>
          )}

          {/* === VIEW 4: INSIGHTS, REVIEW & GRAPH GARDENER === */}
          {activeView === 'insights' && (
            <div className="flex-1 h-full">
              <InsightsGardenView
                nodes={nodes}
                edges={edges}
                communities={communities}
                onSelectNodeAndJump={(id) => {
                  setSelectedNodeId(id)
                  setActiveView('graph')
                  setCopilotOpen(false)
                }}
                onLinkOrphanNode={handleLinkOrphanNode}
                onMergeDuplicateNodes={handleMergeDuplicateNodes}
                onConfirmEdge={async (eid) => {
                  await mindweaveApi.updateEdge(eid, { confirmed: true })
                  setEdges((prev) =>
                    prev.map((e) => (e.id === eid ? { ...e, confirmed: true } : e))
                  )
                  notify('已持久化确认该 AI 建议关联')
                }}
                onSaveCollisionDraft={handleSaveCollisionDraft}
                onAppendReviewThought={async (nodeId, text) => {
                  const target = nodes.find((n) => n.id === nodeId)
                  const nextEv = [
                    ...(target?.evolution || []),
                    {
                      id: `ev-rev-${Date.now()}`,
                      date: new Date().toISOString().slice(0, 10),
                      text,
                      context: '每日回顾新感悟',
                    },
                  ]
                  const updated = await mindweaveApi.updateNode(nodeId, {
                    evolution: nextEv,
                  })
                  setNodes((prev) =>
                    prev.map((n) => (n.id === nodeId ? updated : n))
                  )
                  notify('已持久化追加至该卡片的「观点演进时间线」')
                }}
              />
            </div>
          )}

          {/* === VIEW 5: MULTI-PLATFORM MCP HUB === */}
          {activeView === 'mcp' && (
            <div className="flex-1 h-full">
              <MCPIntegrationsView
                nodes={nodes}
                edges={edges}
                endpoint={mcpEndpoint}
                token={mcpToken}
                storageBackend={storageBackend}
                logs={mcpLogs}
                onUpdateLogs={setMcpLogs}
                onUpdateToken={setMcpToken}
                onRefreshGraph={refreshGraphFromBackend}
                onNotify={notify}
              />
            </div>
          )}

          {/* === VIEW 6: MODEL & AI PIPELINE SETTINGS === */}
          {activeView === 'models' && (
            <div className="flex-1 h-full">
              <ModelSettingsView
                settings={modelSettings}
                onChangeSettings={setModelSettings}
                onNotify={notify}
              />
            </div>
          )}
        </main>
      </div>

      {/* === Modal: Create Canvas Link === */}
      {pendingLinkPair && (
        <div className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <Link2 className="w-4 h-4 text-[var(--brand)]" />
                建立语义知识关联
              </h3>
              <button
                onClick={() => setPendingLinkPair(null)}
                className="text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded-xl bg-[var(--bg-subtle)] text-xs flex items-center gap-2">
              <span className="font-semibold truncate">
                {nodes.find((n) => n.id === pendingLinkPair.sourceId)?.title}
              </span>
              <span className="text-[var(--brand)] shrink-0">→</span>
              <span className="font-semibold truncate">
                {nodes.find((n) => n.id === pendingLinkPair.targetId)?.title}
              </span>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-[var(--text-secondary)]">关系语义类型</label>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(RELATION_TYPE_META) as RelationType[]).map((rt) => (
                  <button
                    key={rt}
                    onClick={() => setNewEdgeType(rt)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer border transition ${
                      newEdgeType === rt
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {RELATION_TYPE_META[rt].label}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-[var(--text-secondary)]">
                关联依据 / 思考备注（供日后回溯）
              </label>
              <textarea
                value={newEdgeEvidence}
                onChange={(e) => setNewEdgeEvidence(e.target.value)}
                rows={3}
                placeholder="简述为什么这两个概念/心得彼此关联或冲突…"
                className="w-full p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-xs outline-none focus:border-[var(--brand)] resize-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPendingLinkPair(null)}
                className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={async () => {
                  setCreatingLink(true)
                  try {
                    await handleAddEdge(
                      pendingLinkPair.sourceId,
                      pendingLinkPair.targetId,
                      newEdgeType,
                      newEdgeEvidence
                    )
                    setPendingLinkPair(null)
                    setNewEdgeEvidence('')
                  } finally {
                    setCreatingLink(false)
                  }
                }}
                disabled={creatingLink}
                className="px-4 py-1.5 rounded-xl bg-[var(--brand)] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                {creatingLink && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {creatingLink ? '连线中…' : '确认连线'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* === Modal: Quick Capture === */}
      {showQuickCapture && (
        <div className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] p-5 shadow-xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-[var(--brand)]" />
                快速记录灵感 / 粘贴网页链接
              </h3>
              <button
                onClick={() => setShowQuickCapture(false)}
                className="text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              autoFocus
              value={quickCaptureText}
              onChange={(e) => setQuickCaptureText(e.target.value)}
              rows={4}
              placeholder="随手记下一段读书感悟、闪念灵感或文章 URL…（会先进入 Inbox 收件箱，不打断当前工作流）"
              className="w-full p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-sm outline-none focus:border-[var(--brand)] resize-none"
            />
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-[var(--text-muted)]">
                提示：也可直接通过右侧「AI 对话窗」实时拆解并预览图谱连线
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setShowQuickCapture(false)}
                  className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs cursor-pointer"
                >
                  取消
                </button>
                <button
                  onClick={() => void handleQuickCaptureSubmit()}
                  disabled={!quickCaptureText.trim() || capturing}
                  className="px-4 py-1.5 rounded-xl bg-[var(--brand)] disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {capturing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {capturing ? '存入中…' : '存入 Inbox'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* === Modal: Command Palette (Cmd+K) === */}
      {showCommandPalette && (
        <div
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-start justify-center pt-20 p-4"
          onClick={() => setShowCommandPalette(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center gap-2.5">
              <Search className="w-4 h-4 text-[var(--text-muted)]" />
              <input
                autoFocus
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                placeholder="搜索任意书籍、概念、灵感卡片…"
                className="flex-1 bg-transparent outline-none text-sm"
              />
              <kbd className="font-mono-code text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                ESC
              </kbd>
            </div>
            <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
              {cmdMatches.map((n) => (
                <button
                  key={n.id}
                  onClick={() => {
                    setSelectedNodeId(n.id)
                    setActiveView('graph')
                    setCopilotOpen(false)
                    setShowCommandPalette(false)
                    setCmdQuery('')
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-[var(--brand-soft)] flex items-center gap-2.5 text-xs transition cursor-pointer"
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: NODE_TYPE_META[n.type].color }}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold truncate">{n.title}</div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      {n.summary}
                    </div>
                  </div>
                  <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                    {NODE_TYPE_META[n.type].label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* === Modal: Confirm Delete Node === */}
      {pendingDeleteNode && (
        <div
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPendingDeleteNode(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                <div className="w-8 h-8 rounded-xl bg-rose-500/12 flex items-center justify-center shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-[var(--text-primary)]">
                  确认删除知识卡片？
                </h3>
              </div>
              <button
                onClick={() => setPendingDeleteNode(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded-xl bg-[var(--bg-subtle)] text-xs space-y-1">
              <div className="font-semibold text-[var(--text-primary)]">
                {pendingDeleteNode.title}
              </div>
              <div className="text-[var(--text-secondary)]">
                将同时清理与该节点相连的{' '}
                <strong>
                  {
                    edges.filter(
                      (e) =>
                        e.sourceId === pendingDeleteNode.id ||
                        e.targetId === pendingDeleteNode.id
                    ).length
                  }
                </strong>{' '}
                条知识图谱语义边，删除后不可撤销。
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPendingDeleteNode(null)}
                className="px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void handleConfirmDeleteNode()}
                disabled={deletingNode}
                className="px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                {deletingNode && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {deletingNode ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* === Toast Feedback === */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#1C1917] dark:bg-white text-white dark:text-[#111827] text-xs font-medium shadow-lg flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-amber-400 dark:text-indigo-600" />
          {toast}
        </div>
      )}
    </div>
  )
}

export default App
