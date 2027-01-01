import { useRef, useState } from 'react'
import { TASK_OUTCOMES } from '@inkling/shared'
import type { RowAgentEditDTO, RowClaimDTO, RowDTO, TaskOutcome } from '@inkling/shared'
import { useRowDetail, useWorkspaces } from '../../api'
import { fmtDate, useT } from '../../i18n'
import { isNow, nowText, useNowEnds } from '../../lib/agentNow'
import { claimLeft, useClaimClock, workerName } from '../../lib/rowClaim'
import { useReleaseRow } from '../../teamAgentsApi'
import { AgentIcon, ClockIcon, MessageIcon } from '../Icons'
import { Popover } from '../Popover'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Field'

// What agents have to do with a row, said quietly beside its name (docs/adr/3100-*): who is at work on it, and a question
// that waits for an answer. Never a lock: people edit the row as before.

function useClaimWords(c: RowClaimDTO) {
  const t = useT()
  const { ended, minutes } = claimLeft(c, useClaimClock())
  const worker = workerName(c.agent, c.run)
  const client = c.client ?? t('rowClaim.agent')
  const time = ended
    ? t('teamAgents.claimEnded', { time: fmtDate(c.expiresAt, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) })
    : t('teamAgents.claimLeft', { min: minutes })
  return { ended, time, worker, client, short: worker || client, all: [client, worker, time].filter(Boolean).join(' · ') }
}

const ICON = (ended: boolean, size: number) => (ended ? <ClockIcon size={size} className="shrink-0" /> : <AgentIcon size={size} className="shrink-0 text-accent" />)

function ClaimMark({ claim, wide }: { claim: RowClaimDTO; wide: boolean }) {
  const t = useT()
  const w = useClaimWords(claim)
  return (
    <span
      title={w.all}
      data-testid="row-claim"
      data-ended={w.ended || undefined}
      // the name gives way before the title of the row does
      className={`inline-flex h-5 min-w-5 shrink-[99] items-center gap-1 overflow-hidden text-xs font-normal leading-5 text-sub ${wide ? '' : 'max-w-36 rounded-full bg-hover px-1'}`}
    >
      {ICON(w.ended, 12)}
      <span aria-hidden className="truncate pr-0.5">
        {wide ? `${w.client} · ${w.time}` : w.short}
      </span>
      <span className="sr-only">
        {t('rowClaim.by')}: {w.all}
      </span>
    </span>
  )
}

/** For a minute after an agent changed the row: whose, and that it was just now (docs/adr/3182-*). It stands where the claim does, which says less. */
function NowMark({ edit, wide }: { edit: RowAgentEditDTO; wide: boolean }) {
  const t = useT()
  const text = nowText(edit)
  return (
    <span
      title={text}
      data-testid="row-agent-now"
      className={`inline-flex h-5 min-w-5 shrink-[99] items-center gap-1 overflow-hidden text-xs font-normal leading-5 text-ink ${wide ? '' : 'max-w-52 rounded-full bg-hover px-1 max-sm:shrink-0'}`}
    >
      {ICON(false, 12)}
      {/* on a phone the name of the row needs the room */}
      {!wide && (
        <span aria-hidden className="shrink-0 pr-0.5 sm:hidden">
          {t('agentNow.short')}
        </span>
      )}
      <span className={`truncate pr-0.5 ${wide ? '' : 'max-sm:sr-only'}`}>{text}</span>
    </span>
  )
}

/** Beside the name of a row in a table or a list. Nothing for most rows. `wide`: on a card, where a line is free, whose agent and for how long. */
export function RowMarks({ row, className = '', wide = false }: { row: Pick<RowDTO, 'claim' | 'openQuestions' | 'agentEdit'>; className?: string; wide?: boolean }) {
  const t = useT()
  const edit = row.agentEdit && isNow(row.agentEdit.at) ? row.agentEdit : null
  useNowEnds(edit ? [edit.at] : [])
  if (!row.claim && !row.openQuestions && !edit) return null
  const asked = row.openQuestions ? t('questions.onRow', { count: row.openQuestions }) : ''
  return (
    <span className={`flex ${row.openQuestions ? 'min-w-14' : 'min-w-5'} shrink-[99] items-center gap-1 ${className}`}>
      {row.openQuestions ? (
        <span title={asked} data-testid="row-question" className="inline-flex h-5 shrink-0 items-center gap-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
          <MessageIcon size={13} />
          <span aria-hidden>{wide ? `${t('teamRuns.questions')} ${row.openQuestions}` : row.openQuestions}</span>
          <span className="sr-only">{asked}</span>
        </span>
      ) : null}
      {edit ? <NowMark edit={edit} wide={wide} /> : row.claim && <ClaimMark claim={row.claim} wide={wide} />}
    </span>
  )
}

/** In the bar of an open row: the same mark, and pressed, who it is and the way to free the row. */
export function RowClaimButton({ wsId, rowId, collectionId }: { wsId: string; rowId: string; collectionId: string }) {
  const claim = useRowDetail(rowId, collectionId).data?.row.claim
  return claim ? <ClaimButton key={claim.expiresAt} wsId={wsId} rowId={rowId} claim={claim} /> : null
}

function ClaimButton({ wsId, rowId, claim }: { wsId: string; rowId: string; claim: RowClaimDTO }) {
  const t = useT()
  const w = useClaimWords(claim)
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [outcome, setOutcome] = useState<TaskOutcome | ''>('')
  const free = useReleaseRow(wsId)
  const role = useWorkspaces().data?.find((x) => x.id === wsId)?.role
  const mayFree = claim.samePerson || role === 'owner' || role === 'admin'
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-expanded={open}
        aria-label={`${t('rowClaim.by')}: ${w.all}`}
        title={w.all}
        onClick={() => setOpen((o) => !o)}
        data-testid="row-claim-button"
        className="nd-tap flex h-7 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-full bg-hover px-2 text-xs text-sub hover:text-ink"
      >
        {ICON(w.ended, 14)}
        <span className="hidden max-w-40 truncate sm:block">{w.short}</span>
      </button>
      {open && (
        <Popover anchorRef={ref} align="end" autoFocus onClose={() => setOpen(false)} className="w-80 p-3!">
          <div className="flex flex-col gap-3 text-sm text-ink">
            <div className="flex items-start gap-2.5">
              <span className="grid size-7 shrink-0 place-items-center rounded-md bg-hover text-sub">{ICON(w.ended, 16)}</span>
              <div className="min-w-0">
                <div className="font-medium [overflow-wrap:anywhere]">{w.worker ? `${w.client} · ${w.worker}` : w.client}</div>
                <div className="text-xs leading-5 text-sub">{[claim.person && t('rowClaim.of', { name: claim.person }), w.time].filter(Boolean).join(' · ')}</div>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-sub">{w.ended ? t('rowClaim.stopped') : t('rowClaim.free')}</p>
            {mayFree && (
              <>
                {/* how it went, for those who wait for it (docs/adr/3220-*) */}
                <div className="flex flex-col gap-1.5" data-testid="row-claim-outcome">
                  <span aria-hidden className="text-xs font-medium text-sub">
                    {t('taskEnd.how')}
                  </span>
                  <Segmented
                    label={t('taskEnd.how')}
                    value={outcome}
                    onChange={setOutcome}
                    options={[{ value: '' as const, label: t('taskEnd.none') }, ...TASK_OUTCOMES.map((o) => ({ value: o, label: t(`taskEnd.${o}`) }))]}
                    className="[&>button]:flex-1 [&>button]:px-2 [&>button]:text-xs"
                  />
                  <p className="text-xs leading-relaxed text-sub">{t(outcome ? 'taskEnd.told' : 'taskEnd.untold')}</p>
                </div>
                <Button size="sm" busy={free.isPending} onClick={() => free.mutate({ rowId, ...(outcome ? { outcome } : {}) }, { onSuccess: () => setOpen(false) })} data-testid="row-claim-free">
                  {t('teamAgents.release')}
                </Button>
              </>
            )}
          </div>
        </Popover>
      )}
    </>
  )
}
