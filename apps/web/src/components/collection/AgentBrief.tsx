import { useId, useState } from 'react'
import { Link } from 'react-router'
import type { CollectionField, TaskBoard } from '@inkling/shared'
import { useMe } from '../../api'
import { t as translate, useT } from '../../i18n'
import { agentBrief } from '../../lib/agentBrief'
import { toast } from '../../lib/toast'
import { AI_CONNECT_PATH } from '../../onboarding/firstSteps'
import { useAgentConnections } from '../../teamAgentsApi'
import { AgentIcon, CopyIcon } from '../Icons'
import { Button, buttonClass } from '../ui/Button'

// Over an agent task board on which no work has been split yet: what to paste to the agent that directs the others
// (docs/adr/3133-*). Afterwards the same text is in the menu of the board.

const textFor = (a: { wsId: string; pageId: string; board: TaskBoard; fields: CollectionField[]; goal: string }) =>
  agentBrief(translate, { board: a.board, fields: a.fields, goal: a.goal, url: `${window.location.origin}/w/${a.wsId}/p/${a.pageId}` })

/** False when the browser does not let us at the clipboard. */
export async function copyBrief(a: Parameters<typeof textFor>[0]): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(textFor(a))
    toast({ message: translate('agentBrief.copied') })
    return true
  } catch {
    return false
  }
}

export function AgentBrief({ wsId, pageId, board, fields }: { wsId: string; pageId: string; board: TaskBoard; fields: CollectionField[] }) {
  const t = useT()
  const id = useId()
  const [goal, setGoal] = useState('')
  const [shown, setShown] = useState(false)
  const me = useMe().data?.id
  const connections = useAgentConnections(wsId).data
  const none = !!connections && !connections.some((c) => c.userId === me)
  const a = { wsId, pageId, board, fields, goal }
  return (
    <form
      className="nd-panel mb-3 mt-2 flex flex-col gap-2.5 p-3! text-sm"
      data-testid="agent-brief"
      data-print-hide
      onSubmit={(e) => {
        e.preventDefault()
        // no clipboard: the text is there to be selected
        void copyBrief(a).then((ok) => !ok && setShown(true))
      }}
    >
      <label htmlFor={id} className="flex items-center gap-2 font-medium text-ink">
        <AgentIcon size={16} className="shrink-0 text-accent" />
        {t('agentBrief.title')}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input id={id} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={t('agentBrief.goalPlaceholder')} className="nd-field min-w-0 flex-1" data-testid="agent-brief-goal" />
        <Button type="submit" icon={<CopyIcon size={14} />} data-testid="agent-brief-copy">
          {t('agentBrief.copy')}
        </Button>
      </div>
      <div className="-my-1 flex items-center gap-1">
        <Button size="sm" variant="quiet" className="-ml-1.5" aria-expanded={shown} onClick={() => setShown((v) => !v)}>
          {t(shown ? 'agentBrief.hide' : 'agentBrief.show')}
        </Button>
        {none && (
          <Link to={AI_CONNECT_PATH} className={`${buttonClass('quiet', 'sm')} ml-auto`}>
            {t('getStarted.item.ai')}
          </Link>
        )}
      </div>
      {shown && (
        <pre className="max-h-80 select-text overflow-auto whitespace-pre-wrap rounded-md bg-hover p-3 font-sans text-xs leading-relaxed text-ink [overflow-wrap:anywhere]" data-testid="agent-brief-text">
          {textFor(a)}
        </pre>
      )}
    </form>
  )
}
