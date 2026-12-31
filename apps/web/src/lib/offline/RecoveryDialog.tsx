import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useWorkspaces } from '../../api'
import { Modal } from '../../components/Modal'
import { Spinner } from '../../components/Spinner'
import { Button, buttonClass } from '../../components/ui/Button'
import { Choice as Option } from '../../components/ui/Field'
import { RowText } from '../../components/ui/Group'
import { useT } from '../../i18n'
import type { Choice, Clash } from './revive'
import { listRecovery } from './runtime'
import type { RecoveryItem } from './store'

type Outcome =
  | { state: 'working' }
  | { state: 'merged' }
  | { state: 'copied'; to: string }
  | { state: 'ask'; clashes: Clash[] }
  | { state: 'failed'; why: string }

/** Brings every recovery item back as it opens and asks only about paragraphs both sides changed (docs/adr/3044-*). */
export function RecoveryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  return (
    <Modal open={open} onClose={onClose} title={t('offline.reviveTitle')} size="md">
      <Revival onClose={onClose} />
    </Modal>
  )
}

function Revival({ onClose }: { onClose: () => void }) {
  const t = useT()
  const workspaces = useWorkspaces().data
  const [items, setItems] = useState<RecoveryItem[] | null>(null)
  const [outcome, setOutcome] = useState<Record<string, Outcome>>({})
  const [picks, setPicks] = useState<Record<string, Choice>>({})
  const started = useRef(false)

  const bringBack = async (item: RecoveryItem, choose?: ReadonlyMap<string, Choice>) => {
    const say = (o: Outcome) => setOutcome((all) => ({ ...all, [item.id]: o }))
    say({ state: 'working' })
    try {
      const { reviveItem } = await import('./recovery')
      const r = await reviveItem(item, workspaces ?? [], choose)
      say(r.kind === 'merged' ? { state: 'merged' } : r.kind === 'copied' ? { state: 'copied', to: `/w/${r.wsId}/p/${r.pageId}` } : { state: 'ask', clashes: r.clashes })
    } catch (err) {
      say({ state: 'failed', why: err instanceof TypeError || (err as Error)?.constructor?.name === 'CheckUnavailable' ? t('offline.noConnection') : String((err as Error)?.message ?? err) })
    }
  }

  useEffect(() => {
    if (started.current || !workspaces) return
    started.current = true
    void (async () => {
      const list = await listRecovery()
      setItems(list)
      // oldest first, one after another: two items may be of the same page
      for (const it of [...list].reverse()) await bringBack(it)
    })()
    // once, with the workspaces there
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaces])

  if (!items) return <Spinner size={18} />
  const asks = items.filter((it) => outcome[it.id]?.state === 'ask')
  const choices = (clashes: Clash[]) => new Map(clashes.map((c) => [c.id, picks[c.id] ?? 'both'] as const))
  return (
    <div>
      <ul className="flex flex-col gap-1" aria-live="polite">
        {items.map((it) => {
          const o = outcome[it.id]
          const to = o?.state === 'merged' ? `/w/${it.wsId}/p/${it.pageId}` : o?.state === 'copied' ? o.to : null
          return (
            <li key={it.id} data-testid="offline-revived" data-state={o?.state ?? 'waiting'}>
              <div className="nd-row px-0!">
                <RowText
                  title={it.title || t('common.untitled')}
                  sub={
                    o?.state === 'merged'
                      ? t('offline.revived')
                      : o?.state === 'copied'
                        ? t('offline.revivedCopy')
                        : o?.state === 'ask'
                          ? t(it.reason === 'both' ? 'offline.reviveAskCards' : 'offline.reviveAsk', { count: o.clashes.length })
                          : o?.state === 'failed'
                            ? o.why
                            : undefined
                  }
                />
                {(!o || o.state === 'working') && <Spinner size={14} />}
                {to && (
                  <Link to={to} onClick={onClose} className={buttonClass('default', 'sm')}>
                    {t('common.open')}
                  </Link>
                )}
              </div>
              {o?.state === 'ask' &&
                o.clashes.map((c) => (
                  <fieldset key={c.id} className="mb-2 flex flex-col gap-0.5">
                    <legend className="sr-only">{c.mine}</legend>
                    {(
                      [
                        ['mine', t('offline.pickMine'), c.mine],
                        ['current', t('offline.pickCurrent'), c.current ?? t('offline.pickGone')],
                        ['both', t('offline.pickBoth'), ''],
                      ] as [Choice, string, string][]
                    ).map(([value, label, text]) => (
                      <Option
                        key={value}
                        name={`clash-${c.id}`}
                        checked={(picks[c.id] ?? 'both') === value}
                        onChange={() => setPicks((p) => ({ ...p, [c.id]: value }))}
                        title={label}
                        hint={text && <span className="line-clamp-6 text-sm [overflow-wrap:anywhere]">{text}</span>}
                      />
                    ))}
                  </fieldset>
                ))}
            </li>
          )
        })}
      </ul>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant={asks.length > 0 ? 'quiet' : 'default'} onClick={onClose}>
          {t('common.close')}
        </Button>
        {asks.length > 0 && (
          <Button
            variant="primary"
            onClick={() =>
              void (async () => {
                for (const it of asks) {
                  const o = outcome[it.id]
                  if (o.state === 'ask') await bringBack(it, choices(o.clashes))
                }
              })()
            }
          >
            {t('offline.applyPicks')}
          </Button>
        )}
      </div>
    </div>
  )
}
