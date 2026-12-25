// Fetching a new build quickly (docs/adr/2680-*). A new service worker downloads its precache one file
// after another: 116 small files took 7.6 s against 1.2 s with eight at a time, measured over a home line.
// The page therefore fetches the files the new worker is going to ask for first, several at once, into
// the browser's HTTP cache (they are content-hashed and immutable), and the worker finds them there.

const PARALLEL = 8

/** Content-hashed files in a generated sw.js that a worker takes from the HTTP cache (`revision:null`). */
export function hashedPrecacheUrls(sw: string): string[] {
  const out = new Set<string>()
  for (const m of sw.matchAll(/\{([^{}]*)\}/g)) {
    const url = /["']?url["']?:\s*"(assets\/[^"]+)"/.exec(m[1])?.[1]
    if (url && /["']?revision["']?:\s*null/.test(m[1])) out.add('/' + url)
  }
  return [...out]
}

/** Run `job` over `items`, `limit` at a time. A failed one does not stop the others. */
export async function inParallel<T>(items: readonly T[], limit: number, job: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0
  const lane = async () => {
    while (next < items.length) {
      const item = items[next++]
      try {
        await job(item)
      } catch {
        // the worker asks for it again
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
}

/** Fetch what the newest sw.js lists and no cache has yet. Never throws. */
export async function warmPrecache(): Promise<void> {
  try {
    const res = await fetch('/sw.js', { cache: 'no-store', credentials: 'same-origin' })
    if (!res.ok) return
    const urls = hashedPrecacheUrls(await res.text())
    const missing: string[] = []
    await inParallel(urls, 16, async (u) => {
      if (!(await caches.match(u))) missing.push(u)
    })
    await inParallel(missing, PARALLEL, async (u) => {
      // read to the end: a response that is dropped half way is not kept in the HTTP cache
      await (await fetch(u, { credentials: 'same-origin', priority: 'low' } as RequestInit)).arrayBuffer()
    })
  } catch {
    // offline, or no Cache Storage: the worker downloads by itself, only slower
  }
}
