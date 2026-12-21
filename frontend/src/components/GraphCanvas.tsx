import React, { useEffect, useRef, useState } from 'react'
import {
  KnowledgeCommunity,
  KnowledgeEdge,
  KnowledgeNode,
  NODE_TYPE_META,
  RELATION_TYPE_META,
} from '../types'
import { computeDegreeMap, getNeighborhood } from '../utils/graphEngine'

export type GraphLayoutMode = 'force' | 'cluster' | 'timeline'

interface SimNode {
  id: string
  x: number
  y: number
  vx: number
  vy: number
  radius: number
}

interface GraphCanvasProps {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  communities: KnowledgeCommunity[]
  darkMode: boolean
  selectedNodeId: string | null
  highlightedNodeIds: string[]
  highlightedEdgeIds: string[]
  pathNodeIds: string[]
  focusEgoHops: 0 | 1 | 2
  layoutMode: GraphLayoutMode
  showEdgeLabels: boolean
  linkModeSourceId: string | null
  onSelectNode: (nodeId: string | null) => void
  onCreateLinkTarget: (targetNodeId: string) => void
  onHoverEdge?: (edge: KnowledgeEdge | null, screenPos?: { x: number; y: number }) => void
}

function computeRadialCenters(
  keys: string[],
  radiusX: number = 270,
  radiusY: number = 175
): Record<string, { dx: number; dy: number }> {
  const map: Record<string, { dx: number; dy: number }> = {}
  const count = keys.length
  if (count === 0) return map
  if (count === 1) {
    map[keys[0]] = { dx: 0, dy: 0 }
    return map
  }
  keys.forEach((k, i) => {
    const angle = -Math.PI * 0.75 + (i / count) * Math.PI * 2
    map[k] = {
      dx: Math.cos(angle) * radiusX,
      dy: Math.sin(angle) * radiusY,
    }
  })
  return map
}

export const GraphCanvas: React.FC<GraphCanvasProps> = ({
  nodes,
  edges,
  communities,
  darkMode,
  selectedNodeId,
  highlightedNodeIds,
  highlightedEdgeIds,
  pathNodeIds,
  focusEgoHops,
  layoutMode,
  showEdgeLabels,
  linkModeSourceId,
  onSelectNode,
  onCreateLinkTarget,
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const simNodesRef = useRef<Map<string, SimNode>>(new Map())
  const transformRef = useRef({ x: 0, y: 0, scale: 0.84 })
  const dragRef = useRef<{
    type: 'pan' | 'node' | null
    nodeId?: string
    startX: number
    startY: number
    origX: number
    origY: number
    moved: boolean
  }>({ type: null, startX: 0, startY: 0, origX: 0, origY: 0, moved: false })

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [hoveredEdge, setHoveredEdge] = useState<{
    edge: KnowledgeEdge
    x: number
    y: number
  } | null>(null)
  const [zoomPct, setZoomPct] = useState(84)

  const degreeMap = computeDegreeMap(nodes, edges)

  // Dynamically build node -> community map & balanced centers (zero hardcoded domains!)
  const nodeCommunityMap = React.useMemo(() => {
    const map = new Map<string, KnowledgeCommunity>()
    for (const c of communities) {
      for (const nid of c.nodeIds) {
        map.set(nid, c)
      }
    }
    return map
  }, [communities])

  const dynamicDomainCenters = React.useMemo(() => {
    const domains = Array.from(new Set(nodes.map((n) => n.domain || '未分类'))).sort()
    return computeRadialCenters(domains, 265, 165)
  }, [nodes])

  const communityCenters = React.useMemo(() => {
    const ids = communities.map((c) => c.id)
    const rx = communities.length > 4 ? 320 : 275
    const ry = communities.length > 4 ? 205 : 170
    return computeRadialCenters(ids, rx, ry)
  }, [communities])

  // Synchronize simulation nodes with incoming nodes list
  useEffect(() => {
    const map = simNodesRef.current
    const activeIds = new Set(nodes.map((n) => n.id))

    // Remove deleted nodes
    for (const id of Array.from(map.keys())) {
      if (!activeIds.has(id)) map.delete(id)
    }

    // Add new nodes positioned near their community or dynamic domain center
    nodes.forEach((n, idx) => {
      const deg = degreeMap[n.id] || 0
      const radius = Math.min(24, Math.max(10, 10 + deg * 1.9))
      const existing = map.get(n.id)
      if (existing) {
        existing.radius = radius
      } else {
        const comm = nodeCommunityMap.get(n.id)
        const dc =
          (comm && communityCenters[comm.id]) ||
          dynamicDomainCenters[n.domain || '未分类'] || { dx: 0, dy: 0 }
        const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2
        const dist = 55 + (idx % 4) * 32
        map.set(n.id, {
          id: n.id,
          x: dc.dx + Math.cos(angle) * dist,
          y: dc.dy + Math.sin(angle) * dist,
          vx: 0,
          vy: 0,
          radius,
        })
      }
    })
  }, [nodes, edges, communities])

  // Compute Ego neighborhood when focusEgoHops > 0 and selectedNodeId exists
  const egoSet =
    selectedNodeId && focusEgoHops > 0
      ? getNeighborhood(selectedNodeId, edges, focusEgoHops)
      : null

  // Animation & physics loop
  useEffect(() => {
    let animId = 0
    let tick = 0

    const nodeLookup = new Map(nodes.map((n) => [n.id, n]))
    const highlightNodeSet = new Set(highlightedNodeIds)
    const highlightEdgeSet = new Set(highlightedEdgeIds)
    const pathNodeSet = new Set(pathNodeIds)
    const hasHighlight =
      highlightNodeSet.size > 0 || pathNodeSet.size > 0

    // Precompute timeline X targets
    const sortedDates = Array.from(
      new Set(nodes.map((n) => n.createdAt))
    ).sort()
    const dateIndexMap = new Map(sortedDates.map((d, i) => [d, i]))

    const render = () => {
      tick += 1
      const canvas = canvasRef.current
      const container = containerRef.current
      if (!canvas || !container) {
        animId = requestAnimationFrame(render)
        return
      }

      const dpr = window.devicePixelRatio || 1
      const width = container.clientWidth
      const height = container.clientHeight
      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr)
        canvas.height = Math.floor(height * dpr)
        canvas.style.width = `${width}px`
        canvas.style.height = `${height}px`
      }

      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const simList = Array.from(simNodesRef.current.values())

      // === Physics step ===
      const draggingId =
        dragRef.current.type === 'node' ? dragRef.current.nodeId : null

      for (let i = 0; i < simList.length; i++) {
        const a = simList[i]
        if (a.id === draggingId) continue

        // Repulsion between all pairs
        for (let j = i + 1; j < simList.length; j++) {
          const b = simList[j]
          let dx = b.x - a.x
          let dy = b.y - a.y
          let distSq = dx * dx + dy * dy
          if (distSq < 1) {
            dx = (Math.random() - 0.5) * 2
            dy = (Math.random() - 0.5) * 2
            distSq = 4
          }
          const dist = Math.sqrt(distSq)
          const repulse = layoutMode === 'timeline' ? 3200 : 7800
          const force = Math.min(22, repulse / distSq)
          const fx = (dx / dist) * force
          const fy = (dy / dist) * force
          a.vx -= fx * 0.045
          a.vy -= fy * 0.045
          if (b.id !== draggingId) {
            b.vx += fx * 0.045
            b.vy += fy * 0.045
          }
        }

        // Layout-specific attraction
        const meta = nodeLookup.get(a.id)
        if (layoutMode === 'cluster' && meta) {
          const comm = nodeCommunityMap.get(a.id)
          const cc =
            (comm && communityCenters[comm.id]) ||
            dynamicDomainCenters[meta.domain || '未分类'] || { dx: 0, dy: 0 }
          a.vx += (cc.dx - a.x) * 0.028
          a.vy += (cc.dy - a.y) * 0.028
        } else if (layoutMode === 'timeline' && meta) {
          const idx = dateIndexMap.get(meta.createdAt) ?? 0
          const frac =
            sortedDates.length > 1 ? idx / (sortedDates.length - 1) - 0.5 : 0
          const targetX = frac * Math.min(780, width * 0.72)
          const domainOrder = Object.keys(dynamicDomainCenters)
          const dIdx = Math.max(0, domainOrder.indexOf(meta.domain || '未分类'))
          const mid = (Math.max(1, domainOrder.length) - 1) / 2
          const targetY = (dIdx - mid) * 115
          a.vx += (targetX - a.x) * 0.045
          a.vy += (targetY - a.y) * 0.035
        } else {
          // Gentle center gravity + balanced dynamic community/domain spread
          const comm = nodeCommunityMap.get(a.id)
          const dc =
            (comm && communityCenters[comm.id]) ||
            (meta ? dynamicDomainCenters[meta.domain || '未分类'] : null)
          const cx = dc ? dc.dx * 0.56 : 0
          const cy = dc ? dc.dy * 0.56 : 0
          a.vx += (cx - a.x) * 0.0052
          a.vy += (cy - a.y) * 0.0052
        }
      }

      // Spring forces along edges
      if (layoutMode !== 'timeline') {
        for (const e of edges) {
          const s = simNodesRef.current.get(e.sourceId)
          const t = simNodesRef.current.get(e.targetId)
          if (!s || !t) continue
          const dx = t.x - s.x
          const dy = t.y - s.y
          const dist = Math.sqrt(dx * dx + dy * dy) || 1
          const restLen = layoutMode === 'cluster' ? 128 : 155
          const pull = (dist - restLen) * 0.009 * (0.6 + e.weight * 0.4)
          const fx = (dx / dist) * pull
          const fy = (dy / dist) * pull
          if (s.id !== draggingId) {
            s.vx += fx
            s.vy += fy
          }
          if (t.id !== draggingId) {
            t.vx -= fx
            t.vy -= fy
          }
        }
      }

      // Integrate velocity with damping
      for (const n of simList) {
        if (n.id === draggingId) continue
        n.vx *= 0.84
        n.vy *= 0.84
        n.x += n.vx
        n.y += n.vy
      }

      // === Draw ===
      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, width, height)

      // Subtle dot grid background
      const { x: panX, y: panY, scale } = transformRef.current
      const gridStep = 28 * scale
      if (gridStep > 10) {
        ctx.fillStyle = darkMode
          ? 'rgba(255, 255, 255, 0.055)'
          : 'rgba(28, 25, 23, 0.065)'
        const offsetX = ((width / 2 + panX) % gridStep + gridStep) % gridStep
        const offsetY = ((height / 2 + panY) % gridStep + gridStep) % gridStep
        for (let gx = offsetX; gx < width; gx += gridStep) {
          for (let gy = offsetY; gy < height; gy += gridStep) {
            ctx.beginPath()
            ctx.arc(gx, gy, 1, 0, Math.PI * 2)
            ctx.fill()
          }
        }
      }

      ctx.translate(width / 2 + panX, height / 2 + panY)
      ctx.scale(scale, scale)

      // Draw dynamic Louvain community halos in Cluster mode
      if (layoutMode === 'cluster') {
        const clusterItems =
          communities.length > 0
            ? communities.map((c) => ({
                id: c.id,
                label: `${c.name} (${c.nodeCount})`,
                color: c.color,
                center: communityCenters[c.id] || { dx: 0, dy: 0 },
                radius: Math.min(185, Math.max(105, 92 + c.nodeCount * 10)),
              }))
            : Object.entries(dynamicDomainCenters).map(([domain, center]) => ({
                id: domain,
                label: domain,
                color: '#4F46E5',
                center,
                radius: 150,
              }))

        clusterItems.forEach((item) => {
          ctx.save()
          ctx.beginPath()
          ctx.arc(item.center.dx, item.center.dy, item.radius, 0, Math.PI * 2)
          ctx.fillStyle = item.color + (darkMode ? '12' : '0d')
          ctx.fill()
          ctx.setLineDash([5, 5])
          ctx.strokeStyle = item.color + (darkMode ? '55' : '42')
          ctx.lineWidth = 1.25
          ctx.stroke()
          ctx.setLineDash([])
          ctx.fillStyle = darkMode ? '#E2E8F0' : item.color
          ctx.font = '600 12px "Inter", "Noto Sans SC", sans-serif'
          ctx.textAlign = 'center'
          ctx.fillText(item.label, item.center.dx, item.center.dy - item.radius + 18)
          ctx.restore()
        })
      }

      // Draw timeline axis in Timeline mode
      if (layoutMode === 'timeline') {
        ctx.save()
        const span = Math.min(780, width * 0.72)
        ctx.strokeStyle = darkMode
          ? 'rgba(148, 163, 184, 0.22)'
          : 'rgba(28, 25, 23, 0.14)'
        ctx.lineWidth = 1.2
        ctx.beginPath()
        ctx.moveTo(-span / 2 - 40, 245)
        ctx.lineTo(span / 2 + 40, 245)
        ctx.stroke()
        const labels = ['2025 Q1', '2025 Q3', '2026 Q1', '2026 Q3', '2026 Q4']
        labels.forEach((lbl, idx) => {
          const lx = -span / 2 + (idx / (labels.length - 1)) * span
          ctx.fillStyle = darkMode ? '#94A3B8' : '#78716C'
          ctx.font = '500 11px "JetBrains Mono", monospace'
          ctx.textAlign = 'center'
          ctx.fillText(lbl, lx, 266)
        })
        ctx.restore()
      }

      // === Draw Edges ===
      for (const e of edges) {
        const s = simNodesRef.current.get(e.sourceId)
        const t = simNodesRef.current.get(e.targetId)
        if (!s || !t) continue

        const isHighlightedEdge = highlightEdgeSet.has(e.id)
        const isEgoActive = !egoSet || egoSet.edgeIds.has(e.id)
        const isConnectedToSelected =
          selectedNodeId &&
          (e.sourceId === selectedNodeId || e.targetId === selectedNodeId)
        const isHovered = hoveredEdge?.edge.id === e.id
        const isDimmed =
          (egoSet && !isEgoActive) ||
          (hasHighlight && !isHighlightedEdge && !isConnectedToSelected)

        const relMeta = RELATION_TYPE_META[e.relationType]
        const mx = (s.x + t.x) / 2
        const my = (s.y + t.y) / 2
        const dx = t.x - s.x
        const dy = t.y - s.y
        const dist = Math.sqrt(dx * dx + dy * dy) || 1
        // Gentle curve offset
        const curveOffset = Math.min(22, dist * 0.11)
        const cpx = mx - (dy / dist) * curveOffset
        const cpy = my + (dx / dist) * curveOffset

        ctx.save()
        ctx.beginPath()
        ctx.moveTo(s.x, s.y)
        ctx.quadraticCurveTo(cpx, cpy, t.x, t.y)

        if (!e.confirmed) {
          ctx.setLineDash([5, 5])
        }

        if (isHighlightedEdge) {
          ctx.strokeStyle = relMeta.color
          ctx.lineWidth = 2.6
          ctx.globalAlpha = 0.95
        } else if (isHovered || isConnectedToSelected) {
          ctx.strokeStyle = relMeta.color
          ctx.lineWidth = 2.1
          ctx.globalAlpha = 0.88
        } else {
          ctx.strokeStyle =
            e.relationType === 'CONTRADICTS'
              ? 'rgba(225, 29, 72, 0.42)'
              : darkMode
                ? 'rgba(148, 163, 184, 0.25)'
                : 'rgba(87, 83, 78, 0.24)'
          ctx.lineWidth = 1.15
          ctx.globalAlpha = isDimmed ? 0.12 : 0.72
        }

        ctx.stroke()
        ctx.setLineDash([])

        // Animated flow particle along highlighted path edges
        if (isHighlightedEdge) {
          const p = ((tick * 0.015) % 1)
          const px = (1 - p) * (1 - p) * s.x + 2 * (1 - p) * p * cpx + p * p * t.x
          const py = (1 - p) * (1 - p) * s.y + 2 * (1 - p) * p * cpy + p * p * t.y
          ctx.beginPath()
          ctx.arc(px, py, 3.2, 0, Math.PI * 2)
          ctx.fillStyle = relMeta.color
          ctx.globalAlpha = 1
          ctx.fill()
        }

        // Optional edge label
        if (
          (showEdgeLabels && !isDimmed && scale > 0.78) ||
          isHovered ||
          isHighlightedEdge ||
          isConnectedToSelected
        ) {
          const lx = 0.25 * s.x + 0.5 * cpx + 0.25 * t.x
          const ly = 0.25 * s.y + 0.5 * cpy + 0.25 * t.y
          const label = relMeta.label + (e.confirmed ? '' : ' ?')
          ctx.font = '500 10px "Inter", "Noto Sans SC", sans-serif'
          const tw = ctx.measureText(label).width
          ctx.globalAlpha = isDimmed ? 0.15 : 0.92
          ctx.fillStyle = darkMode
            ? 'rgba(18, 23, 34, 0.88)'
            : 'rgba(255, 255, 255, 0.92)'
          ctx.beginPath()
          ctx.roundRect(lx - tw / 2 - 5, ly - 8, tw + 10, 16, 4)
          ctx.fill()
          ctx.fillStyle = isHighlightedEdge || isHovered || isConnectedToSelected
            ? relMeta.color
            : darkMode
              ? '#94A3B8'
              : '#78716C'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(label, lx, ly)
        }

        ctx.restore()
      }

      // === Draw Nodes ===
      for (const n of simList) {
        const meta = nodeLookup.get(n.id)
        if (!meta) continue

        const typeMeta = NODE_TYPE_META[meta.type]
        const color = darkMode ? typeMeta.darkColor : typeMeta.color
        const isSelected = selectedNodeId === n.id
        const isHovered = hoveredNodeId === n.id
        const isLinkSource = linkModeSourceId === n.id
        const isHighlighted = highlightNodeSet.has(n.id) || pathNodeSet.has(n.id)
        const isEgoActive = !egoSet || egoSet.nodeIds.has(n.id)
        const isDimmed =
          (egoSet && !isEgoActive) ||
          (hasHighlight && !isHighlighted && !isSelected)
        const isOrphan = (degreeMap[n.id] || 0) === 0

        ctx.save()
        ctx.globalAlpha = isDimmed ? 0.18 : 1

        // Outer glow for dark mode, selected, or highlighted
        if (darkMode || isSelected || isHighlighted || isLinkSource) {
          const glowR = n.radius + (isSelected || isHighlighted ? 11 : 6)
          const grad = ctx.createRadialGradient(n.x, n.y, n.radius * 0.4, n.x, n.y, glowR)
          grad.addColorStop(0, color + (isSelected || isHighlighted ? '55' : '28'))
          grad.addColorStop(1, color + '00')
          ctx.fillStyle = grad
          ctx.beginPath()
          ctx.arc(n.x, n.y, glowR, 0, Math.PI * 2)
          ctx.fill()
        }

        // Animated selection / path ring
        if (isSelected || isLinkSource || pathNodeSet.has(n.id)) {
          const pulse = 3 + Math.sin(tick * 0.08) * 1.4
          ctx.beginPath()
          ctx.arc(n.x, n.y, n.radius + pulse, 0, Math.PI * 2)
          ctx.strokeStyle = isLinkSource ? '#E11D48' : color
          ctx.lineWidth = 2
          ctx.stroke()
        }

        // Orphan dashed halo
        if (isOrphan && !isDimmed) {
          ctx.beginPath()
          ctx.setLineDash([3, 3])
          ctx.arc(n.x, n.y, n.radius + 5, 0, Math.PI * 2)
          ctx.strokeStyle = '#E11D48'
          ctx.lineWidth = 1.2
          ctx.stroke()
          ctx.setLineDash([])
        }

        // Main node circle
        ctx.beginPath()
        ctx.arc(n.x, n.y, isHovered ? n.radius + 1.8 : n.radius, 0, Math.PI * 2)
        ctx.fillStyle = darkMode ? '#141B29' : '#FFFFFF'
        ctx.fill()
        ctx.lineWidth = isSelected || isHighlighted ? 3 : 2.2
        ctx.strokeStyle = color
        ctx.stroke()

        // Inner core dot
        ctx.beginPath()
        ctx.arc(n.x, n.y, n.radius * 0.48, 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()

        // Node label
        const shortTitle =
          meta.title.length > 16 ? meta.title.slice(0, 16) + '…' : meta.title
        ctx.font =
          isSelected || isHighlighted || isHovered
            ? '600 12px "Inter", "Noto Sans SC", sans-serif'
            : '500 11px "Inter", "Noto Sans SC", sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'

        const labelY = n.y + n.radius + 6
        const tw = ctx.measureText(shortTitle).width
        ctx.fillStyle = darkMode
          ? 'rgba(11, 14, 20, 0.78)'
          : 'rgba(250, 249, 246, 0.84)'
        ctx.beginPath()
        ctx.roundRect(n.x - tw / 2 - 4, labelY - 2, tw + 8, 17, 4)
        ctx.fill()

        ctx.fillStyle =
          isSelected || isHighlighted
            ? darkMode
              ? '#FFFFFF'
              : '#111827'
            : darkMode
              ? '#CBD5E1'
              : '#292524'
        ctx.fillText(shortTitle, n.x, labelY)

        ctx.restore()
      }

      ctx.restore()
      animId = requestAnimationFrame(render)
    }

    animId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(animId)
  }, [
    nodes,
    edges,
    communities,
    darkMode,
    selectedNodeId,
    highlightedNodeIds,
    highlightedEdgeIds,
    pathNodeIds,
    focusEgoHops,
    layoutMode,
    showEdgeLabels,
    linkModeSourceId,
    hoveredNodeId,
    hoveredEdge,
  ])

  // Convert screen coordinates to world coordinates
  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return { wx: 0, wy: 0 }
    const rect = canvas.getBoundingClientRect()
    const sx = clientX - rect.left
    const sy = clientY - rect.top
    const { x: panX, y: panY, scale } = transformRef.current
    return {
      wx: (sx - rect.width / 2 - panX) / scale,
      wy: (sy - rect.height / 2 - panY) / scale,
      sx,
      sy,
    }
  }

  const hitTestNode = (wx: number, wy: number): SimNode | null => {
    const list = Array.from(simNodesRef.current.values())
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i]
      const dx = wx - n.x
      const dy = wy - n.y
      if (dx * dx + dy * dy <= (n.radius + 7) * (n.radius + 7)) {
        return n
      }
    }
    return null
  }

  const hitTestEdge = (wx: number, wy: number): KnowledgeEdge | null => {
    for (const e of edges) {
      const s = simNodesRef.current.get(e.sourceId)
      const t = simNodesRef.current.get(e.targetId)
      if (!s || !t) continue
      const mx = (s.x + t.x) / 2
      const my = (s.y + t.y) / 2
      const dx = t.x - s.x
      const dy = t.y - s.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 1
      const curveOffset = Math.min(22, dist * 0.11)
      const cpx = mx - (dy / dist) * curveOffset
      const cpy = my + (dx / dist) * curveOffset
      const lx = 0.25 * s.x + 0.5 * cpx + 0.25 * t.x
      const ly = 0.25 * s.y + 0.5 * cpy + 0.25 * t.y
      if (Math.hypot(wx - lx, wy - ly) < 22) {
        return e
      }
    }
    return null
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { wx, wy } = screenToWorld(e.clientX, e.clientY)
    const hit = hitTestNode(wx, wy)
    if (hit) {
      dragRef.current = {
        type: 'node',
        nodeId: hit.id,
        startX: e.clientX,
        startY: e.clientY,
        origX: hit.x,
        origY: hit.y,
        moved: false,
      }
    } else {
      dragRef.current = {
        type: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origX: transformRef.current.x,
        origY: transformRef.current.y,
        moved: false,
      }
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { wx, wy, sx, sy } = screenToWorld(e.clientX, e.clientY)
    if (dragRef.current.type === 'node' && dragRef.current.nodeId) {
      const dx = (e.clientX - dragRef.current.startX) / transformRef.current.scale
      const dy = (e.clientY - dragRef.current.startY) / transformRef.current.scale
      if (Math.hypot(dx, dy) > 3) dragRef.current.moved = true
      const sim = simNodesRef.current.get(dragRef.current.nodeId)
      if (sim) {
        sim.x = dragRef.current.origX + dx
        sim.y = dragRef.current.origY + dy
        sim.vx = 0
        sim.vy = 0
      }
      return
    }

    if (dragRef.current.type === 'pan') {
      const dx = e.clientX - dragRef.current.startX
      const dy = e.clientY - dragRef.current.startY
      if (Math.hypot(dx, dy) > 3) dragRef.current.moved = true
      transformRef.current.x = dragRef.current.origX + dx
      transformRef.current.y = dragRef.current.origY + dy
      return
    }

    const hit = hitTestNode(wx, wy)
    setHoveredNodeId(hit ? hit.id : null)
    if (!hit) {
      const edgeHit = hitTestEdge(wx, wy)
      setHoveredEdge(edgeHit ? { edge: edgeHit, x: sx || 0, y: sy || 0 } : null)
    } else {
      setHoveredEdge(null)
    }
  }

  const handlePointerUp = () => {
    const d = dragRef.current
    if (d.type === 'node' && !d.moved && d.nodeId) {
      if (linkModeSourceId && linkModeSourceId !== d.nodeId) {
        onCreateLinkTarget(d.nodeId)
      } else {
        onSelectNode(d.nodeId)
      }
    } else if (d.type === 'pan' && !d.moved) {
      if (!linkModeSourceId) onSelectNode(null)
    }
    dragRef.current.type = null
  }

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.09 : 0.92
    const next = Math.min(2.2, Math.max(0.42, transformRef.current.scale * factor))
    transformRef.current.scale = next
    setZoomPct(Math.round(next * 100))
  }

  const zoomBy = (delta: number) => {
    const next = Math.min(2.2, Math.max(0.42, transformRef.current.scale + delta))
    transformRef.current.scale = next
    setZoomPct(Math.round(next * 100))
  }

  const resetView = () => {
    transformRef.current = { x: 0, y: 0, scale: 0.84 }
    setZoomPct(84)
  }

  const hoveredEdgeSource = hoveredEdge
    ? nodes.find((n) => n.id === hoveredEdge.edge.sourceId)
    : null
  const hoveredEdgeTarget = hoveredEdge
    ? nodes.find((n) => n.id === hoveredEdge.edge.targetId)
    : null

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          dragRef.current.type = null
          setHoveredNodeId(null)
          setHoveredEdge(null)
        }}
        onWheel={handleWheel}
        className={`w-full h-full block ${
          linkModeSourceId
            ? 'cursor-crosshair'
            : hoveredNodeId
              ? 'cursor-pointer'
              : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {/* Edge Evidence Hover Tooltip */}
      {hoveredEdge && hoveredEdgeSource && hoveredEdgeTarget && (
        <div
          className="pointer-events-none absolute z-30 max-w-xs rounded-xl px-3.5 py-2.5 text-xs glass-panel"
          style={{
            left: Math.min(
              (containerRef.current?.clientWidth || 600) - 290,
              Math.max(12, hoveredEdge.x + 14)
            ),
            top: Math.max(12, hoveredEdge.y - 16),
          }}
        >
          <div className="flex items-center gap-1.5 font-medium mb-1">
            <span
              className="inline-block w-2 h-2 rounded-full"
              style={{
                backgroundColor:
                  RELATION_TYPE_META[hoveredEdge.edge.relationType].color,
              }}
            />
            <span>{RELATION_TYPE_META[hoveredEdge.edge.relationType].label}</span>
            {!hoveredEdge.edge.confirmed && (
              <span className="ml-auto px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[10px]">
                AI 建议待确认
              </span>
            )}
          </div>
          <div className="text-[11px] opacity-75 mb-1.5">
            {hoveredEdgeSource.title} → {hoveredEdgeTarget.title}
          </div>
          <p className="leading-relaxed opacity-90">{hoveredEdge.edge.evidence}</p>
        </div>
      )}

      {/* Zoom Controls Bottom Left */}
      <div className="absolute bottom-4 left-4 z-20 flex items-center gap-1 rounded-xl px-1.5 py-1 glass-panel text-xs">
        <button
          onClick={() => zoomBy(-0.14)}
          className="w-7 h-7 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center font-medium cursor-pointer"
          title="缩小"
        >
          −
        </button>
        <button
          onClick={resetView}
          className="px-2 h-7 rounded-lg hover:bg-[var(--bg-hover)] font-mono-code text-[11px] text-[var(--text-secondary)] cursor-pointer"
          title="重置视角"
        >
          {zoomPct}%
        </button>
        <button
          onClick={() => zoomBy(0.14)}
          className="w-7 h-7 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center font-medium cursor-pointer"
          title="放大"
        >
          +
        </button>
      </div>
    </div>
  )
}
