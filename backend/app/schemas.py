from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


NodeType = Literal["book", "article", "note", "spark", "concept", "person"]
RelationType = Literal[
    "DERIVED_FROM",
    "SUPPORTS",
    "CONTRADICTS",
    "EXTENDS",
    "INSPIRES",
    "RELATES_TO",
    "APPLIES_TO",
]


class IdeaEvolutionEntry(BaseModel):
    id: str
    date: str
    text: str
    context: Optional[str] = None


class KnowledgeNodeSchema(BaseModel):
    id: str
    type: NodeType = "note"
    title: str
    summary: str = ""
    content: str = ""
    quote: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    domain: str = "认知与决策"
    source: Optional[str] = None
    author: Optional[str] = None
    url: Optional[str] = None
    rating: Optional[int] = None
    status: Literal["published", "inbox"] = "published"
    createdAt: str
    updatedAt: str
    evolution: List[IdeaEvolutionEntry] = Field(default_factory=list)


class NodeCreateRequest(BaseModel):
    type: NodeType = "note"
    title: str
    summary: str = ""
    content: str = ""
    quote: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    domain: str = "认知与决策"
    source: Optional[str] = None
    author: Optional[str] = None
    url: Optional[str] = None
    rating: Optional[int] = None
    status: Literal["published", "inbox"] = "published"
    evolution: List[IdeaEvolutionEntry] = Field(default_factory=list)


class NodeUpdateRequest(BaseModel):
    type: Optional[NodeType] = None
    title: Optional[str] = None
    summary: Optional[str] = None
    content: Optional[str] = None
    quote: Optional[str] = None
    tags: Optional[List[str]] = None
    domain: Optional[str] = None
    source: Optional[str] = None
    author: Optional[str] = None
    url: Optional[str] = None
    rating: Optional[int] = None
    status: Optional[Literal["published", "inbox"]] = None
    evolution: Optional[List[IdeaEvolutionEntry]] = None


class KnowledgeEdgeSchema(BaseModel):
    id: str
    sourceId: str
    targetId: str
    relationType: RelationType = "RELATES_TO"
    weight: float = 0.85
    evidence: str = ""
    createdBy: Literal["ai", "user"] = "ai"
    confirmed: bool = True
    createdAt: str


class EdgeCreateRequest(BaseModel):
    sourceId: str
    targetId: str
    relationType: RelationType = "RELATES_TO"
    weight: float = 0.85
    evidence: str = ""
    createdBy: Literal["ai", "user"] = "user"
    confirmed: bool = True


class EdgeUpdateRequest(BaseModel):
    relationType: Optional[RelationType] = None
    weight: Optional[float] = None
    evidence: Optional[str] = None
    confirmed: Optional[bool] = None


class CommunitySchema(BaseModel):
    id: str
    name: str
    summary: str = ""
    keywords: List[str] = Field(default_factory=list)
    nodeIds: List[str] = Field(default_factory=list)
    nodeCount: int = 0
    color: str = "#4F46E5"
    internalEdges: int = 0
    modularity: float = 0.0
    updatedAt: str = ""


class MatchedCommunitySchema(BaseModel):
    id: str
    name: str
    summary: str = ""
    keywords: List[str] = Field(default_factory=list)
    nodeIds: List[str] = Field(default_factory=list)
    color: str = "#4F46E5"
    score: float = 0.0


class GraphSnapshotResponse(BaseModel):
    nodes: List[KnowledgeNodeSchema]
    edges: List[KnowledgeEdgeSchema]
    communities: List[CommunitySchema] = Field(default_factory=list)
    storageBackend: str


class ProposedEdgeSchema(BaseModel):
    targetNodeId: str
    targetTitle: str
    relationType: RelationType
    evidence: str
    confidence: float = 0.85


class ConflictAlertSchema(BaseModel):
    existingNodeId: str
    existingTitle: str
    reason: str
    kind: Literal["conflict", "duplicate"]


class IngestionPreviewResponse(BaseModel):
    id: str
    status: Literal["pending", "saved", "discarded"] = "pending"
    proposedNode: Dict[str, Any]
    proposedEdges: List[ProposedEdgeSchema]
    conflictAlert: Optional[ConflictAlertSchema] = None
    chunksCount: int = 0
    usedLlm: bool = False


class IngestPreviewRequest(BaseModel):
    text: Optional[str] = None
    url: Optional[str] = None
    sourceHint: Optional[str] = None


class IngestCommitRequest(BaseModel):
    proposedNode: NodeCreateRequest
    selectedEdges: List[ProposedEdgeSchema] = Field(default_factory=list)
    rawChunks: List[str] = Field(default_factory=list)


class QACitationSchema(BaseModel):
    index: int
    nodeId: str
    title: str
    type: NodeType
    snippet: str


class QARequest(BaseModel):
    query: str
    depth: int = 2
    mode: Literal["auto", "qa", "path"] = "auto"


class QAResponse(BaseModel):
    fromVault: str
    aiExtension: Optional[str] = None
    citations: List[QACitationSchema]
    activatedNodeIds: List[str]
    activatedEdgeIds: List[str]
    pathNodeIds: Optional[List[str]] = None
    matchedCommunities: List[MatchedCommunitySchema] = Field(default_factory=list)
    analysisType: Literal["association", "path", "synthesis"] = "synthesis"
    usedLlm: bool = False


class PathRequest(BaseModel):
    startId: str
    endId: str


class PathResponse(BaseModel):
    found: bool
    nodeIds: List[str] = Field(default_factory=list)
    edgeIds: List[str] = Field(default_factory=list)
    hops: int = 0


class MergeNodesRequest(BaseModel):
    keepId: str
    dropId: str


class SynthesizeRequest(BaseModel):
    domain: str = ""
    communityId: Optional[str] = None


class ModelSlotConfigSchema(BaseModel):
    provider: str = "DeepSeek"
    baseUrl: str = "https://api.deepseek.com/v1"
    apiKey: str = ""
    model: str = "deepseek-chat"
    temperature: Optional[float] = 0.3
    dimensions: Optional[int] = None
    enabled: bool = True
    bypassProxy: bool = False
    lastTestStatus: Optional[Literal["idle", "testing", "ok", "error"]] = "idle"
    lastLatencyMs: Optional[int] = None


class ModelSettingsSchema(BaseModel):
    chatLlm: ModelSlotConfigSchema
    extractLlm: ModelSlotConfigSchema
    embedding: ModelSlotConfigSchema
    multimodal: ModelSlotConfigSchema
    allowMcpStructuredBypass: bool = True
    autoConflictCheck: bool = True


class ModelTestRequest(BaseModel):
    slot: Literal["chatLlm", "extractLlm", "embedding", "multimodal"]
    config: ModelSlotConfigSchema


class ModelTestResponse(BaseModel):
    ok: bool
    latencyMs: int
    message: str


class MCPLogSchema(BaseModel):
    id: str
    time: str
    client: str
    tool: str
    summary: str
    latencyMs: int
    status: str = "ok"


class MCPConfigResponse(BaseModel):
    endpoint: str
    token: str
    storageBackend: str
    logs: List[MCPLogSchema]


class MCPPlaygroundRequest(BaseModel):
    tool: str
    arguments: Dict[str, Any] = Field(default_factory=dict)
