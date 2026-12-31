import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import type { LaterItemDTO } from '@inkling/shared'
import { Spinner } from '../components/Spinner'
import { BellIcon, CheckIcon, ClockIcon, EyeOffIcon, FileTextIcon, MessageIcon, TrashIcon } from '../components/Icons'
import { LaterModal, reminderLine } from '../components/LaterPanel'
import { Button, IconButton } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Segmented } from '../components/ui/Field'
import { Group, RowText } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { useDeleteLater, useLaterList, useMarkThreadRead, useUpdateLater, type LaterTarget } from '../laterApi'
import { laterPreview } from '../lib/commentMarkup'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import '../components/lists.css'
import { fmtDate, t as tt, useT, type TKey } from '../i18n'

// Later list (docs/adr/1410-*): what the person set aside in this workspace, open or done, with the
// reminder each one has. What is due by its reminder comes first. Items the person can no longer open keep a row
// without their title.

const KIND_LABEL: Record<LaterItemDTO['kind'], TKey> = {
  page: 'later.kindPage',
  thread: 'later.kindThread',
  notification: 'later.kindNotification',
}

function KindIcon({ item }: { item: LaterItemDTO }) {
  if (!item.accessible) return <EyeOffIcon size={15} />
  if (item.kind === 'thread') return <MessageIcon size={15} />
  if (item.kind === 'notification') return <BellIcon size={15} />
  return <FileTextIcon size={15} />
}

const targetOf = (item: LaterItemDTO): LaterTarget => ({ kind: 'item', id: item.id })
const isDue = (item: LaterItemDTO) => item.reminded && !item.done && item.accessible

function Row({ item, wsId, onRemind }: { item: LaterItemDTO; wsId: string; onRemind: (i: LaterItemDTO) => void }) {
  const t = useT()
  const navigate = useNavigate()
  const update = useUpdateLater()
  const del = useDeleteLater()
  const readThread = useMarkThreadRead()
  const title = item.accessible ? item.pageTitle || t('common.untitled') : t('later.hidden')
  const open = () => {
    if (item.threadId) {
      readThread.mutate(item.threadId)
      navigate(`/w/${wsId}/p/${item.pageId}?thread=${item.threadId}`)
    } else navigate(`/w/${wsId}/p/${item.pageId}`)
  }
  const body = (
    <>
      <span className="mr-2.5 flex w-5 shrink-0 justify-center text-sub">
        <KindIcon item={item} />
      </span>
      <RowText
        done={item.done}
        title={
          <span className={item.accessible ? '' : 'text-sub italic'}>
            {title}
            <span className="sr-only">{`, ${t(KIND_LABEL[item.kind])}`}</span>
          </span>
        }
        sub={
          item.accessible
            ? item.preview && (
                <span className="truncate">
                  {item.actorName && `${item.actorName}: `}
                  {laterPreview(item)}
                </span>
              )
            : <span className="whitespace-normal">{t('later.hiddenHint')}</span>
        }
      />
    </>
  )
  const canRemind = !item.done && item.accessible
  return (
    <li className={`nd-row group ${item.accessible ? 'nd-row-press' : ''}`} data-testid="later-item" data-kind={item.kind}>
      <button
        type="button"
        role="checkbox"
        aria-checked={item.done}
        aria-label={`${item.done ? t('later.reopen') : t('later.markDone')}: ${title}`}
        title={item.done ? t('later.reopen') : t('later.markDone')}
        onClick={() => update.mutate({ id: item.id, done: !item.done })}
        data-testid="later-done"
        className={`nd-tap mx-px flex size-[1.125rem] shrink-0 items-center justify-center rounded-[0.3125rem] border-[1.5px] ${
          item.done ? 'border-transparent bg-accent-fill text-white' : 'border-sub/60 hover:border-accent'
        }`}
      >
        {item.done && <CheckIcon size={12} />}
      </button>
      {item.accessible ? (
        <button type="button" onClick={open} className="nd-row-main">
          {body}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center">{body}</span>
      )}
      {canRemind && item.remindAt ? (
        <button
          type="button"
          onClick={() => onRemind(item)}
          title={reminderLine(item, t) ?? undefined}
          aria-label={`${reminderLine(item, t)}. ${t('later.remind')}`}
          data-testid="later-reminder"
          className={`nd-tap relative flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs hover:bg-hover ${isDue(item) ? 'font-medium text-red-600' : 'text-sub'}`}
        >
          <ClockIcon size={13} />
          {fmtDate(item.remindAt, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
        </button>
      ) : (
        <span className="shrink-0 text-xs text-sub">{relativeTime(item.createdAt)}</span>
      )}
      {/* Under a finger the clock alone is there: what it opens has the reminders and "Remove". */}
      {canRemind && !item.remindAt && (
        <IconButton label={t('later.remind')} onClick={() => onRemind(item)} className="nd-late-tool">
          <ClockIcon size={15} />
        </IconButton>
      )}
      <IconButton
        label={t('later.delete')}
        onClick={() => del.mutate(item.id, { onSuccess: () => toast({ message: tt('later.removedToast') }) })}
        className={`nd-late-tool ${canRemind ? 'pointer-coarse:hidden!' : ''}`}
      >
        <TrashIcon size={15} />
      </IconButton>
    </li>
  )
}

export function LaterView() {
  const { wsId } = useParams()
  const t = useT()
  const ws = wsId ?? ''
  const [tab, setTab] = useState<'open' | 'done'>('open')
  const list = useLaterList(ws, tab)
  const [reminding, setReminding] = useState<LaterItemDTO | null>(null)
  const items = list.data?.items ?? []
  const due = items.filter(isDue)
  const rest = items.filter((i) => !isDue(i))
  const rows = (of: LaterItemDTO[]) => (
    <ul>
      {of.map((i) => (
        <Row key={i.id} item={i} wsId={ws} onRemind={setReminding} />
      ))}
    </ul>
  )

  return (
    <Screen title={<>{t('later.title')}{list.isFetching && <Spinner size={12} />}</>}>
      <Segmented
        className="self-start"
        label={t('later.title')}
        value={tab}
        onChange={setTab}
        options={[
          { value: 'open', label: t('later.tabOpen') },
          { value: 'done', label: t('later.tabDone') },
        ]}
      />
      {list.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : list.isError ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void list.refetch()}>{t('common.retry')}</Button>}>
          {t('lists.loadFailed')}
        </Notice>
      ) : items.length === 0 ? (
        tab === 'open' ? (
          <EmptyState icon={<ClockIcon size={20} />} title={t('later.empty')} hint={t('later.emptyHint')} />
        ) : (
          <EmptyState icon={<CheckIcon size={20} />} title={t('later.emptyDone')} />
        )
      ) : (
        <div className="flex flex-col gap-5" data-testid="later-list">
          {due.length > 0 && (
            <Group title={t('later.dueGroup')} count={due.length} tone="late" testId="later-due">
              {rows(due)}
            </Group>
          )}
          {rest.length > 0 && (
            <Group title={tab === 'done' ? t('later.tabDone') : t('later.savedGroup')} count={rest.length}>
              {rows(rest)}
            </Group>
          )}
        </div>
      )}
      {reminding && <LaterModal open onClose={() => setReminding(null)} target={targetOf(reminding)} />}
    </Screen>
  )
}
