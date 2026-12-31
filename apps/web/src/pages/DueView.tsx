import { useMemo, useState } from 'react'
import { useParams } from 'react-router'
import type { DueItemDTO, DueSection } from '@inkling/shared'
import { useDue, useQuickTask } from '../api'
import { AlarmIcon, ChevronRightIcon, PlusIcon } from '../components/Icons'
import { DueRow } from '../components/DueRow'
import { Spinner } from '../components/Spinner'
import { Button } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { DateInput } from '../components/ui/Field'
import { Group } from '../components/ui/Group'
import { HelpButton } from '../components/ui/Help'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { itemKey, relativeDateLabel, useDateItemActions } from '../lib/dateItems'
import { daysFromToday, todayISODate } from '../lib/time'
import { toast } from '../lib/toast'
import { fmtDate, parseYmd, useT, type TKey } from '../i18n'

// Due view: /w/:wsId/due. Collection rows (due-like date fields) · page date properties · tasks inside documents,
// grouped into Overdue / Today / Tomorrow / This week / Next 30 days / Done, with in-place completion checkboxes.
// Daily notes aren't deadlines, so they're not here (calendar only). The input at the top adds straight to the "Tasks" document.

/** Overdue items shown before "Show n more": a long past does not push today off the first screen. */
const OVERDUE_FIRST = 4

// Labels are dictionary keys, translated at render.
const SECTIONS: { key: DueSection; label: TKey }[] = [
  { key: 'overdue', label: 'due.sectionOverdue' },
  { key: 'today', label: 'common.today' },
  { key: 'tomorrow', label: 'common.tomorrow' },
  { key: 'week', label: 'due.sectionWeek' },
  { key: 'next30', label: 'due.sectionNext30' },
  { key: 'done', label: 'due.sectionDone' },
]

export function DueView() {
  const { wsId } = useParams()
  const t = useT()
  const ws = wsId ?? ''
  const due = useDue(ws)
  const quickTask = useQuickTask(ws)
  const { setDone } = useDateItemActions(ws)
  const [showDone, setShowDone] = useState(false)
  const [showOverdue, setShowOverdue] = useState(false)
  const [help, setHelp] = useState(false)
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(() => todayISODate())

  const grouped = useMemo(() => {
    const m = new Map<DueSection, DueItemDTO[]>()
    for (const it of due.data?.items ?? []) {
      const arr = m.get(it.section)
      if (arr) arr.push(it)
      else m.set(it.section, [it])
    }
    return m
  }, [due.data])
  const counts = due.data?.counts
  const openTotal = counts
    ? counts.overdue + counts.today + counts.tomorrow + counts.week + counts.next30
    : 0

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const text = title.trim()
    if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(date) || quickTask.isPending) return
    try {
      await quickTask.mutateAsync({ title: text, date })
      setTitle('')
      toast({ message: t('due.taskAdded', { when: relativeDateLabel(date) }) })
    } catch (err) {
      toast({
        message: err instanceof Error ? t('due.taskAddFailedWith', { error: err.message }) : t('due.taskAddFailed'),
      })
    }
  }

  const toggle = (x: DueItemDTO) => void setDone(x, !x.done)

  return (
    <Screen title={<>{t('due.title')}{due.isFetching && <Spinner size={12} />}</>}>
      {/* Quick add: appended as a checklist item to the workspace's "Tasks" document. The date and the button come
          with the first letter; until then it is one quiet row. */}
      <div>
        <form onSubmit={submit} className="nd-panel flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
          <label className="nd-row min-w-0 flex-1 basis-52 cursor-text hover:bg-transparent! has-focus-visible:bg-hover!">
            <span className="flex w-5 shrink-0 justify-center">
              <PlusIcon size={16} className="text-sub" />
            </span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('due.addPlaceholder')}
              aria-label={t('due.taskTitleLabel')}
              maxLength={300}
              className="min-w-0 flex-1 bg-transparent text-ink outline-none"
            />
          </label>
          {title.trim() ? (
            <span className="ml-auto flex items-center gap-1.5">
              <DateInput
                value={date}
                onChange={(v) => setDate(v || todayISODate())}
                label={t('due.dueDateLabel')}
                // a day behind us as a date, not as "3 days overdue": it is only being picked
                display={(daysFromToday(date) ?? 0) < 0 ? fmtDate(parseYmd(date)!, { dateStyle: 'medium' }) : relativeDateLabel(date)}
              />
              <Button type="submit" variant="primary" busy={quickTask.isPending}>
                {t('common.add')}
              </Button>
            </span>
          ) : (
            <span className="mr-1.5 flex">
              <HelpButton open={help} onToggle={() => setHelp((v) => !v)} about={t('due.helpTitle')} />
            </span>
          )}
        </form>
        {help && (
          <p className="mt-1.5 px-3.5 text-xs leading-relaxed text-sub [&_code]:whitespace-nowrap">
            {t('due.helpBefore')} <code>{t('due.helpExample1')}</code>
            {' · '}
            <code>9/30</code>
            {' · '}
            <code>{t('due.helpExample3')}</code>
            {t('due.helpAfter')}
          </p>
        )}
      </div>

      {due.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : due.isError ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void due.refetch()}>{t('common.retry')}</Button>}>
          {t('due.loadFailed')}
        </Notice>
      ) : (
        <>
          {openTotal === 0 && <EmptyState icon={<AlarmIcon size={20} />} title={t('due.empty')} hint={t('due.emptyHint')} />}
          {SECTIONS.map(({ key, label }) => {
            const list = grouped.get(key) ?? []
            if (list.length === 0) return null
            if (key === 'done')
              return (
                <Group key={key} testId="due-section-done">
                  <button type="button" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone} className="nd-row text-sub">
                    <span className="flex w-5 shrink-0 justify-center">
                      <ChevronRightIcon size={15} className="nd-chevron" data-open={showDone} />
                    </span>
                    <span className="flex-1">{t(label)}</span>
                    <span className="text-xs tabular-nums">{list.length}</span>
                  </button>
                  {showDone && (
                    <ul>
                      {list.map((it) => (
                        <DueRow key={itemKey(it)} item={it} wsId={ws} onToggle={toggle} />
                      ))}
                    </ul>
                  )}
                </Group>
              )
            const cut = key === 'overdue' && !showOverdue && list.length > OVERDUE_FIRST + 1
            return (
              <Group key={key} title={t(label)} count={list.length} tone={key === 'overdue' ? 'late' : undefined} testId={`due-section-${key}`}>
                <ul>
                  {(cut ? list.slice(0, OVERDUE_FIRST) : list).map((it) => (
                    <DueRow key={itemKey(it)} item={it} wsId={ws} onToggle={toggle} date={key !== 'today' && key !== 'tomorrow'} />
                  ))}
                </ul>
                {cut && (
                  <button type="button" onClick={() => setShowOverdue(true)} className="nd-row text-sub">
                    <span className="flex w-5 shrink-0 justify-center">
                      <ChevronRightIcon size={15} className="rotate-90" />
                    </span>
                    {t('due.showEarlier', { count: list.length - OVERDUE_FIRST })}
                  </button>
                )}
              </Group>
            )
          })}
        </>
      )}
    </Screen>
  )
}
