import { Fragment, memo, useMemo } from 'react'
import { useNavigate } from 'react-router'
import { parseComment, type CommentInline } from '../../lib/commentMarkup'
import { internalLinkClick } from '../../lib/internalLinks'

function Pieces({ list }: { list: CommentInline[] }) {
  return list.map((p, i) => {
    switch (p.t) {
      case 'text':
        return <Fragment key={i}>{p.text}</Fragment>
      case 'bold':
        return (
          <strong key={i} className="font-semibold text-ink">
            <Pieces list={p.children} />
          </strong>
        )
      case 'code':
        return (
          <code key={i} className="rounded bg-hover px-1 py-px font-mono text-[0.92em] text-ink">
            {p.text}
          </code>
        )
      case 'link':
        return (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline underline-offset-2">
            {p.text}
          </a>
        )
    }
  })
}

/** A comment's text with its links, bold and code drawn (docs/adr/2650-*). Everything is a React text node or element. */
export const CommentBody = memo(function CommentBody({ body, className = 'text-xs' }: { body: string; className?: string }) {
  const navigate = useNavigate()
  const blocks = useMemo(() => parseComment(body), [body])
  return (
    // a plain click on a link to a page here moves in the app, as in a page body
    <div className={`flex min-w-0 flex-col gap-1 text-ink/90 ${className}`} onClick={(e) => internalLinkClick(e, navigate)} data-testid="comment-body">
      {blocks.map((b, i) =>
        b.t === 'code' ? (
          <pre key={i} tabIndex={0} className="overflow-x-auto rounded-md bg-hover px-2 py-1.5 font-mono text-xs text-ink">
            <code>{b.text}</code>
          </pre>
        ) : (
          <p key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            <Pieces list={b.children} />
          </p>
        ),
      )}
    </div>
  )
})
