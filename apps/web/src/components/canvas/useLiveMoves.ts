import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type * as Y from 'yjs'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import type { Node } from '@xyflow/react'
import { createLiveSender, easeBox, LIVE_FIELD, readRemoteHolds, type Box, type Cards, type Holder, type RemoteHold } from './liveMoves'
import type { CanvasNode, RFNodeData } from './types'

type AwarenessLike = Parameters<typeof readRemoteHolds>[0] & {
  setLocalStateField: (field: string, value: unknown) => void
  on: (event: 'update', fn: () => void) => void
  off: (event: 'update', fn: () => void) => void
}

const docBox = (n: CanvasNode): Box => ({ x: n.x, y: n.y, width: n.width, height: n.height })
const nodeBox = (n: Node): Box => ({ x: n.position.x, y: n.position.y, width: n.width ?? 0, height: n.height ?? 0 })
const sameBox = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/** `n` drawn at `box`, held by `holder` (the same object when nothing changes). */
function paint(n: Node, box: Box, holder: Holder | undefined): Node {
  const d = n.data as RFNodeData
  const sameHolder = d.heldBy?.name === holder?.name && d.heldBy?.color === holder?.color
  if (sameHolder && sameBox(nodeBox(n), box)) return n
  return {
    ...n,
    position: { x: box.x, y: box.y },
    width: box.width,
    height: box.height,
    // over the cards it passes, as on the holder's own screen
    zIndex: holder ? 1000 : undefined,
    data: sameHolder ? d : { ...d, heldBy: holder },
  }
}

export type LiveMoves = {
  /** Cards this person holds: id → its box so far. `send()` after a change, `letGo()` after the document write. */
  held: RefObject<Map<string, Partial<Box>>>
  send: () => void
  letGo: (ids: Iterable<string>) => void
  /** Rebuild from the document: where a card is drawn now (held here, held by someone, or gliding to its place). */
  place: (fromDoc: Node, before: Node | undefined) => Node
}

/**
 * Cards moving while someone holds them (docs/adr/2710-*). Sends the ones held here through awareness; draws
 * the ones others hold on their way there, one eased step per frame, and lets every card glide to the place the
 * document gives it: after a drop, an undo, or when the holder's connection is gone.
 */
export function useLiveMoves(
  provider: HocuspocusProvider | null,
  cnodes: Y.Map<unknown>,
  setNodes: Dispatch<SetStateAction<Node[]>>,
): LiveMoves {
  const held = useRef(new Map<string, Partial<Box>>())
  /** Boxes drawn away from the document's (or held by someone else). */
  const shown = useRef(new Map<string, Box>())
  const remote = useRef(new Map<string, RemoteHold>())
  const raf = useRef(0)
  const lastFrame = useRef(0)

  const cards = useMemo<Cards>(
    () => ({
      ids: () => [...cnodes.keys()],
      box: (id) => {
        const n = cnodes.get(id) as CanvasNode | undefined
        return n && docBox(n)
      },
    }),
    [cnodes],
  )

  const kick = useCallback(() => {
    if (raf.current) return
    const frame = (now: number) => {
      raf.current = 0
      const dt = lastFrame.current ? Math.min(100, now - lastFrame.current) : 16
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const patch = new Map<string, { box: Box; holder?: Holder }>()
      let moving = false
      for (const id of new Set([...shown.current.keys(), ...remote.current.keys()])) {
        const doc = cards.box(id)
        // held here: this hand wins on this screen
        if (!doc || held.current.has(id)) {
          shown.current.delete(id)
          continue
        }
        const hold = remote.current.get(id)
        const to = { ...doc, ...hold?.box }
        const step = still ? { box: to, arrived: true } : easeBox(shown.current.get(id) ?? doc, to, dt)
        if (step.arrived && !hold) shown.current.delete(id)
        else shown.current.set(id, step.box)
        if (!step.arrived) moving = true
        patch.set(id, { box: step.box, holder: hold?.holder })
      }
      if (patch.size > 0) {
        setNodes((nds) =>
          nds.map((n) => {
            const p = patch.get(n.id)
            return p ? paint(n, p.box, p.holder) : n
          }),
        )
      }
      lastFrame.current = moving ? now : 0
      if (moving) raf.current = requestAnimationFrame(frame)
    }
    raf.current = requestAnimationFrame(frame)
  }, [cards, setNodes])

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current)
      raf.current = 0
    },
    [],
  )

  // what the others hold ('update', not 'change': a repeated state is the sign that the hand is still there)
  useEffect(() => {
    const awareness = provider?.awareness as AwarenessLike | null | undefined
    if (!awareness) return
    let check: number | undefined
    const read = () => {
      window.clearTimeout(check)
      const next = readRemoteHolds(awareness, cards)
      if (next.size === 0 && remote.current.size === 0) return
      // let go (or gone): still in `shown`, so it glides from where it is drawn to where the document has it
      remote.current = next
      kick()
      if (next.size > 0) check = window.setTimeout(read, 1_000)
    }
    awareness.on('update', read)
    read()
    return () => {
      window.clearTimeout(check)
      awareness.off('update', read)
      remote.current = new Map()
    }
  }, [provider, cards, kick])

  const sender = useMemo(() => {
    const awareness = provider?.awareness as AwarenessLike | null | undefined
    return createLiveSender((state) => awareness?.setLocalStateField(LIVE_FIELD, state), cards)
  }, [provider, cards])
  useEffect(() => () => sender.stop(), [sender])

  return useMemo<LiveMoves>(
    () => ({
      held,
      send: () => sender.push(held.current),
      letGo: (ids) => {
        for (const id of ids) held.current.delete(id)
        if (held.current.size === 0) sender.stop()
        else sender.push(held.current)
        if (remote.current.size > 0) kick()
      },
      place: (fromDoc, before) => {
        const box = nodeBox(fromDoc)
        const mine = held.current.get(fromDoc.id)
        if (mine) return paint(fromDoc, { ...box, ...mine }, undefined)
        if (!before) return fromDoc
        const from = shown.current.get(fromDoc.id) ?? nodeBox(before)
        if (sameBox(from, box) && !remote.current.has(fromDoc.id)) return fromDoc
        shown.current.set(fromDoc.id, from)
        kick()
        return paint(fromDoc, from, remote.current.get(fromDoc.id)?.holder)
      },
    }),
    [sender, kick],
  )
}
