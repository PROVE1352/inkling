import { useNavigate } from 'react-router'
import type { DueItemDTO } from '@inkling/shared'
import { canComplete, itemHref, itemSource, KIND_LABEL, relativeDateLabel } from '../lib/dateItems'
import { useT } from '../i18n'
import { CheckIcon, CheckSquareIcon, DatabaseIcon, FileTextIcon } from './Icons'
import { RowText } from './ui/Group'

const KIND_ICON = { row: DatabaseIcon, page: FileTextIcon, daily: FileTextIcon, task: CheckSquareIcon }

// One thing that is due, on the due screen and on the workspace home: tick it, or open where it stands.
// `date` is left out where the group's name already says it (Today, Tomorrow); `short` is one line, with where it
// stands at the end.
export function DueRow({
  item,
  wsId,
  onToggle,
  date = true,
  short = false,
}: {
  item: DueItemDTO
  wsId: string
  onToggle: (item: DueItemDTO) => void
  date?: boolean
  short?: boolean
}) {
  const navigate = useNavigate()
  const t = useT()
  const completable = canComplete(item)
  const Kind = KIND_ICON[item.kind]
  return (
    <li className="nd-row nd-row-press" data-testid="due-item" data-kind={item.kind}>
      {completable ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={item.done}
          aria-label={item.done ? t('due.markUndone', { title: item.title }) : t('due.markDone', { title: item.title })}
          onClick={() => onToggle(item)}
          className={`nd-tap mx-px flex size-[1.125rem] shrink-0 items-center justify-center rounded-[0.3125rem] border-[1.5px] ${
            item.done ? 'border-transparent bg-accent text-white' : 'border-sub/60 hover:border-accent'
          }`}
        >
          {item.done && <CheckIcon size={12} />}
        </button>
      ) : (
        // Row that can't be checked (collection has no checkbox field): what it is, instead of a box
        <span className="flex w-5 shrink-0 justify-center text-sub" title={t('due.noCheckboxField')}>
          <Kind size={15} />
        </span>
      )}
      <button type="button" onClick={() => navigate(itemHref(wsId, item))} className="nd-row-main">
        <RowText
          done={item.done}
          title={`${item.kind !== 'task' && item.icon ? `${item.icon} ` : ''}${item.title || t('common.untitled')}`}
          sub={
            !short && (
              <>
                {completable && <Kind size={12} className="shrink-0" />}
                <span className="sr-only">{`, ${KIND_LABEL[item.kind]}, `}</span>
                <span className="truncate">{itemSource(item)}</span>
              </>
            )
          }
        />
        {short && <span className="ml-2 max-w-[35%] shrink-0 truncate text-xs text-sub">{itemSource(item)}</span>}
      </button>
      {date && (
        <span title={item.date} className={`shrink-0 text-xs ${item.section === 'overdue' && !item.done ? 'font-medium text-red-600' : 'text-sub'}`}>
          {relativeDateLabel(item.date)}
        </span>
      )}
    </li>
  )
}
