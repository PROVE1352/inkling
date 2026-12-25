import { useId, useRef, useState } from 'react'
import { useParams } from 'react-router'
import type { MemberDTO, WorkspaceConnectionDTO } from '@inkling/shared'
import { connectionLabel, useAgentConnections } from '../../teamAgentsApi'
import { statusByUser, statusLabel } from '../../memberStatusApi'
import { isMod } from '../../lib/platform'
import { loadCommentDraft, saveCommentDraft } from '../../lib/commentDrafts'
import { ApiError } from '../../api'
import { useT } from '../../i18n'

// Comment input — with @mention autocomplete.
// Detects an `@token` right before the caret and shows member candidates; picking one inserts
// `@name ` and records the userId. On submit only mentions whose `@name` is still in the body are
// sent as mentionUserIds.
// The text leaves the box only when it was sent (docs/adr/2651-*): a refused or failed send keeps it with the
// reason, and with a `draftKey` it also outlives the box itself (lib/commentDrafts.ts).
export function CommentComposer({
  members,
  placeholder,
  submitLabel,
  autoFocus,
  initialValue,
  draftKey,
  onSubmit,
  onCancel,
  onEscape,
}: {
  members: MemberDTO[]
  placeholder: string
  submitLabel: string
  autoFocus?: boolean
  initialValue?: string
  /** Where an unsent text is kept (person and place). */
  draftKey?: string
  /** mentionConnections: members' agent connections the comment is handed to (docs/adr/1863-*). Settles when it was sent or not. */
  onSubmit: (body: string, mentionUserIds: string[], mentionConnections: string[]) => Promise<unknown>
  /** The Cancel button: gives the text up. */
  onCancel?: () => void
  /** Esc: closes the box; the draft stays. Without it Esc cancels. */
  onEscape?: () => void
}) {
  const t = useT()
  const [draft] = useState(() => (draftKey ? loadCommentDraft(draftKey) : null))
  const [value, setText] = useState(draft?.text ?? initialValue ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // userId → name token at insertion time. Only those still in the body are sent.
  const mentionsRef = useRef<Map<string, string>>(new Map(draft?.mentions))
  // agent ref → "@Bob · Claude Code" label at insertion time (docs/adr/1863-*)
  const agentsRef = useRef<Map<string, string>>(new Map(draft?.agents))
  const { wsId } = useParams()
  const connections = useAgentConnections(wsId)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [query, setQuery] = useState<{ text: string; at: number; caret: number } | null>(
    null,
  )

  const setValue = (text: string) => {
    setText(text)
    if (draftKey) saveCommentDraft(draftKey, { text, mentions: [...mentionsRef.current], agents: [...agentsRef.current] })
  }
  // the marked row of the @ list; the list starts at the top with every new query
  const [picked, setPicked] = useState(0)
  const listId = useId()

  const detect = (val: string, caret: number) => {
    const upto = val.slice(0, caret)
    setPicked(0)
    const m = /(?:^|\s)@([^\s@]*)$/.exec(upto)
    if (m) {
      setQuery({ text: m[1], at: caret - m[1].length - 1, caret })
    } else {
      setQuery(null)
    }
  }

  const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setValue(e.target.value)
    detect(e.target.value, e.target.selectionStart ?? e.target.value.length)
  }

  const pickMember = (m: MemberDTO) => {
    if (!query) return
    const before = value.slice(0, query.at)
    const after = value.slice(query.caret)
    const next = `${before}@${m.name} ${after}`
    mentionsRef.current.set(m.id, m.name)
    setValue(next)
    setQuery(null)
    // Put the caret after the insertion
    const pos = before.length + m.name.length + 2
    requestAnimationFrame(() => {
      taRef.current?.focus()
      taRef.current?.setSelectionRange(pos, pos)
    })
  }

  const pickAgent = (c: WorkspaceConnectionDTO) => {
    if (!query) return
    const label = connectionLabel(c)
    const before = value.slice(0, query.at)
    const after = value.slice(query.caret)
    agentsRef.current.set(c.ref, label)
    setValue(`${before}@${label} ${after}`)
    setQuery(null)
    const pos = before.length + label.length + 2
    requestAnimationFrame(() => {
      taRef.current?.focus()
      taRef.current?.setSelectionRange(pos, pos)
    })
  }

  const submit = () => {
    const body = value.trim()
    if (!body || busy) return
    const ids: string[] = []
    mentionsRef.current.forEach((name, id) => {
      if (body.includes(`@${name}`)) ids.push(id)
    })
    const refs: string[] = []
    agentsRef.current.forEach((label, ref) => {
      if (body.includes(`@${label}`)) refs.push(ref)
    })
    setQuery(null)
    setError(null)
    setBusy(true)
    onSubmit(body, ids, refs).then(
      () => {
        // here and not in an effect: the box may be gone by now, its draft must go too
        if (draftKey) saveCommentDraft(draftKey, null)
        mentionsRef.current.clear()
        agentsRef.current.clear()
        setText('')
        setBusy(false)
      },
      (e: unknown) => {
        setBusy(false)
        setError(t('comments.notSent', { reason: e instanceof ApiError ? e.message : '' }).trim())
      },
    )
  }

  const cancel = () => {
    if (draftKey) saveCommentDraft(draftKey, null)
    onCancel?.()
  }

  const suggestions =
    query === null
      ? []
      : members
          .filter((m) => {
            const q = query.text.toLowerCase()
            return (
              !q ||
              m.name.toLowerCase().includes(q) ||
              m.email.toLowerCase().includes(q)
            )
          })
          .slice(0, 6)
  // a status in force shows next to the person and their agents (docs/adr/1846-*, 1870-*)
  const statuses = statusByUser(members)
  const agentSuggestions =
    query === null
      ? []
      : (connections.data ?? [])
          .filter((c) => !query.text || connectionLabel(c).toLowerCase().includes(query.text.toLowerCase()))
          .slice(0, 4)

  // one list: people first, then agents
  const options = [...suggestions.map((m) => () => pickMember(m)), ...agentSuggestions.map((c) => () => pickAgent(c))]
  const at = Math.min(picked, options.length - 1)
  const optionProps = (i: number) => ({
    id: `${listId}-${i}`,
    role: 'option' as const,
    'aria-selected': i === at,
    tabIndex: -1,
    onMouseMove: () => setPicked(i),
    onMouseDown: (e: React.MouseEvent) => {
      e.preventDefault()
      options[i]()
    },
    className: `nd-menu-row flex w-full flex-col py-1 text-left ${i === at ? 'bg-hover' : ''}`,
  })

  return (
    <div className="relative flex flex-col gap-1.5">
      <textarea
        ref={taRef}
        value={value}
        autoFocus={autoFocus}
        onChange={onChange}
        readOnly={busy}
        aria-label={placeholder}
        aria-controls={options.length > 0 ? listId : undefined}
        aria-activedescendant={options.length > 0 ? `${listId}-${at}` : undefined}
        onKeyDown={(e) => {
          // keys that finish a Korean, Japanese or Chinese syllable are the input method's
          if (e.nativeEvent.isComposing && !isMod(e)) return
          if (e.key === 'Escape') {
            // the box around this one (a row of the Threads view) keeps still
            e.preventDefault()
            if (query) setQuery(null)
            else if (onEscape) onEscape()
            else cancel()
          } else if (options.length > 0 && !isMod(e) && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            setPicked((at + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
          } else if (options.length > 0 && !isMod(e) && !e.shiftKey && (e.key === 'Enter' || e.key === 'Tab')) {
            e.preventDefault()
            options[at]()
          } else if (e.key === 'Enter' && isMod(e)) {
            e.preventDefault()
            submit()
          }
        }}
        placeholder={placeholder}
        rows={2}
        className="w-full resize-y rounded border border-line bg-transparent px-2 py-1.5 text-xs text-ink placeholder:text-sub focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent read-only:opacity-60"
      />

      {options.length > 0 && (
        <div id={listId} role="listbox" className="nd-pop nd-menu absolute left-0 right-0 top-full z-30 mt-0.5 origin-top overflow-hidden">
          {suggestions.map((m, i) => (
            <button
              key={m.id}
              type="button"
              {...optionProps(i)}
            >
              <span className="truncate text-xs text-ink">{m.name}</span>
              <span className="truncate text-xs text-sub">{statuses.has(m.id) ? `${statusLabel(statuses.get(m.id)!)} · ${m.email}` : m.email}</span>
            </button>
          ))}
          {agentSuggestions.map((c, i) => (
            <button
              key={c.key}
              type="button"
              {...optionProps(suggestions.length + i)}
            >
              <span className="truncate text-xs text-ink">{connectionLabel(c)}</span>
              <span className="truncate text-xs text-sub">
                {statuses.has(c.userId) ? `${statusLabel(statuses.get(c.userId)!)} · ${t('teamAgents.connectionSub')}` : t('teamAgents.connectionSub')}
              </span>
            </button>
          ))}
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center justify-end gap-1.5">
        {onCancel && (
          <button
            type="button"
            onClick={cancel}
            className="nd-tap rounded px-2 py-1 text-xs text-sub hover:bg-hover hover:text-ink"
          >
            {t('common.cancel')}
          </button>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={!value.trim() || busy}
          className="nd-tap rounded bg-accent px-2.5 py-1 text-xs font-medium text-white transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
        >
          {submitLabel}
        </button>
      </div>
    </div>
  )
}
