import type { FlowTask } from '../components/flow/FlowCard'
import { claimLeft } from './rowClaim'

/**
 * A task somebody's agent has in hand is being worked on, also while its status still says "to do": an agent claims first and writes the
 * status after. When the claim has ended the status speaks again. The same objects for tasks this changes nothing about.
 */
export function withTaken(tasks: FlowTask[], word: string, now: number): FlowTask[] {
  return tasks.map((x) => (x.claim && (x.state === 'ready' || x.state === 'waiting') && !claimLeft(x.claim, now).ended ? { ...x, state: 'doing', word } : x))
}
