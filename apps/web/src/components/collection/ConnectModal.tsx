/**
 * "Connect another site" (docs/adr/3165-*): what a site may fill in, one press, and a text to give to the AI that works on the
 * site. A connection is a form view with a public link; its limits and what closes it are those of public forms.
 */
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { formFields, formPastDeadline } from '@inkling/shared'
import type { CollectionField, CollectionViewDTO, FormLinkDTO, PageMetaDTO } from '@inkling/shared'
import { api, qk, saveFields, useDeleteView, useWorkspaces } from '../../api'
import type { CollectionBundle } from '../../api'
import { t as translate, useT } from '../../i18n'
import { copyText } from '../../lib/clipboard'
import { askConfirm } from '../../lib/confirm'
import { connectable, connectBrief, connectCode, connectionForm, connectionsOf, connectUrl, freeName, pickedAtFirst, sameNames, trialValues } from '../../lib/connect'
import type { Connection } from '../../lib/connect'
import { toast } from '../../lib/toast'
import { CopyIcon, PlugIcon, PlusIcon } from '../Icons'
import { Modal } from '../Modal'
import { Spinner } from '../Spinner'
import { Button } from '../ui/Button'
import { FIELD_TYPE_LABEL } from './strings'

const linkKey = (viewId: string) => ['form-link', viewId]
const linkApi = (viewId: string, method: 'GET' | 'POST' | 'DELETE' = 'GET') =>
  api<FormLinkDTO>(`/api/collection-views/${viewId}/form-link`, method === 'GET' ? undefined : { method, body: '{}' })
const said = (e: unknown) => (e as Error).message

/** Turns the link on or off and keeps the answer: a status asked for before that and still on its way is thrown away, not put over it. */
async function switchLink(qc: QueryClient, viewId: string, method: 'POST' | 'DELETE'): Promise<void> {
  const now = await linkApi(viewId, method)
  await qc.cancelQueries({ queryKey: linkKey(viewId) })
  qc.setQueryData(linkKey(viewId), now)
}

const putIntoCollection = (qc: QueryClient, pageId: string, change: (c: CollectionBundle['collection']) => Partial<CollectionBundle['collection']>) =>
  qc.setQueryData<CollectionBundle>(qk.collection(pageId), (old) => old && { ...old, collection: { ...old.collection, ...change(old.collection) } })

interface Draft {
  name: string
  picked: ReadonlySet<string>
  addLink: boolean
}

/**
 * What is being written down and made. It lives with the database, not with the window: whoever closes the window while a connection
 * is made finds it being made, and cannot start a second one.
 */
function useNewConnection(pageId: string, fields: CollectionField[], views: CollectionViewDTO[]) {
  const t = useT()
  const qc = useQueryClient()
  const [written, setWritten] = useState<Partial<Draft>>({})
  const [error, setError] = useState<string | null>(null)
  /** The views there were when it began: another one in the list is the one being made, whose link is not on yet. */
  const [before, setBefore] = useState<ReadonlySet<string> | null>(null)
  const draft: Draft = { name: '', addLink: true, ...written, picked: written.picked ?? new Set(pickedAtFirst(fields)) }
  const noLink = !fields.some((f) => f.type === 'url')
  const same = sameNames(connectionForm(fields, draft.picked), fields)

  const make = async (): Promise<boolean> => {
    if (before || same.length) return false
    setBefore(new Set(views.map((v) => v.id)))
    setError(null)
    try {
      let all = fields
      const ids = new Set(draft.picked)
      if (noLink && draft.addLink) {
        const link: CollectionField = { id: crypto.randomUUID().slice(0, 8), name: freeName(t('connect.linkField'), fields), type: 'url' }
        all = (await saveFields(pageId, [...fields, link], fields)).fields
        ids.add(link.id)
        // a second try after a refusal below finds the property there
        putIntoCollection(qc, pageId, () => ({ fields: all }))
        setWritten((w) => ({ ...w, picked: ids }))
      }
      // The view and its link with nothing in between: no list is read again before the link is on.
      const { view } = await api<{ view: CollectionViewDTO }>(`/api/pages/${pageId}/collection/views`, {
        method: 'POST',
        body: JSON.stringify({ name: draft.name.trim() || t('connect.defaultName'), type: 'form', config: { form: connectionForm(all, ids) } }),
      })
      try {
        await switchLink(qc, view.id, 'POST')
      } catch (e) {
        await api<void>(`/api/collection-views/${view.id}`, { method: 'DELETE' }).catch(() => {})
        throw e
      }
      putIntoCollection(qc, pageId, (c) => ({ views: [...c.views.filter((v) => v.id !== view.id), view] }))
      setWritten({})
      return true
    } catch (e) {
      setError(said(e))
      return false
    } finally {
      setBefore(null)
      void qc.invalidateQueries({ queryKey: qk.collection(pageId) })
    }
  }
  return {
    draft,
    change: (d: Partial<Draft>) => setWritten((w) => ({ ...w, ...d })),
    noLink,
    same,
    error,
    busy: !!before,
    /** in the list already, but still being made */
    unfinished: (viewId: string) => !!before && !before.has(viewId),
    make,
  }
}

export function ConnectModal({
  open,
  onClose,
  wsId,
  page,
  pageId,
  fields,
  views,
}: {
  open: boolean
  onClose: () => void
  wsId: string
  page: PageMetaDTO | undefined
  pageId: string
  fields: CollectionField[]
  views: CollectionViewDTO[]
}) {
  const t = useT()
  const ws = useWorkspaces().data?.find((w) => w.id === wsId)
  const [adding, setAdding] = useState(false)
  const manager = ws?.can?.manage ?? (ws?.role === 'owner' || ws?.role === 'admin')
  const refused = !manager
    ? t('connect.onlyManagers')
    : page?.scope === 'private'
      ? t('connect.private')
      : page?.limited
        ? t('connect.limited')
        : ws?.can?.publish === false
          ? t('connect.sharingOff')
          : null
  const making = useNewConnection(pageId, fields, views)
  const made = connectionsOf(views).filter((v) => !making.unfinished(v.id))
  const columnsBy = views.find((v) => v.type === 'board')?.config.groupByFieldId
  const close = () => {
    setAdding(false)
    onClose()
  }
  return (
    <Modal open={open} onClose={close} title={t('connect.menu')} size="md">
      <div className="flex flex-col gap-4 text-sm" data-testid="connect">
        <div className="flex flex-col gap-1 text-sub">
          <p>{t('connect.intro')}</p>
          <p>{t('connect.open')}</p>
        </div>
        {made.length > 0 && (
          <ul className="flex flex-col gap-2">
            {made.map((v) => (
              <Made key={v.id} view={v} database={page?.title ?? ''} pageId={pageId} fields={fields} columnsBy={columnsBy} mayTurnOn={!refused} />
            ))}
          </ul>
        )}
        {refused ? (
          <p className="text-ink" data-testid="connect-refused">{refused}</p>
        ) : made.length === 0 || adding || making.busy ? (
          <NewConnection fields={fields} making={making} onMade={() => setAdding(false)} />
        ) : (
          <Button variant="quiet" className="self-start" icon={<PlusIcon size={15} />} onClick={() => setAdding(true)}>
            {t('connect.more')}
          </Button>
        )}
      </div>
    </Modal>
  )
}

function Tick({ checked, disabled, onChange, note, children }: { checked: boolean; disabled?: boolean; onChange?: (on: boolean) => void; note: string; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2 py-1 text-ink">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange?.(e.target.checked)} />
      <span className="min-w-0 truncate">{children}</span>
      <span className="ml-auto shrink-0 text-xs text-sub">{note}</span>
    </label>
  )
}

function NewConnection({ fields, making, onMade }: { fields: CollectionField[]; making: ReturnType<typeof useNewConnection>; onMade: () => void }) {
  const t = useT()
  const nameId = useId()
  const { draft, change, noLink, same, error, busy } = making
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        void making.make().then((ok) => ok && onMade())
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={nameId} className="text-xs font-medium text-sub">{t('connect.name')}</label>
        <input id={nameId} value={draft.name} onChange={(e) => change({ name: e.target.value })} maxLength={60} placeholder={t('connect.namePlaceholder')} className="nd-field w-full" data-testid="connect-name" />
      </div>
      <fieldset className="flex flex-col">
        <legend className="mb-1 text-xs font-medium text-sub">{t('connect.receive')}</legend>
        <Tick checked disabled note={t('connect.always')}>{t('connect.title')}</Tick>
        {connectable(fields).map((f) => (
          <Tick
            key={f.id}
            checked={draft.picked.has(f.id)}
            note={FIELD_TYPE_LABEL[f.type]}
            onChange={(on) => {
              const next = new Set(draft.picked)
              if (on) next.add(f.id)
              else next.delete(f.id)
              change({ picked: next })
            }}
          >
            {f.name}
          </Tick>
        ))}
        {noLink && (
          <>
            <Tick checked={draft.addLink} onChange={(addLink) => change({ addLink })} note={FIELD_TYPE_LABEL.url}>{t('connect.addLink')}</Tick>
            <p className="pl-[1.3rem] text-xs text-sub">{t('connect.addLinkHint')}</p>
          </>
        )}
      </fieldset>
      {(same.length > 0 || error) && (
        <p className="text-red-600" role="alert">{same.length ? t('connect.sameNames', { names: same.join(', ') }) : error}</p>
      )}
      <Button type="submit" variant="primary" className="self-start" busy={busy} disabled={same.length > 0} data-testid="connect-create">
        {t('connect.create')}
      </Button>
    </form>
  )
}

function Made({ view, database, pageId, fields, columnsBy, mayTurnOn }: { view: CollectionViewDTO; database: string; pageId: string; fields: CollectionField[]; columnsBy?: string; mayTurnOn: boolean }) {
  const t = useT()
  const qc = useQueryClient()
  const deleteView = useDeleteView(pageId)
  const link = useQuery({ queryKey: linkKey(view.id), queryFn: () => linkApi(view.id) })
  const [busy, setBusy] = useState<'try' | 'on' | 'off' | null>(null)
  const [shown, setShown] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const form = view.config.form ?? { fields: [] }
  const token = link.data?.shared ? link.data.token : null
  const past = formPastDeadline(form)
  const c: Connection | null = token ? { url: connectUrl(window.location.origin, token), database, form, fields, columnsBy } : null
  const same = sameNames(form, fields)
  const asked = formFields(form, fields, { public: true }).map((q) => (q.field ? q.field.name : t('connect.title')))

  const run = async (what: 'try' | 'on' | 'off', work: () => Promise<void>) => {
    setBusy(what)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(said(e))
    } finally {
      setBusy(null)
    }
  }
  const copy = async (text: string, message: string) => {
    const ok = await copyText(text)
    setShown(ok ? null : text)
    if (ok) toast({ message, wrap: true })
  }
  // through the same door as the site, so that it says whether the site gets in
  const tryIt = (at: Connection) =>
    run('try', async () => {
      await api<{ ok: true }>(new URL(at.url).pathname, { method: 'POST', body: JSON.stringify({ byName: trialValues(at, t('connect.tryTitle'), window.location.href) }) })
      toast({ message: t('connect.tried') })
      await qc.invalidateQueries({ queryKey: qk.collection(pageId) })
    })
  const turnOn = () => run('on', () => switchLink(qc, view.id, 'POST'))
  const disconnect = async () => {
    if (!(await askConfirm(t('connect.disconnectAsk', { name: view.name }), t('connect.disconnect')))) return
    await run('off', async () => {
      // the link first: it is what lets the site in, and the audit log says that it was turned off
      await switchLink(qc, view.id, 'DELETE')
      await deleteView.mutateAsync(view.id)
    })
  }

  return (
    <li className="nd-db-inset gap-2! p-3!" data-testid="connection">
      <div className="flex min-w-0 items-center gap-2">
        <PlugIcon size={15} className="shrink-0 text-sub" />
        <span className="min-w-0 flex-1 truncate font-medium text-ink">{view.name}</span>
      </div>
      <p className="text-xs text-sub [overflow-wrap:anywhere]">{asked.join(', ')}</p>
      {link.isLoading ? (
        <Spinner size={14} />
      ) : c && !past ? (
        <>
          {same.length > 0 && <p className="text-xs text-red-600">{t('connect.sameNames', { names: same.join(', ') })}</p>}
          <div className="flex flex-wrap gap-2">
            <Button icon={<CopyIcon size={14} />} onClick={() => void copy(connectBrief(translate, c), t('connect.copiedBrief'))} data-testid="connect-brief">
              {t('connect.copyBrief')}
            </Button>
            <Button icon={<CopyIcon size={14} />} onClick={() => void copy(connectCode(c), t('connect.copiedCode'))} data-testid="connect-code">
              {t('connect.copyCode')}
            </Button>
          </div>
        </>
      ) : (
        <p className="text-xs text-sub">{past && token ? t('connect.past') : link.isError ? said(link.error) : t('connect.off')}</p>
      )}
      {shown && (
        <>
          <p className="text-xs text-red-600">{t('connect.copyFailed')}</p>
          <pre className="max-h-60 select-text overflow-auto whitespace-pre-wrap rounded-md bg-hover p-3 font-sans text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{shown}</pre>
        </>
      )}
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      <div className="-ml-1.5 flex flex-wrap items-center gap-1">
        {c && !past ? (
          <Button size="sm" variant="quiet" busy={busy === 'try'} onClick={() => void tryIt(c)} data-testid="connect-try">{t('connect.try')}</Button>
        ) : !link.isLoading && !token && mayTurnOn ? (
          <Button size="sm" variant="quiet" busy={busy === 'on'} onClick={() => void turnOn()}>{t('connect.turnOn')}</Button>
        ) : null}
        <Button size="sm" variant="quiet" className="ml-auto" busy={busy === 'off'} onClick={() => void disconnect()} data-testid="connect-off">{t('connect.disconnect')}</Button>
      </div>
    </li>
  )
}
