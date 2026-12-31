import type { Connection, Document, Hocuspocus } from '@hocuspocus/server'

/**
 * One document in memory per page. Hocuspocus 2.15.3 takes a document out of memory by its name, some time
 * after it was asked to (our hook stores the page in between), and does not look again. Two people could then have two
 * documents of one page: they did not see each other, and each store wrote over the other's text.
 *
 *  - A second request to unload the same document ended after the page had been opened again, and removed the new
 *    document. So a document that is not the one in the map is left alone, and requests for the same one share a run.
 *  - Someone who opened the page in the last steps of an unload got the document that was being removed, and
 *    nothing they typed was stored. So it counts as in use from the moment it is asked for.
 *  - Someone who opened the page right after its load had failed got the empty document of that load. So that one
 *    leaves first, and the page is loaded again.
 */
export function keepOneDocument(h: Hocuspocus): void {
  const unload = h.unloadDocument.bind(h)
  const unloading = new Map<Document, Promise<unknown>>()
  h.unloadDocument = (document) => {
    if (h.documents.get(document.name) !== document) return Promise.resolve()
    let run = unloading.get(document)
    if (!run) {
      run = unload(document).finally(() => unloading.delete(document))
      unloading.set(document, run)
    }
    return run
  }

  const create = h.createDocument.bind(h)
  h.createDocument = async (...args) => {
    const name = args[0]
    let here = h.documents.get(name)
    while (here?.isLoading && !h.loadingDocuments.has(name)) {
      await h.unloadDocument(here).catch((err: unknown) => console.error('[inkling] unload failed', name, err))
      if (h.documents.get(name) === here) h.documents.delete(name)
      here = h.documents.get(name)
    }
    // one that is still loading has nobody to leave it
    if (!here || h.loadingDocuments.has(name)) return create(...args)
    const doc = here
    doc.addDirectConnection()
    // whoever asked connects as soon as this resolves, before the next turn
    setImmediate(() => {
      doc.removeDirectConnection()
      if (doc.getConnectionsCount() > 0) return
      // whoever left meanwhile was not the last one: what Hocuspocus does when the last one leaves
      const store = `onStoreDocument-${doc.name}`
      const left = h.debouncer.isDebounced(store) ? (h.debouncer.executeNow(store) as Promise<unknown>) : h.unloadDocument(doc)
      left.catch((err: unknown) => console.error('[inkling] unload failed', doc.name, err))
    })
    return create(...args)
  }
}

/** Hocuspocus's ConnectionTimeout */
const NO_PONG = 4408

/**
 * A line that does not answer ends for every page on it (docs/adr/3045-*). Each page of a browser's one socket has a ping of its own,
 * and Hocuspocus lets go only of the page whose ping stayed unanswered; the socket is closed with the last one. When the line
 * came back in between, that page was gone here while the browser took it for connected: nothing typed there was
 * taken, and nothing of others arrived, until the socket ended for another reason. The browser is told by the end of the socket.
 */
export function endSilentLines(h: Hocuspocus): void {
  h.configuration.extensions.push({
    async connected({ connectionInstance }: { connectionInstance: Connection }) {
      connectionInstance.onClose((_document, event) => {
        if (event?.code === NO_PONG) connectionInstance.webSocket.close(event.code, event.reason)
      })
    },
  })
}
