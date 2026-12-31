import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Y from 'yjs'
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  MarkerType,
  applyNodeChanges,
  applyEdgeChanges,
  useReactFlow,
  type Node,
  type Edge,
  type NodeTypes,
  type Connection,
  type OnNodesChange,
  type OnEdgesChange,
  type OnConnect,
  type OnNodesDelete,
  type OnEdgesDelete,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './canvas.css'
import { useDroppable } from '@dnd-kit/core'
import type { UserDTO } from '@inkling/shared'
import { filterUploadable, useFileDropZone } from '../../lib/fileDrop'
import { uploadFile } from '../../api'
import { t } from '../../i18n'
import { toast } from '../../lib/toast'
import { useTheme } from '../../lib/theme'
import { setActiveCanvas } from '../../lib/activeCanvas'
import { CANVAS_DROP_ID } from '../dnd/AppDnd'
import type { CollabState } from '../CollabEditor'
import { useReopen } from '../useReopen'
import type { BlockedReason } from '../../lib/useCollabDoc'
import { useCanvasDoc } from './useCanvasDoc'
import { LOCAL_ORIGIN } from './canvasUndo'
import { keepParts } from './keepParts'
import { useBeforeHide } from './useBeforeHide'
import { useCanvasUndo } from './useCanvasUndo'
import { useLiveMoves } from './useLiveMoves'
import type { Box } from './liveMoves'
import { CanvasControls, CanvasMiniMap, FIT_VIEW } from './CanvasControls'
import { resolveColor } from './canvasColors'
import { CanvasContext } from './canvasContext'
import { Toolbar } from './Toolbar'
import { TextNode } from './nodes/TextNode'
import { PageNode } from './nodes/PageNode'
import { LinkNode } from './nodes/LinkNode'
import { ImageNode } from './nodes/ImageNode'
import type { CanvasNode, CanvasEdge, RFNodeData, Side } from './types'

// nodeTypes is a module-scope constant: React Flow warns if it is recreated on every render.
const nodeTypes: NodeTypes = {
  text: TextNode,
  page: PageNode,
  link: LinkNode,
  image: ImageNode,
}

const DEFAULT_SIZE: Record<CanvasNode['type'], { width: number; height: number }> = {
  text: { width: 200, height: 110 },
  page: { width: 240, height: 52 },
  link: { width: 240, height: 52 },
  image: { width: 280, height: 200 },
}

/** Arrow keys move a card step by step: it is written once, this long after the last step. */
const ARROW_SETTLE_MS = 400

// Max side length of image cards placed on the canvas — the original aspect ratio is kept.
const IMAGE_MAX_SIDE = 320

/** Size the card from the file's actual pixel dimensions. Falls back to the default size on failure. */
async function imageCardSize(file: File): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(file)
    const { width, height } = bitmap
    bitmap.close()
    if (!width || !height) return DEFAULT_SIZE.image
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(width, height))
    return {
      width: Math.max(60, Math.round(width * scale)),
      height: Math.max(60, Math.round(height * scale)),
    }
  } catch {
    return DEFAULT_SIZE.image
  }
}

// ---- Y ↔ React Flow conversion ----
function toRFNode(n: CanvasNode): Node {
  const data: RFNodeData = {
    text: n.text,
    pageId: n.pageId,
    url: n.url,
    name: n.name,
    color: n.color,
  }
  return {
    id: n.id,
    type: n.type,
    position: { x: n.x, y: n.y },
    width: n.width,
    height: n.height,
    data,
  }
}

function toRFEdge(e: CanvasEdge): Edge {
  const stroke = resolveColor(e.color)
  return {
    id: e.id,
    source: e.fromNode,
    target: e.toNode,
    sourceHandle: e.fromSide ?? null,
    targetHandle: e.toSide ?? null,
    label: e.label,
    style: stroke ? { stroke } : undefined,
    // null = the stylesheet's line colour (undefined drew no arrow at all)
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke ?? null, width: 16, height: 16 },
  }
}

function withColor<T extends { color?: string }>(base: T, color?: string): T {
  const next = { ...base }
  if (color) next.color = color
  else delete next.color
  return next
}

function newId(): string {
  return crypto.randomUUID()
}

// ---------------------------------------------------------------------------

type CanvasViewProps = {
  pageId: string
  wsId: string
  me: UserDTO
  /** page title, kept with the device copy */
  title?: string
  onCollabChange?: (state: CollabState) => void
  /** Page edit lock denies editing (docs/adr/0970-*): view, pan and zoom only. */
  readOnly?: boolean
}

// Outer: wraps in ReactFlowProvider so CanvasInner can use useReactFlow, and opens the canvas anew when the sync gate
// gave its document up (docs/adr/2201-*).
export function CanvasView(props: CanvasViewProps) {
  const { epoch, notice, onReopen } = useReopen()
  return (
    <div className="flex h-full flex-col">
      {notice && <div className="shrink-0 px-4 pt-3 sm:px-6">{notice}</div>}
      <div className="min-h-0 flex-1">
        <ReactFlowProvider key={epoch}>
          <CanvasInner {...props} onReopen={onReopen} />
        </ReactFlowProvider>
      </div>
    </div>
  )
}

function CanvasInner({ pageId, wsId, me, title, onCollabChange, readOnly: locked = false, onReopen }: CanvasViewProps & { onReopen: (why: BlockedReason | null) => void }) {
  const { resolved } = useTheme()
  const reactFlow = useReactFlow()
  const { doc, provider, cnodes, cedges, status, synced, users, hadCopy } = useCanvasDoc({ pageId, wsId, title }, me, onReopen)
  // until the device copy is in the document (a moment) a change would not be kept
  const readOnly = locked || !provider

  const [nodes, setNodes] = useState<Node[]>([])
  const [edges, setEdges] = useState<Edge[]>([])

  const live = useLiveMoves(provider, cnodes, setNodes)
  const [still, setStill] = useState(false)

  const wrapperRef = useRef<HTMLDivElement>(null)
  /** `step` starts a new undo step: what follows in this tick is taken back together. */
  const { step, join } = useCanvasUndo(doc, cnodes, cedges, wrapperRef, !readOnly)
  // what I moved, wrote or coloured while somebody else changed the same card is put back into theirs (docs/adr/3170-*)
  const mayWriteRef = useRef(!readOnly)
  useLayoutEffect(() => {
    mayWriteRef.current = !readOnly
  }, [readOnly])
  useEffect(() => keepParts(doc, () => mayWriteRef.current), [doc])
  const firstFitRef = useRef(false)

  // Drop zone for sidebar pages dragged onto the canvas (AppDnd's canvas-drop target).
  const { setNodeRef: setCanvasDropRef, isOver: isDropOver } = useDroppable({
    id: CANVAS_DROP_ID,
  })
  const setWrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapperRef.current = el
      setCanvasDropRef(el)
    },
    [setCanvasDropRef],
  )

  // Pass collab state up to the top bar (connection dot / online users)
  useEffect(() => {
    onCollabChange?.({ status, synced, users })
  }, [status, synced, users, onCollabChange])

  // ---- Remote changes → rebuild RF state (preserving local selection and in-drag positions) ----
  const rebuild = useCallback(() => {
    const yNodes: CanvasNode[] = []
    cnodes.forEach((v) => yNodes.push(v as CanvasNode))
    const yEdges: CanvasEdge[] = []
    cedges.forEach((v) => yEdges.push(v as CanvasEdge))

    setNodes((prev) => {
      const before = new Map(prev.map((n) => [n.id, n]))
      return yNodes.map((n) => {
        const old = before.get(n.id)
        const rf = toRFNode(n)
        rf.selected = old?.selected ?? false
        // without its measured size React Flow forgets where the lines meet the card until it measures again
        if (old?.measured) rf.measured = old.measured
        // held here or by somebody else, or on its way to a new place: drawn where it is now
        return live.place(rf, old)
      })
    })
    setEdges((prev) => {
      const sel = new Map(prev.map((e) => [e.id, e.selected]))
      return yEdges.map((e) => {
        const rf = toRFEdge(e)
        rf.selected = sel.get(e.id) ?? false
        return rf
      })
    })

    if (!firstFitRef.current && yNodes.length > 0) {
      firstFitRef.current = true
      requestAnimationFrame(() => reactFlow.fitView({ ...FIT_VIEW, duration: 200 }))
    }
  }, [cnodes, cedges, reactFlow, live])

  useEffect(() => {
    // origin LOCAL means our own echo → ignore. Only remote/initial sync is applied.
    const obs = (_e: Y.YMapEvent<unknown>, tx: Y.Transaction) => {
      if (tx.origin === LOCAL_ORIGIN) return
      rebuild()
    }
    cnodes.observe(obs)
    cedges.observe(obs)
    rebuild() // run once up front in case we are already synced (local persistence)
    return () => {
      cnodes.unobserve(obs)
      cedges.unobserve(obs)
    }
  }, [cnodes, cedges, rebuild])

  // ---- Local → Y commits (LOCAL_ORIGIN; local RF state is synced immediately too) ----
  const commitNodePatch = useCallback(
    (id: string, patch: { text: string }, goesOn: boolean) => {
      // Read-only: the server drops this connection's writes, so never diverge the local doc.
      if (readOnly) return
      let updated: CanvasNode | undefined
      doc.transact(() => {
        const cur = cnodes.get(id) as CanvasNode | undefined
        // (writing what is there already would add an empty undo step)
        if (!cur || cur.text === patch.text) return
        if (goesOn) join()
        updated = { ...cur, ...patch }
        cnodes.set(id, updated)
      }, LOCAL_ORIGIN)
      if (updated) {
        const u = updated
        setNodes((nds) =>
          nds.map((n) => (n.id === id ? { ...n, data: { ...toRFNode(u).data, heldBy: (n.data as RFNodeData).heldBy } } : n)),
        )
      }
    },
    [doc, cnodes, readOnly, join],
  )

  const addNode = useCallback(
    (node: CanvasNode) => {
      if (readOnly) return
      step()
      doc.transact(() => cnodes.set(node.id, node), LOCAL_ORIGIN)
      setNodes((nds) => [...nds, toRFNode(node)])
    },
    [doc, cnodes, readOnly, step],
  )

  const commitText = useCallback(
    (id: string, text: string, goesOn = false) => commitNodePatch(id, { text }, goesOn),
    [commitNodePatch],
  )

  // ---- Placement coordinates for new nodes ----
  const centerPos = useCallback(() => {
    const el = wrapperRef.current
    if (!el) return { x: 0, y: 0 }
    const r = el.getBoundingClientRect()
    return reactFlow.screenToFlowPosition({
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
    })
  }, [reactFlow])

  const makeNode = (
    type: CanvasNode['type'],
    pos: { x: number; y: number },
    extra: Partial<CanvasNode>,
  ): CanvasNode => ({
    id: newId(),
    type,
    x: pos.x,
    y: pos.y,
    width: DEFAULT_SIZE[type].width,
    height: DEFAULT_SIZE[type].height,
    ...extra,
  })

  const addText = useCallback(
    () => addNode(makeNode('text', centerPos(), { text: '' })),
    [addNode, centerPos],
  )
  const addPage = useCallback(
    (pid: string) => addNode(makeNode('page', centerPos(), { pageId: pid })),
    [addNode, centerPos],
  )
  const addLink = useCallback(
    (url: string) => addNode(makeNode('link', centerPos(), { url })),
    [addNode, centerPos],
  )

  // Sidebar page dropped onto the canvas → add a page card at that screen (client) position.
  // Builds the node directly so it does not depend on makeNode (not memoized).
  const addPageAt = useCallback(
    (pid: string, client: { x: number; y: number }) => {
      const pos = reactFlow.screenToFlowPosition(client)
      addNode({
        id: newId(),
        type: 'page',
        x: pos.x,
        y: pos.y,
        width: DEFAULT_SIZE.page.width,
        height: DEFAULT_SIZE.page.height,
        pageId: pid,
      })
    },
    [reactFlow, addNode],
  )

  // Dropping OS image files onto the canvas creates image cards at that spot.
  // Nodes are created only after the upload finishes (no placeholder, unlike the document body), hence the progress toast.
  const dropImages = useCallback(
    async (files: File[], client: { x: number; y: number }) => {
      const images = filterUploadable(files, true)
      if (images.length === 0) return
      const pos = reactFlow.screenToFlowPosition(client)
      let offset = 0
      for (const file of images) {
        try {
          const [url, size] = await Promise.all([
            uploadFile(wsId, file, pageId),
            imageCardSize(file),
          ])
          addNode({
            id: newId(),
            type: 'image',
            x: pos.x + offset,
            y: pos.y + offset,
            width: size.width,
            height: size.height,
            url,
            name: file.name,
          })
          offset += 24
        } catch {
          toast({ message: t('canvas.uploadFailed', { name: file.name }) })
        }
      }
    },
    [reactFlow, wsId, pageId, addNode],
  )
  // Kept enabled when read-only so a dropped file never falls through to the browser (which would
  // open it); the drop itself is then ignored.
  const fileDropActive = useFileDropZone(wrapperRef, (files, point) => {
    if (readOnly) return
    void dropImages(files, point)
  })

  // Register so AppDnd's (the app-level DndContext) canvas-drop handler can call it.
  useEffect(() => {
    // Read-only: no active canvas, so a sidebar page dropped here adds nothing.
    if (readOnly) return
    setActiveCanvas({
      addPageNodeAt: (pid, client) => {
        if (pid === pageId) return // dropping a canvas onto itself → no-op
        addPageAt(pid, client)
      },
    })
    return () => setActiveCanvas(null)
  }, [pageId, addPageAt, readOnly])

  // ---- RF event handlers ----
  // Moving and resizing (docs/adr/2710-*): while the hand is on a card, its box goes to the others through
  // awareness (live.send); when it lets go, every card it moved is written in one transaction.
  const commitHeld = useCallback(
    (ids: Iterable<string>) => {
      const boxes = new Map<string, Partial<Box>>()
      for (const id of ids) {
        const b = live.held.current.get(id)
        if (b) boxes.set(id, Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v)])))
      }
      if (boxes.size === 0) return
      if (!readOnly) {
        step()
        doc.transact(() => {
          for (const [id, box] of boxes) {
            const cur = cnodes.get(id) as CanvasNode | undefined
            if (cur && (Object.keys(box) as (keyof Box)[]).some((k) => cur[k] !== box[k])) cnodes.set(id, { ...cur, ...box })
          }
        }, LOCAL_ORIGIN)
        setNodes((nds) =>
          nds.map((n) => {
            const b = boxes.get(n.id)
            return b ? { ...n, position: { x: b.x ?? n.position.x, y: b.y ?? n.position.y }, width: b.width ?? n.width, height: b.height ?? n.height } : n
          }),
        )
      }
      // after the write: the others already have the new place when the live one goes
      live.letGo(boxes.keys())
      // the page was locked meanwhile: back to where the document has them
      if (readOnly) rebuild()
    },
    [doc, cnodes, live, readOnly, step, rebuild],
  )

  /** Cards moved with the arrow keys, written once the keys rest. */
  const nudged = useRef<{ ids: Set<string>; timer?: number }>({ ids: new Set() })
  const commitNudged = useCallback(() => {
    window.clearTimeout(nudged.current.timer)
    const ids = [...nudged.current.ids]
    nudged.current.ids.clear()
    commitHeld(ids)
  }, [commitHeld])
  const flushRef = useRef(commitNudged)
  useEffect(() => {
    flushRef.current = commitNudged
  }, [commitNudged])
  // Leaving the page within that time: layout cleanup runs before useCanvasDoc lets the document go.
  useLayoutEffect(() => () => flushRef.current(), [])
  useBeforeHide(() => flushRef.current())

  const onNodesChange: OnNodesChange = useCallback(
    (changes) => {
      setNodes((nds) => applyNodeChanges(changes, nds))
      const held = live.held.current
      const ended: string[] = []
      let moved = false
      for (const ch of changes) {
        if (ch.type === 'position' && ch.position) {
          const cur = cnodes.get(ch.id) as CanvasNode | undefined
          if (!cur) continue
          const dropped = ch.dragging === false && held.has(ch.id) && !nudged.current.ids.has(ch.id)
          // a resize from a top or left edge moves the card too, and says so without `dragging`
          if (ch.dragging === false && !dropped) nudged.current.ids.add(ch.id)
          else if (ch.dragging) nudged.current.ids.delete(ch.id)
          held.set(ch.id, { ...held.get(ch.id), x: ch.position.x, y: ch.position.y })
          moved = true
          if (dropped) ended.push(ch.id)
        } else if (ch.type === 'dimensions' && ch.resizing !== undefined && ch.dimensions) {
          const cur = cnodes.get(ch.id) as CanvasNode | undefined
          if (!cur) continue
          held.set(ch.id, { x: cur.x, y: cur.y, ...held.get(ch.id), width: ch.dimensions.width, height: ch.dimensions.height })
          moved = true
          if (!ch.resizing) ended.push(ch.id)
        }
      }
      if (!moved) return
      if (ended.length > 0) commitHeld(ended)
      else if (!readOnly) live.send()
      if (nudged.current.ids.size > 0) {
        window.clearTimeout(nudged.current.timer)
        nudged.current.timer = window.setTimeout(commitNudged, ARROW_SETTLE_MS)
      }
    },
    [cnodes, live, readOnly, commitHeld, commitNudged],
  )

  const onEdgesChange: OnEdgesChange = useCallback((changes) => {
    setEdges((eds) => applyEdgeChanges(changes, eds))
  }, [])

  const onConnect: OnConnect = useCallback(
    (c: Connection) => {
      if (readOnly || !c.source || !c.target) return
      const edge: CanvasEdge = {
        id: newId(),
        fromNode: c.source,
        toNode: c.target,
        fromSide: (c.sourceHandle ?? undefined) as Side | undefined,
        toSide: (c.targetHandle ?? undefined) as Side | undefined,
      }
      step()
      doc.transact(() => cedges.set(edge.id, edge), LOCAL_ORIGIN)
      setEdges((eds) => [...eds, toRFEdge(edge)])
    },
    [doc, cedges, readOnly, step],
  )

  const onNodesDelete: OnNodesDelete = useCallback(
    (deleted) => {
      if (readOnly) return
      const ids = new Set(deleted.map((n) => n.id))
      step() // (its lines were deleted in the same tick: one step)
      doc.transact(() => {
        for (const id of ids) cnodes.delete(id)
        // Clean up connected edges too
        const orphan: string[] = []
        cedges.forEach((v, k) => {
          const e = v as CanvasEdge
          if (ids.has(e.fromNode) || ids.has(e.toNode)) orphan.push(k)
        })
        for (const k of orphan) cedges.delete(k)
      }, LOCAL_ORIGIN)
    },
    [doc, cnodes, cedges, readOnly, step],
  )

  const onEdgesDelete: OnEdgesDelete = useCallback(
    (deleted) => {
      if (readOnly) return
      step()
      doc.transact(() => {
        for (const e of deleted) cedges.delete(e.id)
      }, LOCAL_ORIGIN)
    },
    [doc, cedges, readOnly, step],
  )

  // ---- Toolbar: apply color / delete selection ----
  const setColor = useCallback(
    (color?: string) => {
      if (readOnly) return
      const nSel = nodes.filter((n) => n.selected).map((n) => n.id)
      const eSel = edges.filter((e) => e.selected).map((e) => e.id)
      step()
      doc.transact(() => {
        for (const id of nSel) {
          const cur = cnodes.get(id) as CanvasNode | undefined
          if (cur) cnodes.set(id, withColor(cur, color))
        }
        for (const id of eSel) {
          const cur = cedges.get(id) as CanvasEdge | undefined
          if (cur) cedges.set(id, withColor(cur, color))
        }
      }, LOCAL_ORIGIN)
      setNodes((nds) =>
        nds.map((n) =>
          n.selected && cnodes.has(n.id)
            ? { ...n, data: { ...toRFNode(cnodes.get(n.id) as CanvasNode).data, heldBy: (n.data as RFNodeData).heldBy } }
            : n,
        ),
      )
      setEdges((eds) =>
        eds.map((e) =>
          e.selected
            ? { ...toRFEdge(cedges.get(e.id) as CanvasEdge), selected: true }
            : e,
        ),
      )
    },
    [nodes, edges, doc, cnodes, cedges, readOnly, step],
  )

  const deleteSelected = useCallback(() => {
    if (readOnly) return
    const nSel = new Set(nodes.filter((n) => n.selected).map((n) => n.id))
    const eSel = new Set(edges.filter((e) => e.selected).map((e) => e.id))
    if (nSel.size === 0 && eSel.size === 0) return
    step()
    setNodes((nds) => nds.filter((n) => !nSel.has(n.id)))
    setEdges((eds) =>
      eds.filter(
        (e) => !eSel.has(e.id) && !nSel.has(e.source) && !nSel.has(e.target),
      ),
    )
    doc.transact(() => {
      for (const id of nSel) cnodes.delete(id)
      const drop = new Set(eSel)
      cedges.forEach((v, k) => {
        const e = v as CanvasEdge
        if (nSel.has(e.fromNode) || nSel.has(e.toNode)) drop.add(k)
      })
      for (const k of drop) cedges.delete(k)
    }, LOCAL_ORIGIN)
  }, [nodes, edges, doc, cnodes, cedges, readOnly, step])

  // Double-click on empty canvas → new text card at that position
  const onWrapperDoubleClick = (e: React.MouseEvent) => {
    if (readOnly) return
    const target = e.target as HTMLElement
    if (!target.classList.contains('react-flow__pane')) return
    const pos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    addNode(makeNode('text', pos, { text: '' }))
  }

  const selectionCount =
    nodes.filter((n) => n.selected).length + edges.filter((e) => e.selected).length

  return (
    <CanvasContext.Provider value={{ wsId, commitText, readOnly }}>
      <div
        ref={setWrapperRef}
        className="nd-canvas relative h-full w-full"
        onDoubleClick={onWrapperDoubleClick}
      >
        {!synced && (
          <div className="pointer-events-none absolute left-1/2 top-14 z-20 -translate-x-1/2 rounded-full border border-line bg-app px-3 py-1 text-xs text-sub shadow-sm">
            {t(hadCopy ? 'offline.deviceCopy' : 'canvas.connecting')}
          </div>
        )}
        {fileDropActive && !readOnly && (
          <div className="pointer-events-none absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-full border border-accent/40 bg-app px-3 py-1 text-xs text-accent shadow-sm">
            {t('canvas.dropImageHint')}
          </div>
        )}
        {(isDropOver || fileDropActive) && !readOnly && (
          <div className="pointer-events-none absolute inset-0 z-30 rounded-md ring-2 ring-inset ring-accent/40" />
        )}
        {!locked && (
          <Toolbar
            wsId={wsId}
            currentPageId={pageId}
            selectionCount={selectionCount}
            onAddText={addText}
            onAddPage={addPage}
            onAddLink={addLink}
            onSetColor={setColor}
            onDelete={deleteSelected}
          />
        )}
        <ReactFlow
          ariaLabelConfig={{
            'minimap.ariaLabel': t('canvas.a11yMinimap'),
          }}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodesDelete={onNodesDelete}
          onEdgesDelete={onEdgesDelete}
          nodesDraggable={!readOnly && !still}
          nodesConnectable={!readOnly && !still}
          colorMode={resolved}
          deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
          minZoom={0.2} // (0.5 kept a large canvas from ever fitting the window)
          fitView
          fitViewOptions={FIT_VIEW}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
          <CanvasControls still={still} onStill={readOnly ? undefined : setStill} />
          <CanvasMiniMap />
        </ReactFlow>
      </div>
    </CanvasContext.Provider>
  )
}
