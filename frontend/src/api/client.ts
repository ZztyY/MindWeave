import {
  IngestionPreview,
  KnowledgeCommunity,
  KnowledgeEdge,
  KnowledgeNode,
  MCPLogEntry,
  ModelSettingsState,
  ModelSlotConfig,
  NodeType,
  QAResult,
  RelationType,
} from '../types'

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  })
  if (!resp.ok) {
    const detail = await resp.text()
    throw new Error(`API ${resp.status}: ${detail.slice(0, 200)}`)
  }
  return resp.json() as Promise<T>
}

export interface GraphSnapshot {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  communities: KnowledgeCommunity[]
  storageBackend: string
}

export interface MCPConfigPayload {
  endpoint: string
  token: string
  storageBackend: string
  logs: MCPLogEntry[]
}

export const mindweaveApi = {
  getGraph: () => apiJson<GraphSnapshot>('/api/v1/graph'),

  createNode: (payload: Partial<KnowledgeNode> & { title: string; type: NodeType }) =>
    apiJson<KnowledgeNode>('/api/v1/nodes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateNode: (id: string, patch: Partial<KnowledgeNode>) =>
    apiJson<KnowledgeNode>(`/api/v1/nodes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteNode: (id: string) =>
    apiJson<{ deleted: string }>(`/api/v1/nodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  approveInboxNode: (id: string) =>
    apiJson<{ node: KnowledgeNode; edges: KnowledgeEdge[] }>(
      `/api/v1/nodes/${encodeURIComponent(id)}/approve`,
      { method: 'POST' }
    ),

  createEdge: (payload: {
    sourceId: string
    targetId: string
    relationType: RelationType
    evidence: string
    weight?: number
    createdBy?: 'ai' | 'user'
    confirmed?: boolean
  }) =>
    apiJson<KnowledgeEdge>('/api/v1/edges', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateEdge: (id: string, patch: Partial<KnowledgeEdge>) =>
    apiJson<KnowledgeEdge>(`/api/v1/edges/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteEdge: (id: string) =>
    apiJson<{ deleted: string }>(`/api/v1/edges/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  findPath: (startId: string, endId: string) =>
    apiJson<{ found: boolean; nodeIds: string[]; edgeIds: string[]; hops: number }>(
      '/api/v1/graph/path',
      { method: 'POST', body: JSON.stringify({ startId, endId }) }
    ),

  mergeNodes: (keepId: string, dropId: string) =>
    apiJson<{ node: KnowledgeNode; edges: KnowledgeEdge[] }>(
      '/api/v1/graph/merge',
      { method: 'POST', body: JSON.stringify({ keepId, dropId }) }
    ),

  linkOrphan: (nodeId: string) =>
    apiJson<{ edges: KnowledgeEdge[] }>(
      `/api/v1/graph/link-orphan/${encodeURIComponent(nodeId)}`,
      { method: 'POST' }
    ),

  synthesizeDomain: (domain: string, communityId?: string) =>
    apiJson<{ domain: string; communityId?: string; markdown: string }>(
      '/api/v1/graph/synthesize',
      {
        method: 'POST',
        body: JSON.stringify({ domain, communityId }),
      }
    ),

  rebuildCommunities: () =>
    apiJson<{ communities: KnowledgeCommunity[] }>('/api/v1/communities/rebuild', {
      method: 'POST',
    }),

  generateCollisionDraft: (startId: string, endId: string) =>
    apiJson<{
      title: string
      summary: string
      content: string
      tags: string[]
      domain: string
      evidenceA: string
      evidenceB: string
    }>('/api/v1/graph/collide', {
      method: 'POST',
      body: JSON.stringify({ startId, endId }),
    }),

  previewIngestTextOrUrl: (payload: {
    text?: string
    url?: string
    sourceHint?: string
  }) =>
    apiJson<IngestionPreview & { rawChunks?: string[]; chunksCount?: number; usedLlm?: boolean }>(
      '/api/v1/ingest/preview',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  previewIngestFile: async (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    const resp = await fetch('/api/v1/ingest/file', {
      method: 'POST',
      body: fd,
    })
    if (!resp.ok) {
      throw new Error(`Upload failed (${resp.status}): ${await resp.text()}`)
    }
    return resp.json() as Promise<
      IngestionPreview & { rawChunks?: string[]; chunksCount?: number; usedLlm?: boolean }
    >
  },

  commitIngestion: (payload: {
    proposedNode: IngestionPreview['proposedNode']
    selectedEdges: IngestionPreview['proposedEdges']
    rawChunks?: string[]
  }) =>
    apiJson<{ node: KnowledgeNode; edges: KnowledgeEdge[] }>('/api/v1/ingest/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  askKnowledge: (query: string, depth: number = 2) =>
    apiJson<QAResult & { usedLlm?: boolean }>('/api/v1/qa/ask', {
      method: 'POST',
      body: JSON.stringify({ query, depth }),
    }),

  getModelSettings: () => apiJson<ModelSettingsState>('/api/v1/settings/models'),

  saveModelSettings: (settings: ModelSettingsState) =>
    apiJson<ModelSettingsState>('/api/v1/settings/models', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  testModelSlot: (
    slot: 'chatLlm' | 'extractLlm' | 'embedding' | 'multimodal',
    config: ModelSlotConfig
  ) =>
    apiJson<{ ok: boolean; latencyMs: number; message: string }>(
      '/api/v1/settings/models/test',
      { method: 'POST', body: JSON.stringify({ slot, config }) }
    ),

  getMcpConfig: () => apiJson<MCPConfigPayload>('/api/v1/mcp/config'),

  rotateMcpToken: () =>
    apiJson<{ endpoint: string; token: string }>('/api/v1/mcp/rotate-token', {
      method: 'POST',
    }),

  runMcpPlayground: (tool: string, args: Record<string, unknown>) =>
    apiJson<{ result: unknown; logs: MCPLogEntry[] }>('/api/v1/mcp/playground', {
      method: 'POST',
      body: JSON.stringify({ tool, arguments: args }),
    }),
}
