import { useState } from 'react'
import type { SettingChangeDTO } from '@inkling/shared'
import { fmtDate, intlLocale, useT } from '../../../i18n'
import { HistoryIcon, UndoIcon } from '../../Icons'
import { Spinner } from '../../Spinner'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Group } from '../../ui/Group'
import { Notice } from '../../ui/Notice'
import { errMsg } from '../adminParts'
import { useAsk } from './SaveBar'
import { useServerSettings, useSettingChanges, useUndoChange } from './store'
import { changeText, longLabel, type Kinds } from './words'

// Who changed which setting of the server, by day (docs/adr/3213-*). The newest change of a setting can be taken back.

const dayOf = (iso: string) => new Date(iso).toDateString()

/** `seen`: settings that changed again on an earlier page, so that what is here is not their newest change. */
function Page({ before, kinds, seen, onMore, undo }: { before: number | null; kinds: Kinds; seen: ReadonlySet<string>; onMore: ((before: number, seen: ReadonlySet<string>) => void) | null; undo: (c: SettingChangeDTO) => void }) {
  const t = useT()
  const q = useSettingChanges(before)
  if (q.error) return <Notice tone="danger">{errMsg(q.error, t('serverSettings.loadFailed'))}</Notice>
  if (!q.data) {
    return (
      <div className="flex justify-center py-6">
        <Spinner size={18} />
      </div>
    )
  }
  const rows = q.data.changes
  if (!rows.length) return before === null ? <EmptyState icon={<HistoryIcon size={20} />} title={t('serverSettings.noChanges')} hint={t('serverSettings.noChangesHint')} /> : null
  const names = new Set(seen)
  const items = rows.map((c) => {
    const newest = !names.has(c.name)
    names.add(c.name)
    return { c, newest: newest && !c.secret && !kinds.get(c.name)?.lockedBy && kinds.has(c.name) }
  })
  const days = [...new Set(rows.map((c) => dayOf(c.at)))]
  const today = new Date()
  const yesterday = new Date(today.getTime() - 86_400_000)
  const title = (day: string) => (day === today.toDateString() ? t('common.today') : day === yesterday.toDateString() ? t('common.yesterday') : fmtDate(new Date(day)))
  const next = q.data.next
  return (
    <>
      {days.map((day) => (
        <Group key={day} title={title(day)}>
          <ul>
            {items.filter(({ c }) => dayOf(c.at) === day).map(({ c, newest }) => (
              <li key={c.id} className="nd-row py-1.5!" data-testid="setting-change">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="[overflow-wrap:anywhere]">
                    {longLabel(c.name, kinds.get(c.name)?.service)} <span className="text-sub">{changeText(c, kinds)}{c.undo && ` (${t('serverSettings.undone')})`}</span>
                  </span>
                  <span className="text-xs leading-5 text-sub">
                    {c.by?.name || t('serverSettings.gonePerson')}, {new Date(c.at).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', hour12: false })}
                  </span>
                </span>
                {newest && (
                  <Button size="sm" variant="quiet" icon={<UndoIcon size={13} />} onClick={() => undo(c)}>
                    {t('serverSettings.undo')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Group>
      ))}
      {next !== null && onMore && (
        <div className="flex justify-center pt-4">
          <Button size="sm" onClick={() => onMore(next, names)}>{t('serverSettings.more')}</Button>
        </div>
      )}
    </>
  )
}

export function SettingChanges() {
  const t = useT()
  const settings = useServerSettings().data?.settings
  const undo = useUndoChange()
  const [pages, setPages] = useState<{ before: number | null; seen: ReadonlySet<string> }[]>([{ before: null, seen: new Set() }])
  const ask = useAsk(t('serverSettings.undo'))
  if (!settings) return null
  const kinds: Kinds = new Map(settings.map((s) => [s.name, s]))
  return (
    <>
      {ask.error && (
        <div className="mb-4">
          <Notice tone="danger">{ask.error}</Notice>
        </div>
      )}
      {pages.map((p, i) => (
        <Page
          key={p.before ?? 0}
          before={p.before}
          kinds={kinds}
          seen={p.seen}
          onMore={i === pages.length - 1 ? (before, seen) => setPages([...pages, { before, seen }]) : null}
          undo={(c) => ask.start((proof) => undo.mutateAsync({ id: c.id, ...proof }), !!settings.find((s) => s.name === c.name)?.confirm)}
        />
      ))}
      {ask.dialog}
    </>
  )
}
