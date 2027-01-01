import type { ClaimEnd, TaskState, TimelineItemDTO } from '@inkling/shared'
import { t, type TKey } from '../i18n'
import { claimLeft } from './rowClaim'

// What one AI did (docs/adr/3221-*, 3223-*), in words: only what was written down, nothing about what it thought or is about to do.

const CLAIM_END: Record<ClaimEnd, TKey> = {
  released: 'agentTimeline.released',
  revoked: 'agentTimeline.revoked',
  lapsed: 'agentTimeline.lapsed',
  gone: 'agentTimeline.gone',
  demoted: 'agentTimeline.demoted',
}
const SUGGESTED: Record<Extract<TimelineItemDTO, { kind: 'suggested' }>['status'], TKey> = {
  open: 'agentTimeline.suggestOpen',
  accepted: 'agentTimeline.suggestAccepted',
  rejected: 'agentTimeline.suggestRejected',
  superseded: 'agentTimeline.suggestSuperseded',
  withdrawn: 'agentTimeline.suggestWithdrawn',
}

function edited(i: Extract<TimelineItemDTO, { kind: 'edited' }>): string {
  const edits = i.count - (i.created ? 1 : 0)
  const count = !edits ? '' : i.reverted ? t('agentTimeline.editsReverted', { count: edits, reverted: i.reverted }) : t('agentTimeline.edits', { count: edits })
  const where = i.places.join(', ')
  return [ruleMark(i), i.created && t('agentTimeline.created'), count, where && i.morePlaces ? t('agentTimeline.places', { where, more: i.morePlaces }) : where].filter(Boolean).join(' · ')
}

/** A page of rules for AIs, unless its title says so already. */
const ruleMark = (i: { rule?: true; pageTitle: string }) => i.rule && i.pageTitle.trim() !== t('agentTimeline.rule') && t('agentTimeline.rule')

/** The grey line under the name of the page. `now`: a claim runs out without a write. */
export function timelineLine(i: TimelineItemDTO, now: number): string {
  switch (i.kind) {
    case 'edited':
      return edited(i)
    case 'rowsAdded':
      return i.count > 1 ? t('agentTimeline.rowsAdded', { count: i.count }) : t('agentTimeline.rowAdded')
    case 'status':
      return i.state === 'done' ? t('agentTimeline.toDone') : t('agentTimeline.toStatus', { name: i.name })
    case 'ended':
      return i.outcome === 'done' ? t('agentTimeline.endedDone') : t('agentTimeline.ended', { outcome: t(`taskEnd.${i.outcome}`) })
    case 'claimed': {
      const left = i.expiresAt ? claimLeft({ ended: false, expiresAt: i.expiresAt }, now) : null
      const how = left ? (left.ended ? t('agentTimeline.lapsed') : `${t('agentTimeline.holding')} · ${t('teamAgents.claimLeft', { min: left.minutes })}`) : t(i.end ? CLAIM_END[i.end] : 'agentTimeline.taken')
      return i.anchor ? `§${i.anchor} · ${how}` : how
    }
    case 'asked':
      return t(i.answer ? 'agentTimeline.answered' : 'agentTimeline.asked')
    case 'suggested': {
      const where = i.heading.split(' › ').at(-1)
      return [ruleMark(i), t(SUGGESTED[i.status]), where].filter(Boolean).join(' · ')
    }
  }
}

/** What opens under the row, if there is anything to open. */
export const opensMore = (i: TimelineItemDTO): boolean => i.kind === 'asked' || (i.kind === 'status' && (!!i.evidence || !!i.sources?.length))

export type TimelineMark = 'claim' | 'done' | 'back' | 'time' | 'question' | 'rows' | 'edit'
export function timelineMark(i: TimelineItemDTO): TimelineMark {
  if (i.kind === 'asked') return 'question'
  if (i.kind === 'rowsAdded') return 'rows'
  if (i.kind === 'ended') return i.outcome === 'done' ? 'done' : 'back'
  if (i.kind === 'claimed') return i.end === 'lapsed' ? 'time' : i.end ? 'back' : 'claim'
  return i.kind === 'status' && (i.state satisfies TaskState) === 'done' ? 'done' : 'edit'
}

/** When it began, when that is another minute than when it ended. */
export function timelineFrom(i: TimelineItemDTO): string | null {
  const from = 'from' in i ? i.from : undefined
  return from && from.slice(0, 16) !== i.at.slice(0, 16) ? from : null
}
