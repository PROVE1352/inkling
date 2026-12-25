// The new-database start screen (docs/adr/2671-*): pick a use, type column names or paste a sheet, see the table,
// create it. Nothing exists before "Create this table" or "Start with an empty table", so closing the screen
// leaves nothing. Opened through lib/newDatabase.ts; NewDatabaseHost.tsx loads it on first use.
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { CollectionField, MemberDTO, PageMetaDTO } from '@inkling/shared'
import { IMPORT_MAX_COLS, votedPropKey, votersPropKey } from '@inkling/shared'
import { api, qk, useCreatePage, useMembers } from '../../api'
import { getLocale, useT } from '../../i18n'
import { copyText } from '../../lib/clipboard'
import { removeForGood } from '../../lib/collectionApi'
import { makeDatabase, RowsNotAdded } from '../../lib/makeDatabase'
import { closeNewDatabase, type NewDatabaseRequest } from '../../lib/newDatabase'
import { OPTION_BADGE_CLASS } from '../../lib/optionColors'
import { PASTE_MAX_ROWS, planStart, readStartText, START_TYPES, type StartColumn, type StartProblem, type StartTable, type StartType } from '../../lib/startTable'
import { START_USES, startUseTable, startUseViews } from '../../lib/startUses'
import { toast } from '../../lib/toast'
import { useDismiss } from '../../lib/useDismiss'
import { useOnboarding } from '../../onboarding/api'
import { FieldValue } from '../collection/cells/FieldValue'
import { VoteCell } from '../collection/cells/VoteCell'
import { ImportModal } from '../collection/ImportModal'
import { FIELD_TYPE_LABEL, S, VIEW_TYPE_LABEL } from '../collection/strings'
import { XIcon } from '../Icons'
import { Spinner } from '../Spinner'

const PREVIEW_ROWS = 20

const plainButton =
  'inline-flex h-11 items-center justify-center rounded-lg border border-line px-4 text-sm text-ink hover:bg-hover disabled:opacity-60'
const smallButton =
  'inline-flex h-9 items-center rounded-lg border border-line px-3 text-[13px] text-sub hover:bg-hover hover:text-ink disabled:opacity-60 pointer-coarse:h-11'

/** "Ava, Noah" as the votes of a use's example row: the first of them is me. */
const exampleNames = (raw: string) => raw.split(',').map((s) => s.trim()).filter(Boolean)
const exampleVotes = (id: string, raw: string): Record<string, unknown> => {
  const names = exampleNames(raw)
  return { [id]: names.length, [votersPropKey(id)]: names, ...(names.length ? { [votedPropKey(id)]: true } : {}) }
}
const exampleMembers = (raw: string): MemberDTO[] => exampleNames(raw).map((name) => ({ id: name, name, email: '', role: 'member' }))

/** One cell of the preview: what the database will hold, drawn as the table draws it. A use's examples are drawn as written. */
function Cell({ field, value, raw, example }: { field: CollectionField | null; value: unknown; raw: string; example: boolean }) {
  if (!field) return <span className="font-semibold">{raw}</span>
  if (field.type === 'checkbox') return <FieldValue field={field} value={value} />
  if (field.type === 'select') {
    const o = field.options?.find((x) => x.id === value)
    return o ? <span className={`inline-block rounded px-2 py-0.5 text-[13px] ${OPTION_BADGE_CLASS[o.color]}`}>{o.name}</span> : null
  }
  if (field.type === 'votes') return <VoteCell field={field} props={exampleVotes(field.id, raw)} members={exampleMembers(raw)} place="line" />
  if (field.type === 'url') return <span className="text-accent">{raw}</span>
  if (field.type === 'number') return <span className="block text-right tabular-nums">{example ? raw : String(value ?? '')}</span>
  return <>{example ? raw : field.type === 'date' ? String(value ?? '') : raw}</>
}

export default function StartScreen({ request, leaving }: { request: NewDatabaseRequest; leaving: boolean }) {
  const { wsId, parentId, scope } = request
  const t = useT()
  const locale = getLocale()
  const korean = locale === 'ko'
  const navigate = useNavigate()
  const qc = useQueryClient()
  const createPage = useCreatePage(wsId)
  const members = useMembers(wsId)
  const agentConnected = useOnboarding()?.agentConnected

  const [picked, setPicked] = useState(START_USES[0].id)
  const [text, setText] = useState('')
  const [header, setHeader] = useState<boolean | undefined>(undefined)
  const [types, setTypes] = useState<Record<number, StartType>>({})
  const [aiOpen, setAiOpen] = useState(false)
  const [ask, setAsk] = useState('')
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState<{ file: File | null } | null>(null)

  const boxRef = useRef<HTMLDivElement>(null)
  const ids = useId()
  // where the keyboard was: it goes back there when the screen closes without a new page
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)))

  const close = () => {
    if (busy) return
    closeNewDatabase()
    if (request.onCancel) request.onCancel()
    else if (opener?.isConnected) opener.focus({ preventScroll: true })
  }
  useDismiss(boxRef, !leaving, close, false)
  useEffect(() => {
    boxRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true })
  }, [])
  // rows still going in: leaving the tab now would leave half a table
  useEffect(() => {
    if (!busy) return
    const stay = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', stay)
    return () => window.removeEventListener('beforeunload', stay)
  }, [busy])

  const use = START_USES.find((u) => u.id === picked) ?? START_USES[0]
  // a long paste is read once the text box has drawn it
  const settled = useDeferredValue(text)
  const pasted = useMemo(
    () => readStartText(settled, { header, korean, titleName: t('newDb.nameCol'), columnName: S.importColumnN }),
    [settled, header, korean, t],
  )
  const table: StartTable = useMemo(() => {
    const base = pasted ?? startUseTable(use, locale)
    return { ...base, columns: base.columns.map((c, i): StartColumn => (i > 0 && types[i] ? { ...c, type: types[i] } : c)) }
  }, [pasted, use, locale, types])
  // What will be made. A use's rows are examples: they are drawn below and never part of the plan.
  const person = useMemo(() => {
    const found = new Map<string, string | null>()
    // two members with one name: nobody, rather than the wrong one
    for (const m of members.data ?? []) found.set(m.name.toLowerCase(), found.has(m.name.toLowerCase()) ? null : m.id)
    for (const m of members.data ?? []) if (m.email) found.set(m.email.toLowerCase(), m.id)
    return (name: string) => found.get(name.toLowerCase()) ?? null
  }, [members.data])
  const plan = useMemo(() => planStart(table.kind === 'use' ? { ...table, rows: [] } : table, { korean, person }), [table, korean, person])
  const shown = useMemo(() => {
    if (table.kind === 'use') return planStart(table, { korean, person: (n) => n })
    return plan
  }, [table, korean, plan])
  const problem = plan.problems[0]

  const reset = () => {
    setHeader(undefined)
    setTypes({})
    setError(null)
  }
  const changeText = (v: string) => {
    setText(v)
    reset()
  }
  const pickUse = (id: typeof picked) => {
    setPicked(id)
    changeText('')
  }

  const describe = (p: StartProblem): string => {
    if (p.why === 'rows') return t('newDb.tooManyRows', { max: PASTE_MAX_ROWS.toLocaleString(locale) })
    if (p.why === 'columns') return t('newDb.tooManyColumns', { max: IMPORT_MAX_COLS })
    const { name, type } = table.columns[p.column]
    if (p.why === 'options') return t('newDb.tooManyOptions', { name })
    if (p.why === 'long') return t('newDb.tooLong', { name, row: p.row, max: p.max.toLocaleString(locale) })
    const value = p.value.length > 40 ? `${p.value.slice(0, 40)}…` : p.value
    return type === 'person'
      ? t('newDb.notMember', { name, count: p.count, row: p.row, value })
      : t('newDb.misfit', { name, count: p.count, row: p.row, value, type: FIELD_TYPE_LABEL[type] })
  }

  const finish = (page: PageMetaDTO) => {
    closeNewDatabase()
    if (request.onCreated) request.onCreated(page)
    else navigate(`/w/${wsId}/p/${page.id}`)
  }

  const make = async (title: string, fields: CollectionField[], rows: typeof plan.rows, views?: ReturnType<typeof startUseViews>) => {
    if (busy) return
    setError(null)
    setBusy(t('newDb.making'))
    try {
      const page = await makeDatabase(
        { workspaceId: wsId, title, fields, ...(views?.length ? { views } : {}), ...(parentId ? { parentId } : scope ? { scope } : {}) },
        rows,
        {
          createPage: (input) => createPage.mutateAsync(input),
          addRows: (id, part, key) => api(`/api/pages/${id}/collection/rows/many`, { method: 'POST', body: JSON.stringify({ rows: part, template: null, key }) }),
          removePage: removeForGood,
        },
        (done, total) => setBusy(t('newDb.makingRows', { done, total })),
      )
      if (rows.length) {
        void qc.invalidateQueries({ queryKey: qk.collection(page.id) })
        void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
      }
      finish(page)
    } catch (err) {
      const reason = err instanceof Error && err.message ? err.message : t('newDb.failed')
      setError(
        err instanceof RowsNotAdded
          ? err.left
            ? t('newDb.rowsFailedLeft', { reason, title: err.left.title })
            : t('newDb.rowsFailed', { reason })
          : reason,
      )
      void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
    } finally {
      setBusy(null)
    }
  }
  const makeTable = () => {
    if (problem || settled !== text) return
    if (table.kind === 'use') void make(use.text[locale].name, plan.fields, [], startUseViews(use, plan.fields, (v) => VIEW_TYPE_LABEL[v]))
    else void make(t('newDb.untitled'), plan.fields, plan.rows)
  }
  const makeBlank = () => {
    const blank: StartTable = { kind: 'names', header: null, rows: [], columns: [{ name: t('newDb.nameCol'), type: 'text' }, { name: t('newDb.memoCol'), type: 'text' }] }
    void make(t('newDb.untitled'), planStart(blank, { person }).fields, [])
  }

  const prompt = t('newDb.prompt', { want: ask.trim() || t('newDb.askPlaceholder') })
  const copy = () => void copyText(prompt).then((ok) => setCopied(ok ? 'yes' : 'no'))

  const openFile = (files: FileList | null | undefined): boolean => {
    const file = files?.[0]
    if (!file || busy) return false
    setImporting({ file })
    return true
  }

  const note =
    table.kind === 'use'
      ? t('newDb.noteUse')
      : table.kind === 'names'
        ? t('newDb.noteNames')
        : table.tooMany
          ? ''
          : t(table.kind === 'items' ? 'newDb.noteItems' : 'newDb.noteSheet', { count: table.rows.length })
  const rows = table.rows.length ? table.rows.slice(0, PREVIEW_ROWS) : [[], []]

  // Tab stays in the screen
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || importing) return
    const box = boxRef.current
    const all = [...(box?.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex="0"]') ?? [])].filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null)
    const edge = e.shiftKey ? all[0] : all[all.length - 1]
    if (!all.length || (document.activeElement !== edge && box?.contains(document.activeElement) && document.activeElement !== box)) return
    e.preventDefault()
    ;(e.shiftKey ? all[all.length - 1] : all[0]).focus()
  }

  return createPortal(
    <>
      <div
        className={`nd-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 sm:p-4 ${leaving ? 'nd-out' : ''}`}
        onMouseDown={(e) => {
          // a press beside the screen closes it, unless something was typed or pasted
          if (e.target === e.currentTarget && !text.trim() && !ask.trim()) close()
        }}
      >
        <div
          ref={boxRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${ids}-title`}
          tabIndex={-1}
          data-testid="new-database"
          onKeyDown={trapTab}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            if (e.dataTransfer.files.length) e.preventDefault()
            openFile(e.dataTransfer.files)
          }}
          className={`nd-dialog flex h-full w-full max-w-[920px] flex-col gap-7 overflow-y-auto bg-app px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1.25rem+env(safe-area-inset-top))] text-ink shadow-2xl outline-none sm:h-auto sm:max-h-full sm:rounded-xl sm:border sm:border-line sm:p-8 ${leaving ? 'nd-out' : ''}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 id={`${ids}-title`} className="min-w-0 text-[26px] font-bold leading-tight tracking-tight sm:text-[32px]">
              {t('newDb.title')}
            </h1>
            <div className="flex items-center gap-2 max-sm:w-full">
              <button type="button" onClick={makeBlank} disabled={!!busy} className={`${plainButton} max-sm:flex-1`}>
                {t('newDb.blank')}
              </button>
              <button
                type="button"
                onClick={close}
                disabled={!!busy}
                aria-label={t('common.close')}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-sub hover:bg-hover hover:text-ink disabled:opacity-60"
              >
                <XIcon size={18} />
              </button>
            </div>
          </div>

          <div role="group" aria-label={t('newDb.uses')} className="grid grid-cols-2 gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(130px,1fr))]">
            {START_USES.map((u) => {
              const on = !pasted && u.id === use.id
              return (
                <button
                  key={u.id}
                  type="button"
                  aria-pressed={on}
                  disabled={!!busy}
                  onClick={() => pickUse(u.id)}
                  className={`flex min-h-[72px] flex-col gap-1 rounded-lg border px-3.5 py-3 text-left ${
                    on ? 'border-accent bg-accent-soft' : 'border-line bg-side hover:bg-hover'
                  }`}
                >
                  <span className="text-[15px] font-semibold">{u.text[locale].name}</span>
                  <span className="text-xs leading-snug text-sub">{u.text[locale].hint}</span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-col gap-2.5">
            <label htmlFor={`${ids}-paste`} className="text-[15px] font-semibold">
              {t('newDb.paste')}
            </label>
            <textarea
              id={`${ids}-paste`}
              rows={3}
              value={text}
              disabled={!!busy}
              onChange={(e) => changeText(e.target.value)}
              onPaste={(e) => {
                // a file copied in the file manager; a copied sheet brings its text (and a picture of itself)
                if (!e.clipboardData.types.includes('text/plain') && openFile(e.clipboardData.files)) e.preventDefault()
              }}
              placeholder={t('newDb.pastePlaceholder')}
              spellCheck={false}
              className="min-h-24 w-full shrink-0 resize-y rounded-lg border border-line bg-side px-3.5 py-3 text-base leading-relaxed text-ink outline-none placeholder:text-sub focus-visible:border-accent sm:text-sm"
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!!busy} onClick={() => changeText(t('newDb.sampleSheet'))} className={smallButton}>
                {t('newDb.trySheet')}
              </button>
              <button type="button" disabled={!!busy} onClick={() => changeText(t('newDb.sampleNames'))} className={smallButton}>
                {t('newDb.tryNames')}
              </button>
              <button type="button" disabled={!!busy} onClick={() => setImporting({ file: null })} className={smallButton}>
                {t('collection.importFile')}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-[15px] font-semibold">{t('newDb.preview')}</h2>
              <span aria-live="polite" className="text-[13px] text-sub">
                {note}
              </span>
              {pasted && table.header !== null && (
                <label className="ml-auto inline-flex items-center gap-2 text-[13px] text-ink pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    checked={table.header}
                    disabled={!!busy}
                    onChange={(e) => {
                      setHeader(e.target.checked)
                      setTypes({})
                    }}
                    className="h-4 w-4 accent-accent"
                  />
                  {t('newDb.header')}
                </label>
              )}
            </div>
            <div className="max-h-[420px] shrink-0 overflow-auto rounded-[10px] border border-line" tabIndex={0} role="region" aria-label={t('newDb.preview')}>
              <table className="w-full border-separate border-spacing-0 text-sm" style={{ minWidth: Math.max(table.columns.length * 150, 320) }}>
                <thead>
                  <tr>
                    {table.columns.map((c, i) => (
                      <th key={i} scope="col" className="border-b border-r border-line bg-side px-3 py-2 text-left font-semibold last:border-r-0">
                        <div className="flex min-h-[30px] items-center justify-between gap-2">
                          <span className="whitespace-nowrap">{c.name}</span>
                          {i > 0 && (
                            <select
                              aria-label={t('newDb.colType', { name: c.name })}
                              value={c.type}
                              disabled={!!busy}
                              onChange={(e) => {
                                setTypes((v) => ({ ...v, [i]: e.target.value as StartType }))
                                setError(null)
                              }}
                              className="rounded-md border border-line bg-accent-soft px-2 py-1.5 text-xs font-normal text-ink pointer-coarse:py-3"
                            >
                              {START_TYPES.map((type) => (
                                <option key={type} value={type}>
                                  {FIELD_TYPE_LABEL[type]}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, ri) => (
                    <tr key={ri} className="group">
                      {table.columns.map((c, i) => {
                        const field = i ? shown.fields[i - 1] : null
                        const raw = r[i] ?? ''
                        const value = field && shown.rows[ri]?.props[field.id]
                        // a value the type cannot hold is shown as it is, in red (a use's examples never are)
                        const bad = !!field && !!raw && value === undefined && table.kind !== 'use' && !table.tooMany
                        return (
                          <td key={i} className="h-[46px] max-w-[320px] truncate border-b border-r border-line px-3 last:border-r-0 group-last:border-b-0">
                            {bad ? <span className="text-red-600">{raw}</span> : <Cell field={field} value={value} raw={raw} example={table.kind === 'use'} />}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {table.rows.length > PREVIEW_ROWS && !table.tooMany && <p className="text-[13px] text-sub">{t('newDb.firstRows', { count: PREVIEW_ROWS })}</p>}
            {(problem || error) && (
              <p role="alert" className="text-sm leading-relaxed text-red-600">
                {problem ? describe(problem) : error}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={makeTable}
                disabled={!!busy || !!problem}
                className="inline-flex h-[46px] items-center gap-2 rounded-lg bg-accent px-[22px] text-[15px] font-bold text-white hover:opacity-90 disabled:opacity-60"
              >
                {busy && <Spinner size={16} />}
                {busy ?? t('newDb.make')}
              </button>
              <button
                type="button"
                aria-expanded={aiOpen}
                disabled={!!busy}
                onClick={() => {
                  setAiOpen((v) => !v)
                  setCopied(null)
                }}
                className={`${plainButton} !h-[46px]`}
              >
                {t('newDb.ai')}
              </button>
            </div>
            {aiOpen && (
              <div className="flex flex-col gap-2.5 rounded-[10px] border border-line bg-side p-4 sm:p-[18px]">
                <label htmlFor={`${ids}-ask`} className="text-[15px] font-semibold">
                  {t('newDb.askLabel')}
                </label>
                <input
                  id={`${ids}-ask`}
                  value={ask}
                  onChange={(e) => {
                    setAsk(e.target.value)
                    setCopied(null)
                  }}
                  placeholder={t('newDb.askPlaceholder')}
                  className="h-11 w-full rounded-lg border border-line bg-app px-3.5 text-base text-ink outline-none placeholder:text-sub focus-visible:border-accent sm:text-sm"
                />
                <p className="select-all rounded-lg bg-app px-3.5 py-3 text-sm leading-relaxed text-sub">{prompt}</p>
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" onClick={copy} className={plainButton}>
                    {t('newDb.copy')}
                  </button>
                  <span role="status" className="text-[13px] text-sub">
                    {copied === 'yes' ? t('newDb.copied') : copied === 'no' ? t('newDb.copyFailed') : ''}
                  </span>
                </div>
                {agentConnected === false && (
                  <p className="text-[13px] text-sub">
                    {t('newDb.noAi')}{' '}
                    <button
                      type="button"
                      onClick={() => {
                        closeNewDatabase()
                        navigate('/settings/connections')
                      }}
                      className="text-accent underline underline-offset-2 pointer-coarse:min-h-11"
                    >
                      {t('newDb.connectAi')}
                    </button>
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <ImportModal
        open={!!importing}
        onClose={() => setImporting(null)}
        wsId={wsId}
        page={undefined}
        place={{ ...(parentId ? { parentId } : { scope }) }}
        fields={[]}
        initialFile={importing?.file}
        onImported={(page, count) => {
          toast({ message: S.importDone(count) })
          finish(page)
        }}
      />
    </>,
    document.body,
  )
}
