import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { ClipLookupDTO, ClipMode, ClipRequest, ClipResultDTO, PageMetaDTO, WorkspaceDTO } from '@inkling/shared'
import { api, ApiError, useMe, usePages, useWorkspaces } from '../api'
import { NotePlusIcon } from '../components/Icons'
import { Spinner } from '../components/Spinner'
import { Button } from '../components/ui/Button'
import { Choice, Field, Input, SelectInput } from '../components/ui/Field'
import { Notice } from '../components/ui/Notice'
import { authGate } from '../lib/authGate'
import { AuthWait } from '../components/AuthWait'
import { useT } from '../i18n'
import { noteUploaded, saveNote } from '../lib/quickNote'
import {
  CLIP_STASH,
  readClipMode,
  readDefaultClipLocation,
  readLastClipLocation,
  writeClipMode,
  writeDefaultClipLocation,
  writeLastClipLocation,
} from '../lib/clipPrefs'
import { normalizeClipQuery, parseClipTags, type ClipQuery } from '../lib/clipQuery'
import { arrangeWorkspaces, groupPath } from '../lib/workspaceListing'
import { useWorkspaceGroups } from '../workspaceListingApi'

// /clip?title&text&url — "Save to Inkling" (docs/adr/2260-*, 2263-*). Opened by the bookmarklet in a
// small window, by the installed app's share target, or by hand. Opening it never saves anything:
// the query only fills the form, and the page is created when the person presses Save (another site
// can link here, but cannot make it write). Signed-out visitors go to /login?next= and come back to
// the same query (kept in sessionStorage instead when it is too long for ?next=).

const HERE = '/clip'
/** Longest /clip?… kept in ?next= (OIDC returnTo takes 2,000 characters). */
const MAX_NEXT = 1800

function readQuery(search: string): ClipQuery {
  const params = new URLSearchParams(search)
  if (params.get('stash') === '1') {
    try {
      const saved = window.sessionStorage.getItem(CLIP_STASH)
      if (saved !== null) {
        window.sessionStorage.removeItem(CLIP_STASH)
        return normalizeClipQuery(new URLSearchParams(saved))
      }
    } catch {
      /* storage unavailable */
    }
  }
  return normalizeClipQuery(params)
}

/** /login?next=… that brings the visitor back to this query. */
function loginTarget(search: string): string {
  let next = `${HERE}${search}`
  if (next.length > MAX_NEXT) {
    try {
      window.sessionStorage.setItem(CLIP_STASH, search)
      next = `${HERE}?stash=1`
    } catch {
      next = HERE
    }
  }
  return `/login?next=${encodeURIComponent(next)}`
}

/** the surface the form and its answers stand on (docs/UI.md) */
const PANEL = 'nd-panel flex flex-col gap-4 p-4!'

function Shell({ children }: { children: ReactNode }) {
  const t = useT()
  return (
    <div className="nd-ground flex min-h-full justify-center px-3 py-6 sm:py-10">
      <div className="w-full max-w-lg">
        <div className="mb-4 flex items-center gap-2 px-1">
          <img src="/icon.svg" alt="" className="h-7 w-7" />
          <h1 className="text-lg font-semibold text-ink">{t('clip.title')}</h1>
        </div>
        {children}
      </div>
    </div>
  )
}

/** Pages a clip can go under, in tree order with their depth (documents and folders). */
function parentOptions(pages: PageMetaDTO[]): { page: PageMetaDTO; depth: number }[] {
  const byParent = new Map<string | null, PageMetaDTO[]>()
  const ids = new Set(pages.map((p) => p.id))
  for (const p of pages) {
    if (p.kind !== 'doc' && p.kind !== 'folder') continue
    // a guest's shared pages arrive without their (invisible) parents: treat them as tops
    const key = p.parentId && ids.has(p.parentId) ? p.parentId : null
    const list = byParent.get(key) ?? []
    list.push(p)
    byParent.set(key, list)
  }
  const out: { page: PageMetaDTO; depth: number }[] = []
  const walk = (parent: string | null, depth: number) => {
    const list = (byParent.get(parent) ?? []).sort((a, b) => a.sortOrder - b.sortOrder)
    for (const p of list) {
      out.push({ page: p, depth })
      if (depth < 12) walk(p.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

export function Clip() {
  const location = useLocation()
  const me = useMe()
  const [query] = useState(() => readQuery(location.search))

  // The page that opened this window (a bookmarklet's tab) gets no handle on it.
  useEffect(() => {
    try {
      if (window.opener) window.opener = null
    } catch {
      /* ignore */
    }
  }, [])

  const gate = authGate(me)
  if (gate === 'login') return <Navigate to={loginTarget(location.search)} replace />
  if (gate !== 'ok') return <AuthWait me={me} />
  return (
    <Shell>
      <ClipForm initial={query} />
    </Shell>
  )
}

function wsOption(w: WorkspaceDTO) {
  return (
    <option key={w.id} value={w.id}>
      {w.icon ? `${w.icon} ` : ''}
      {w.name}
    </option>
  )
}

function ClipForm({ initial }: { initial: ClipQuery }) {
  const t = useT()
  const navigate = useNavigate()
  const workspaces = useWorkspaces()
  const [start] = useState(() => readDefaultClipLocation() ?? readLastClipLocation())
  const [wsId, setWsId] = useState<string>('')
  const [parentId, setParentId] = useState<string>('')
  const [filter, setFilter] = useState('')
  const [makeDefault, setMakeDefault] = useState(false)
  const [title, setTitle] = useState(initial.title)
  const [url, setUrl] = useState(initial.url)
  const [text, setText] = useState(initial.text)
  const [mode, setMode] = useState<ClipMode>(() => (initial.url ? readClipMode() : 'link'))
  const [tagInput, setTagInput] = useState('')
  const [result, setResult] = useState<ClipResultDTO | null>(null)
  const [closeFailed, setCloseFailed] = useState(false)

  // The person's own order of the switcher (docs/adr/2300-*): ungrouped, then each group, archived last.
  const wsGroups = useWorkspaceGroups()
  const arranged = useMemo(() => arrangeWorkspaces(workspaces.data ?? [], wsGroups), [workspaces.data, wsGroups])

  // First workspace list: the remembered one when it still exists, else the first one not archived.
  useEffect(() => {
    const list = workspaces.data
    if (!list?.length || wsId) return
    const remembered = start && list.find((w) => w.id === start.workspaceId)
    const first = arranged.ungrouped[0] ?? arranged.groups.find((g) => g.items.length)?.items[0] ?? arranged.archived[0] ?? list[0]
    setWsId(remembered ? remembered.id : first.id)
    if (remembered && start?.parentId) setParentId(start.parentId)
  }, [workspaces.data, wsId, start, arranged])

  const ws = workspaces.data?.find((w) => w.id === wsId)
  const pages = usePages(wsId)
  const options = useMemo(() => parentOptions(pages.data ?? []), [pages.data])
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return f ? options.filter((o) => o.page.id === parentId || o.page.title.toLowerCase().includes(f)) : options
  }, [options, filter, parentId])
  // A remembered parent that is gone (trashed, moved out of reach): back to the top level.
  useEffect(() => {
    if (parentId && pages.data && !options.some((o) => o.page.id === parentId)) setParentId('')
  }, [options, pages.data, parentId])
  // Guests cannot save at the top level: start them under their first shared page.
  useEffect(() => {
    if (ws?.role === 'guest' && !parentId && options.length) setParentId(options[0].page.id)
  }, [ws?.role, parentId, options])

  const { tags, invalid } = parseClipTags(tagInput)
  const trimmedUrl = url.trim()

  const lookup = useQuery({
    networkMode: 'always', // offline: fail at once with OfflineError's "No connection" instead of waiting paused
    queryKey: ['clip-lookup', wsId, trimmedUrl],
    queryFn: () => api<ClipLookupDTO>(`/api/clip/lookup?workspaceId=${wsId}&url=${encodeURIComponent(trimmedUrl)}`),
    enabled: !!wsId && /^https?:\/\//i.test(trimmedUrl),
    staleTime: 30_000,
  })
  const previous = lookup.data?.pages ?? []

  const save = useMutation({
    networkMode: 'always', // offline: fail at once with OfflineError's "No connection" instead of waiting paused
    mutationFn: (body: ClipRequest) => api<ClipResultDTO>('/api/clip', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (r) => {
      const loc = { workspaceId: wsId, parentId: parentId || null }
      writeLastClipLocation(loc)
      if (makeDefault) writeDefaultClipLocation(loc)
      writeClipMode(mode)
      setResult(r)
    },
  })

  const quick = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const note = await saveNote(wsId, [title.trim(), trimmedUrl, text.trim()].filter(Boolean).join('\n'), pages.data ?? [])
      return note && { note, uploaded: await noteUploaded(note.pageId) }
    },
  })

  const errorText = (e: unknown): string => {
    if (!(e instanceof ApiError)) return String(e)
    if (e.code === 'CLIP_RATE_LIMITED' || e.status === 429) return t('clip.errRateLimited')
    if (e.code === 'CLIP_INVALID_URL') return t('clip.errInvalidUrl')
    return e.message
  }

  const canSave = !!wsId && (!!trimmedUrl || !!text.trim()) && invalid.length === 0 && !save.isPending

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!canSave) return
    save.mutate({
      workspaceId: wsId,
      ...(parentId ? { parentId } : {}),
      ...(trimmedUrl ? { url: trimmedUrl } : {}),
      ...(title.trim() ? { title: title.trim().slice(0, 300) } : {}),
      ...(text.trim() ? { text } : {}),
      mode: trimmedUrl ? mode : 'link',
      ...(tags.length ? { tags } : {}),
    })
  }

  if (workspaces.isLoading) return <Spinner size={20} />
  if (!workspaces.data?.length) return <p className="text-sm text-sub">{t('clip.noWorkspace')}</p>

  if (quick.data) {
    const { note, uploaded } = quick.data
    return (
      <div className={PANEL} role="status" data-testid="clip-quick-done">
        <div className="text-sm text-ink">{t(uploaded ? 'quick.saved' : 'quick.savedHere')}</div>
        <Button variant="primary" onClick={() => navigate(`/w/${note.wsId}/p/${note.pageId}`)}>
          {t('clip.openPage')}
        </Button>
      </div>
    )
  }

  if (result) {
    const href = `/w/${result.page.workspaceId}/p/${result.page.id}`
    return (
      <div className={PANEL} data-clip-result={result.mode}>
        <div>
          <div className="text-base font-semibold text-ink">{t('clip.saved')}</div>
          <div className="mt-1 truncate text-sm text-ink">{result.page.title}</div>
          <p className="mt-2 text-sm text-sub">
            {result.fallback ? t(`clip.fallback.${result.fallback}`) : result.mode === 'article' ? t('clip.savedArticle') : t('clip.savedLink')}
            {result.truncated ? ` ${t('clip.truncated')}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="primary" className="flex-1" onClick={() => navigate(href)}>
            {t('clip.openPage')}
          </Button>
          <Button
            className="flex-1"
            onClick={() => {
              window.close()
              // Only windows a script opened can close themselves; say so when this one stays.
              window.setTimeout(() => setCloseFailed(true), 300)
            }}
          >
            {t('clip.closeWindow')}
          </Button>
        </div>
        {closeFailed && <p className="text-xs text-sub">{t('clip.closeHint')}</p>}
        <Button variant="quiet" size="sm" className="-ml-2.5 self-start" onClick={() => setResult(null)}>
          {t('clip.another')}
        </Button>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label={t('clip.title')}>
      {/* first, so sharing from a phone is one more press; without a connection the note waits on this device (docs/adr/3043-*) */}
      {ws && ws.role !== 'guest' && (
        <button
          type="button"
          className="nd-tile w-full disabled:opacity-50"
          disabled={quick.isPending || !(title.trim() || trimmedUrl || text.trim())}
          onClick={() => quick.mutate()}
          data-testid="clip-quick-note"
        >
          {quick.isPending ? <Spinner size={16} /> : <NotePlusIcon size={16} className="shrink-0 text-sub" />}
          {t('quick.fromClip')}
        </button>
      )}
      {quick.isError && <Notice tone="danger">{t('quick.failed')}</Notice>}
      <div className={PANEL}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('clip.workspace')}>
            <SelectInput
              value={wsId}
              onChange={(e) => {
                setWsId(e.target.value)
                setParentId('')
                setFilter('')
              }}
              name="workspace"
            >
              {arranged.ungrouped.map(wsOption)}
              {arranged.groups.map(
                (g) =>
                  g.items.length > 0 && (
                    <optgroup key={g.group.id} label={groupPath(wsGroups, g.group.id)}>
                      {g.items.map(wsOption)}
                    </optgroup>
                  ),
              )}
              {arranged.archived.length > 0 && <optgroup label={t('wsGroups.archived')}>{arranged.archived.map(wsOption)}</optgroup>}
            </SelectInput>
          </Field>
          <Field label={t('clip.parent')}>
            <SelectInput value={parentId} onChange={(e) => setParentId(e.target.value)} name="parent">
              {ws?.role !== 'guest' && <option value="">{t('clip.parentTop')}</option>}
              {shown.map(({ page, depth }) => (
                <option key={page.id} value={page.id}>
                  {'  '.repeat(depth)}
                  {page.icon ? `${page.icon} ` : ''}
                  {page.title || '—'}
                </option>
              ))}
            </SelectInput>
          </Field>
        </div>
        {options.length > 15 && (
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('clip.parentFilter')} aria-label={t('clip.parentFilter')} />
        )}
        <label className="flex items-center gap-2 text-sm text-ink pointer-coarse:min-h-11">
          <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
          {t('clip.makeDefault')}
        </label>

        <Field label={t('clip.pageTitle')}>
          <Input name="title" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t('clip.url')}>
          <Input name="url" type="url" inputMode="url" value={url} maxLength={2048} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        {previous.length > 0 && (
          <div data-clip-previous>
            <Notice
              action={
                <Button size="sm" variant="quiet" onClick={() => navigate(`/w/${previous[0].workspaceId}/p/${previous[0].id}`)}>
                  {t('clip.alreadyOpen')}
                </Button>
              }
            >
              {t('clip.already', { count: previous.length, title: previous[0].title || '—' })}
            </Notice>
          </div>
        )}
        <Field label={t('clip.text')}>
          <textarea className="nd-field min-h-24 w-full py-2!" name="text" value={text} maxLength={20_000} onChange={(e) => setText(e.target.value)} rows={4} />
        </Field>

        <fieldset className="flex flex-col gap-0.5" disabled={!trimmedUrl}>
          <legend className="mb-1.5 text-xs font-medium text-sub">{t('clip.mode')}</legend>
          {(['link', 'article'] as const).map((m) => (
            <Choice
              key={m}
              name="mode"
              value={m}
              checked={(trimmedUrl ? mode : 'link') === m}
              disabled={!trimmedUrl}
              onChange={() => setMode(m)}
              title={m === 'link' ? t('clip.modeLink') : t('clip.modeArticle')}
              hint={m === 'link' ? t('clip.modeLinkDesc') : t('clip.modeArticleDesc')}
            />
          ))}
        </fieldset>

        <Field label={t('clip.tags')} error={invalid.length > 0 ? t('clip.tagsInvalid', { tags: invalid.join(' ') }) : undefined}>
          <Input name="tags" value={tagInput} onChange={(e) => setTagInput(e.target.value)} placeholder={t('clip.tagsPlaceholder')} />
        </Field>

        {save.isError && <Notice tone="danger">{errorText(save.error)}</Notice>}
        {!trimmedUrl && !text.trim() && <p className="text-xs text-sub">{t('clip.errEmpty')}</p>}
        <Button type="submit" variant="primary" disabled={!canSave} busy={save.isPending}>
          {save.isPending ? t('clip.saving') : t('clip.save')}
        </Button>
      </div>
    </form>
  )
}
