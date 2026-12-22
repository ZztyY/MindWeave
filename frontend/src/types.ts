export type NodeType = 'book' | 'article' | 'note' | 'spark' | 'concept' | 'person'

export type RelationType =
  | 'DERIVED_FROM'
  | 'SUPPORTS'
  | 'CONTRADICTS'
  | 'EXTENDS'
  | 'INSPIRES'
  | 'RELATES_TO'
  | 'APPLIES_TO'

export type AppView = 'graph' | 'library' | 'chat' | 'insights' | 'mcp' | 'models'

export interface ModelSlotConfig {
  provider: string
  baseUrl: string
  apiKey: string
  model: string
  temperature?: number
  dimensions?: number
  enabled: boolean
  bypassProxy?: boolean
  lastTestStatus?: 'idle' | 'testing' | 'ok' | 'error'
  lastLatencyMs?: number
}

export interface ModelSettingsState {
  chatLlm: ModelSlotConfig
  extractLlm: ModelSlotConfig
  embedding: ModelSlotConfig
  multimodal: ModelSlotConfig
  allowMcpStructuredBypass: boolean
  autoConflictCheck: boolean
}

export interface IdeaEvolutionEntry {
  id: string
  date: string
  text: string
  context?: string
}

export interface KnowledgeNode {
  id: string
  type: NodeType
  title: string
  summary: string
  content: string
  quote?: string
  tags: string[]
  domain: string
  source?: string
  author?: string
  url?: string
  rating?: number
  status: 'published' | 'inbox'
  createdAt: string // YYYY-MM-DD
  updatedAt: string
  evolution?: IdeaEvolutionEntry[]
}

export interface KnowledgeEdge {
  id: string
  sourceId: string
  targetId: string
  relationType: RelationType
  weight: number
  evidence: string
  createdBy: 'ai' | 'user'
  confirmed: boolean
  createdAt: string
}

export interface ProposedEdge {
  targetNodeId: string
  targetTitle: string
  relationType: RelationType
  evidence: string
  confidence: number
}

export interface IngestionPreview {
  id: string
  status: 'pending' | 'saved' | 'discarded'
  proposedNode: Omit<KnowledgeNode, 'id' | 'createdAt' | 'updatedAt' | 'status'>
  proposedEdges: ProposedEdge[]
  conflictAlert?: {
    existingNodeId: string
    existingTitle: string
    reason: string
    kind: 'conflict' | 'duplicate'
  }
  savedNodeId?: string
  rawChunks?: string[]
  chunksCount?: number
  usedLlm?: boolean
}

export interface QACitation {
  index: number
  nodeId: string
  title: string
  type: NodeType
  snippet: string
}

export interface KnowledgeCommunity {
  id: string
  name: string
  summary: string
  keywords: string[]
  nodeIds: string[]
  nodeCount: number
  color: string
  internalEdges: number
  modularity: number
  updatedAt: string
}

export interface MatchedCommunity {
  id: string
  name: string
  summary: string
  keywords: string[]
  nodeIds: string[]
  color: string
  score: number
}

export interface QAResult {
  fromVault: string
  aiExtension?: string
  citations: QACitation[]
  activatedNodeIds: string[]
  activatedEdgeIds: string[]
  pathNodeIds?: string[]
  matchedCommunities?: MatchedCommunity[]
  analysisType: 'association' | 'path' | 'synthesis'
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  timestamp: string
  intent?: 'ingest' | 'qa'
  ingestionPreview?: IngestionPreview
  qaResult?: QAResult
}

export interface MCPLogEntry {
  id: string
  time: string
  client: string
  tool: string
  summary: string
  latencyMs: number
  status: string
}

export const NODE_TYPE_META: Record<
  NodeType,
  { label: string; color: string; darkColor: string; bgSoft: string }
> = {
  book: {
    label: '书籍',
    color: '#D97706',
    darkColor: '#F59E0B',
    bgSoft: 'rgba(217, 119, 6, 0.13)',
  },
  article: {
    label: '文章',
    color: '#0D9488',
    darkColor: '#2DD4BF',
    bgSoft: 'rgba(13, 148, 136, 0.13)',
  },
  note: {
    label: '心得',
    color: '#059669',
    darkColor: '#34D399',
    bgSoft: 'rgba(5, 150, 105, 0.13)',
  },
  spark: {
    label: '灵感',
    color: '#E11D48',
    darkColor: '#FB7185',
    bgSoft: 'rgba(225, 29, 72, 0.13)',
  },
  concept: {
    label: '概念',
    color: '#4F46E5',
    darkColor: '#818CF8',
    bgSoft: 'rgba(79, 70, 229, 0.13)',
  },
  person: {
    label: '人物',
    color: '#7C3AED',
    darkColor: '#A78BFA',
    bgSoft: 'rgba(124, 58, 237, 0.13)',
  },
}

export const RELATION_TYPE_META: Record<
  RelationType,
  { label: string; color: string }
> = {
  DERIVED_FROM: { label: '来源于', color: '#78716C' },
  SUPPORTS: { label: '支持印证', color: '#059669' },
  CONTRADICTS: { label: '认知冲突', color: '#E11D48' },
  EXTENDS: { label: '延伸深化', color: '#4F46E5' },
  INSPIRES: { label: '跨界启发', color: '#D97706' },
  RELATES_TO: { label: '相关类比', color: '#0D9488' },
  APPLIES_TO: { label: '实践应用', color: '#7C3AED' },
}
