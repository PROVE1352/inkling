import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import type { ActivityItemDTO } from '@inkling/shared'
import { useMembers, usePages } from '../api'
import {
  DEFAULT_ACTIVITY_FILTERS,
  useActivity,
  useChangeDiff,
  type ActivityFilters,
} from '../notificationsApi'
import { DiffView } from '../components/DiffView'
import { ChevronRightIcon, FileJumpIcon, HistoryIcon, SlidersIcon, UndoIcon, XIcon } from '../components/Icons'
import { Modal } from '../components/Modal'
import { offersRevert, revertSourceOf } from '../components/PageChanges'
import { RevertDialog, type RevertSource } from '../components/RevertDialog'
import { Spinner } from '../components/Spinner'
import { Popover } from '../components/Popover'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Button, buttonClass, IconButton } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Field, Segmented, SelectInput } from '../components/ui/Field'
import { Group, RowText } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { Switch } from '../components/ui/Switch'
import { groupByDay, groupByPage, relativeDay } from '../lib/activity'
import { relativeTime, formatDateTime } from '../lib/time'
import { fmtDate, parseYmd, tMaybe, useT } from '../i18n'

// Workspace activity (/w/:wsId/activity, docs/adr/1003-*): changes by people and AI agents,
// newest first, grouped by day. `?rootId=` narrows it to a page and everything under it.

function kindLabel(kind: string): string {
  return tMaybe(`activity.kind.${kind}`) ?? kind
}

export function ActivityView() {
  const t = useT()
  const { wsId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const rootId = params.get('rootId') ?? ''
  const [rest, setRest] = useState<Omit<ActivityFilters, 'rootId'>>(DEFAULT_ACTIVITY_FILTERS)
  const filters = useMemo<ActivityFilters>(() => ({ ...rest, rootId }), [rest, rootId])
  const [opened, setOpened] = useState<ActivityItemDTO | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filterRef = useRef<HTMLSpanElement>(null)
  const [revertSource, setRevertSource] = useState<RevertSource | null>(null)

  const pages = usePages(wsId)
  const members = useMembers(wsId)
  const activity = useActivity(wsId, filters)

  const items = useMemo(() => activity.data?.pages.flatMap((p) => p.items) ?? [], [activity.data])
  const clients = activity.data?.pages[0]?.clients ?? []
  const groups = useMemo(() => groupByDay(items), [items])
  const pageOptions = useMemo(
    () =>
      [...(pages.data ?? [])].sort((a, b) =>
        (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' }),
      ),
    [pages.data],
  )
  const rootTitle = rootId ? pages.data?.find((p) => p.id === rootId)?.title : undefined

  const set = <K extends keyof Omit<ActivityFilters, 'rootId'>>(k: K, v: ActivityFilters[K]) =>
    setRest((f) => ({ ...f, [k]: v }))
  const setRoot = (id: string) => {
    const next = new URLSearchParams(params)
    if (id) next.set('rootId', id)
    else next.delete('rootId')
    setParams(next, { replace: true })
  }

  const dayLabel = (day: string) => {
    const rel = relativeDay(day)
    if (rel === 'today') return t('common.today')
    if (rel === 'yesterday') return t('common.yesterday')
    const d = parseYmd(day)
    return d ? fmtDate(d, { dateStyle: 'full' }) : day
  }

  const rootName = rootTitle || t('common.untitled')
  // what the filter button counts: everything it holds that is not at its first value
  const on = [rest.via, rest.userId, rootId, rest.kind !== 'any', rest.aiPagesOnly].filter(Boolean).length
  const reset = () => {
    setRest((f) => ({ ...DEFAULT_ACTIVITY_FILTERS, actor: f.actor }))
    setRoot('')
  }

  return (
    <Screen title={t('activity.title')}>
      <div className="flex flex-wrap items-center gap-2" data-testid="activity-filters">
        <Segmented
          label={t('activity.who')}
          value={rest.actor}
          onChange={(v) => set('actor', v)}
          options={[
            { value: 'any', label: t('activity.whoAny') },
            { value: 'human', label: t('activity.whoHuman') },
            { value: 'ai', label: t('activity.whoAi') },
          ]}
        />
        <span ref={filterRef} className="ml-auto">
          <Button
            variant={on ? 'default' : 'quiet'}
            icon={<SlidersIcon size={16} />}
            aria-expanded={filtersOpen}
            aria-label={on ? t('activity.filtersOn', { count: on }) : t('activity.filters')}
            onClick={() => setFiltersOpen((v) => !v)}
          >
            {t('activity.filters')}
            {on > 0 && <span className="min-w-5 rounded-full bg-accent px-1 text-center text-xs leading-5 tabular-nums text-white">{on}</span>}
          </Button>
        </span>
        {filtersOpen && (
          <Popover anchorRef={filterRef} align="end" autoFocus={window.matchMedia('(pointer: fine)').matches} onClose={() => setFiltersOpen(false)} role="dialog" aria-label={t('activity.filters')} className="w-80">
            <div className="flex flex-col gap-3 p-2">
              <Field label={t('activity.page')}>
                <SelectInput value={rootId} onChange={(e) => setRoot(e.target.value)}>
                  <option value="">{t('activity.pageAny')}</option>
                  {rootId && !pageOptions.some((p) => p.id === rootId) && (
                    <option value={rootId}>{t('activity.pageScope', { title: t('common.untitled') })}</option>
                  )}
                  {pageOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title || t('common.untitled')}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label={t('activity.member')}>
                <SelectInput value={rest.userId} onChange={(e) => set('userId', e.target.value)}>
                  <option value="">{t('activity.memberAny')}</option>
                  {(members.data ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              {(clients.length > 0 || rest.via) && (
                <Field label={t('activity.client')}>
                  <SelectInput value={rest.via} onChange={(e) => set('via', e.target.value)}>
                    <option value="">{t('activity.clientAny')}</option>
                    {(rest.via && !clients.includes(rest.via) ? [rest.via, ...clients] : clients).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </SelectInput>
                </Field>
              )}
              <Field label={t('activity.kind')}>
                <SelectInput value={rest.kind} onChange={(e) => set('kind', e.target.value as ActivityFilters['kind'])}>
                  <option value="any">{t('activity.kindAny')}</option>
                  <option value="edit">{t('activity.kindEdit')}</option>
                  <option value="page">{t('activity.kindPage')}</option>
                </SelectInput>
              </Field>
              <div className="flex min-h-9 items-center justify-between gap-3 text-sm text-ink">
                {t('activity.aiPagesOnly')}
                <Switch label={t('activity.aiPagesOnly')} checked={rest.aiPagesOnly} onChange={(v) => set('aiPagesOnly', v)} />
              </div>
              <Button onClick={reset} disabled={on === 0}>
                {t('activity.reset')}
              </Button>
            </div>
          </Popover>
        )}
      </div>
      {/* narrowed to a page (also by a link, ?rootId=): said here, one press lifts it */}
      {rootId && (
        <div className="-mt-2 flex">
          <span className="nd-btn nd-btn-sm max-w-full cursor-default! pr-1!">
            <span className="truncate">{t('activity.pageScope', { title: rootName })}</span>
            <IconButton label={t('activity.clearPage')} onClick={() => setRoot('')} className="size-6!">
              <XIcon size={14} />
            </IconButton>
          </span>
        </div>
      )}

      {activity.isLoading ? (
        <div className="flex justify-center py-12">
          <Spinner size={20} />
        </div>
      ) : activity.isError ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void activity.refetch()}>{t('common.retry')}</Button>}>
          {t('activity.loadFailed')}
        </Notice>
      ) : items.length === 0 ? (
        on > 0 || rest.actor !== 'any' ? (
          <EmptyState
            icon={<HistoryIcon size={20} />}
            title={t('activity.empty')}
            action={
              <Button
                onClick={() => {
                  reset()
                  set('actor', 'any')
                }}
              >
                {t('activity.reset')}
              </Button>
            }
          />
        ) : (
          <EmptyState icon={<HistoryIcon size={20} />} title={t('activity.none')} hint={t('activity.noneHint')} />
        )
      ) : (
        <div className="flex flex-col gap-5" data-testid="activity-list">
          {groups.map((g) => (
            <Group key={g.day} title={dayLabel(g.day)}>
              <ul>
                {groupByPage(g.items).map((of) => {
                  const row = (it: ActivityItemDTO, inner = false) => (
                    <ActivityRow key={it.seq} wsId={wsId} item={it} inner={inner} onOpen={() => setOpened(it)} onRevert={() => setRevertSource(revertSourceOf(it))} />
                  )
                  // by the page and the hand: newer and older changes that arrive leave the row, open or not, as it is
                  const [{ pageId, actor, via }] = of
                  return of.length === 1 ? row(of[0]) : <ActivityPage key={[pageId, actor?.id, via].join()} items={of}>{of.map((it) => row(it, true))}</ActivityPage>
                })}
              </ul>
            </Group>
          ))}
          {activity.hasNextPage && (
            <Button className="self-center" busy={activity.isFetchingNextPage} onClick={() => void activity.fetchNextPage()}>
              {t('activity.loadMore')}
            </Button>
          )}
        </div>
      )}

      <ChangeDiffModal
        wsId={wsId}
        item={opened}
        onClose={() => setOpened(null)}
        onRevert={(it) => {
          setOpened(null)
          setRevertSource(revertSourceOf(it))
        }}
      />
      <RevertDialog wsId={wsId} source={revertSource} onClose={() => setRevertSource(null)} />
    </Screen>
  )
}

function ViaBadge({ via }: { via: string }) {
  const t = useT()
  return (
    <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-xs font-medium text-accent">
      {t('activity.via', { client: via })}
    </span>
  )
}

/** Can this change be taken back from here (and has it not been already)? */
const canRevert = (item: ActivityItemDTO) => offersRevert(item) && !item.revert?.revertedBy && item.pageTitle !== null

/** A page the reader can no longer open has no name here; of one that went to the trash that much is said. */
function pageName(item: ActivityItemDTO, t: ReturnType<typeof useT>): string {
  if (item.pageTitle === null) return t(item.kind === 'page_trashed' ? 'activity.trashedPage' : 'activity.hiddenPage')
  return item.pageTitle || t('common.untitled')
}

/** Several changes of one page by the same hand: one row that opens into them. */
function ActivityPage({ items, children }: { items: ActivityItemDTO[]; children: ReactNode }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [top] = items
  const who = top.actor?.name ?? t('activity.someone')
  return (
    <li data-testid="activity-page">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="nd-row">
        <WorkspaceAvatar name={who} size={20} />
        <RowText
          title={<span className={top.pageTitle === null ? 'italic text-sub' : ''}>{pageName(top, t)}</span>}
          sub={
            <>
              <span className="truncate">{[who, top.via, t('activity.changes', { count: items.length })].filter(Boolean).join(' · ')}</span>
              <ChevronRightIcon size={12} className={`shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
            </>
          }
        />
        <time dateTime={top.changedAt} title={formatDateTime(top.changedAt)} className="shrink-0 text-xs text-sub">
          {relativeTime(top.changedAt)}
        </time>
      </button>
      {open && <ul className="pl-[1.875rem]">{children}</ul>}
    </li>
  )
}

/**
 * One change: the page first (that is what one looks for), then who did what where in one grey line. The row opens
 * the change, where the page and the way back are; with a mouse or a keyboard both are also at the row's end.
 * `inner`: under the row of its page, which has said the page and who; what was done stands first there.
 */
function ActivityRow({ wsId, item, inner, onOpen, onRevert }: { wsId: string; item: ActivityItemDTO; inner: boolean; onOpen: () => void; onRevert: () => void }) {
  const t = useT()
  const navigate = useNavigate()
  const who = item.actor?.name ?? t('activity.someone')
  const what = kindLabel(item.kind)
  const title = pageName(item, t)
  const notes = [
    item.large && !item.hasDiff && t('activity.large'),
    item.pageCreatedVia && item.pageCreatedVia !== item.via && !inner && t('activity.aiPage'),
    item.revert?.isRevert && t('revert.badgeRevert'),
  ]
  const reverted = item.revert?.revertedBy && (
    <span data-testid="activity-reverted">
      {` · ${t('revert.revertedBy', { name: item.revert.revertedBy.name })} ${relativeTime(item.revert.revertedBy.at)}`}
    </span>
  )
  const page = item.pageTitle !== null ? `/w/${wsId}/p/${item.pageId}` : null
  const open = item.hasDiff ? onOpen : page ? () => navigate(page) : undefined
  const body = inner ? (
    <span className="truncate">
      {what}
      <span className="text-xs text-sub">
        {[item.headingPath, ...notes].filter(Boolean).map((x) => ` · ${x}`)}
        {reverted}
      </span>
    </span>
  ) : (
    <>
      <WorkspaceAvatar name={who} size={20} />
      <RowText
        title={<span className={item.pageTitle === null ? 'italic text-sub' : ''}>{title}</span>}
        sub={
          <span className="truncate">
            {[who, item.via, what, item.headingPath, ...notes].filter(Boolean).join(' · ')}
            {reverted}
          </span>
        }
      />
    </>
  )
  return (
    <li className={`nd-row group ${open ? 'nd-row-press' : ''}`} data-testid="activity-item">
      {open ? (
        <button
          type="button"
          onClick={open}
          aria-label={`${t('activity.details', { title, who, what })} · ${relativeTime(item.changedAt)}`}
          className="nd-row-main gap-2.5"
        >
          {body}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-2.5">{body}</span>
      )}
      <span className="relative flex shrink-0 items-center justify-end">
        {/* not for fingers: there the same two stand in the opened change */}
        {item.hasDiff && page && (
          <span className="peer absolute right-0 z-10 flex items-center opacity-0 focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:hidden">
            {canRevert(item) && (
              <IconButton label={item.revert?.isRevert ? t('revert.undoShort') : t('revert.short')} onClick={onRevert} data-testid="activity-revert">
                <UndoIcon size={15} />
              </IconButton>
            )}
            <IconButton label={t('activity.openPage')} onClick={() => navigate(page)}>
              <FileJumpIcon size={15} />
            </IconButton>
          </span>
        )}
        <time
          dateTime={item.changedAt}
          title={formatDateTime(item.changedAt)}
          className={`text-xs text-sub ${item.hasDiff && page ? 'group-hover:opacity-0 peer-focus-within:opacity-0' : ''}`}
        >
          {relativeTime(item.changedAt)}
        </time>
      </span>
    </li>
  )
}

function ChangeDiffModal({
  wsId,
  item,
  onClose,
  onRevert,
}: {
  wsId: string
  item: ActivityItemDTO | null
  onClose: () => void
  onRevert: (item: ActivityItemDTO) => void
}) {
  const t = useT()
  const diff = useChangeDiff(item?.seq ?? null)
  const d = diff.data
  return (
    <Modal open={!!item} onClose={onClose} title={item?.pageTitle || t('diff.title')} size="lg">
      {/* over the change, not under it: a long one would push them off a phone's screen */}
      {item && item.pageTitle !== null && (
        <div className="mb-4 flex flex-wrap gap-2">
          <Link to={`/w/${wsId}/p/${item.pageId}`} className={buttonClass('primary')}>
            {t('activity.openPage')}
          </Link>
          {canRevert(item) && (
            <Button icon={<UndoIcon size={15} />} onClick={() => onRevert(item)}>
              {item.revert?.isRevert ? t('revert.undoShort') : t('revert.short')}
            </Button>
          )}
        </div>
      )}
      {diff.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={18} />
        </div>
      ) : diff.isError || !d ? (
        <Notice tone="danger">{t('diff.loadFailed')}</Notice>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-sub">
            <span className="font-medium text-ink">{d.actor?.name ?? t('activity.someone')}</span>
            {d.via && <ViaBadge via={d.via} />}
            <span>{kindLabel(d.kind)}</span>
            {d.headingPath && <span>· {d.headingPath}</span>}
            <span>· {formatDateTime(d.changedAt)}</span>
          </div>
          <DiffView ops={d.ops} large={d.large || d.ops === null} before={d.before} after={d.after} />
        </div>
      )}
    </Modal>
  )
}
