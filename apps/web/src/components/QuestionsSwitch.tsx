import { useState } from 'react'
import { useT } from '../i18n'
import { useQuestionSettings, useSetQuestions } from '../questionsApi'

/** May this connection of mine ask me questions (docs/adr/3071-*)? One line of a connection in Settings > Connections. */
export function QuestionsSwitch({ connection }: { connection: string }) {
  const t = useT()
  const settings = useQuestionSettings()
  const set = useSetQuestions()
  // what was just pressed, until the server has answered
  const [asked, setAsked] = useState<boolean | null>(null)
  if (!settings.data) return null
  const on = asked ?? !settings.data.off.includes(connection)
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <label className="flex w-fit items-center gap-1.5 text-xs text-sub pointer-coarse:min-h-11">
        <input
          type="checkbox"
          checked={on}
          disabled={asked !== null}
          onChange={(e) => {
            setAsked(e.target.checked)
            set.mutate({ connection, on: e.target.checked }, { onSettled: () => setAsked(null) })
          }}
          data-testid="questions-switch"
        />
        {t('questions.allow')}
      </label>
      {set.isError && <span className="text-xs text-red-600 dark:text-red-400">{t('questions.allowFailed')}</span>}
    </div>
  )
}
