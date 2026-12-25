import { useCallback, useEffect, useRef } from 'react'
import { useReadPageThreads } from '../../laterApi'
import { lastComment, type CommentThread } from '../../lib/commentThreads'
import { SeenThreads } from '../../lib/seenThreads'

/**
 * Marks threads read once their end was on the screen (docs/adr/2653-*). Put the returned ref on an element
 * after the last comment of each thread, with `data-seen-thread={threadId}`. A closed section, the panel's
 * hidden copy and a list scrolled away do not intersect, so nothing in them is read.
 */
export function useSeenThreads(pageId: string, threads: readonly CommentThread[], unread: ReadonlySet<string>) {
  const read = useReadPageThreads(pageId)
  const now = useRef({ unread, last: new Map<string, string>(), mutate: read.mutate })
  now.current = { unread, last: new Map(threads.map((t) => [t.root.threadId, lastComment(t).id])), mutate: read.mutate }

  const seen = useRef<SeenThreads | null>(null)
  const observer = useRef<IntersectionObserver | null>(null)
  const marks = useRef(new Set<HTMLElement>())

  useEffect(() => {
    const s = new SeenThreads({
      visible: () => document.visibilityState === 'visible',
      send: (list) =>
        now.current.mutate(list, {
          // not read after all: try again while it is still on the screen
          onError: () => seen.current?.update(now.current.unread, now.current.last),
        }),
    })
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) s.inSight((e.target as HTMLElement).dataset.seenThread!, e.isIntersecting && e.intersectionRatio > 0)
    })
    seen.current = s
    observer.current = io
    for (const el of marks.current) io.observe(el)
    s.update(now.current.unread, now.current.last)
    const onVisibility = () => s.visibilityChanged()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      io.disconnect()
      s.stop()
      seen.current = null
      observer.current = null
    }
  }, [pageId])

  useEffect(() => {
    seen.current?.update(now.current.unread, now.current.last)
  }, [threads, unread])

  return useCallback((el: HTMLElement | null) => {
    if (!el) return
    marks.current.add(el)
    observer.current?.observe(el)
    return () => {
      marks.current.delete(el)
      observer.current?.unobserve(el)
      seen.current?.inSight(el.dataset.seenThread!, false)
    }
  }, [])
}
