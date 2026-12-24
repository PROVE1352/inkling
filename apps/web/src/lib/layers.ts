// The menus and dialogs open right now, oldest first: Escape goes to the last one only (lib/useDismiss.ts).
export type Layer = { close: () => void }
const layers: Layer[] = []

/** Adds a layer on top; returns its removal. */
export function pushLayer(layer: Layer): () => void {
  layers.push(layer)
  return () => {
    const at = layers.indexOf(layer)
    if (at >= 0) layers.splice(at, 1)
  }
}

export function isTopLayer(layer: Layer): boolean {
  return layers[layers.length - 1] === layer
}
