import { useLayoutEffect, useRef, type ReactNode } from 'react'

/**
 * The facts of a quiet line over the text ("Locked · Editable by … · Read only"), wrapping between them. A dot stands
 * between two facts of one line, never at the start of the next: there it is hidden and the fact moves into its place.
 * That is drawn only. The layout, and with it the height that handwriting is stored under (lib/pageHead.ts), is the
 * same as with the dot.
 */
export function NoteParts({ parts }: { parts: { key: string; text: ReactNode; dot?: boolean; className?: string }[] }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const line = ref.current?.parentElement
    if (!line) return
    const mark = () => {
      let top: number | null = null
      for (const el of line.children as HTMLCollectionOf<HTMLElement>) {
        if (el === ref.current) continue
        const dot = el.querySelector<HTMLElement>('[data-dot]')
        if (dot) {
          const first = top === null || el.offsetTop > top + 4
          dot.style.visibility = first ? 'hidden' : ''
          el.style.transform = first ? `translateX(${-dot.getBoundingClientRect().width}px)` : ''
        }
        top = el.offsetTop
      }
    }
    mark()
    const ro = new ResizeObserver(mark)
    ro.observe(line)
    return () => ro.disconnect()
  })
  return (
    <>
      {parts.map((p) => (
        <span key={p.key} className={p.className}>
          {p.dot && (
            <span data-dot aria-hidden>
              {'· '}
            </span>
          )}
          {p.text}
        </span>
      ))}
      <span ref={ref} hidden />
    </>
  )
}
