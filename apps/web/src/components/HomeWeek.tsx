import { Link } from 'react-router'
import type { DueResponseDTO } from '@inkling/shared'
import { fmtDate, parseYmd, useT } from '../i18n'
import { itemHref, itemKey, itemSource } from '../lib/dateItems'
import { shownOf, weekOf } from '../lib/homeWeek'
import { buttonClass } from './ui/Button'
import { Group } from './ui/Group'

/** Lines in one day. */
const IN_A_DAY = 3
const NOTE = 'mt-1.5 block w-fit rounded-md px-2 py-0.5 text-xs leading-snug hover:underline pointer-coarse:py-2'

// What is due from today on for seven days (docs/adr/3233-*), a box for each day; where there is no room for seven, the days that have something, one
// under the other. What is late is counted in today's box. Without anything due or late it is not there.
export function HomeWeek({ wsId, due }: { wsId: string; due: DueResponseDTO | undefined }) {
  const t = useT()
  const late = due?.counts.overdue ?? 0
  const days = due ? weekOf(due) : []
  if (!late && !days.some((d) => d.items.length)) return null
  const all = `/w/${wsId}/due`
  return (
    <Group
      strong
      title={t('home.week')}
      testId="home-week"
      action={
        <Link to={all} className={buttonClass('quiet', 'sm')}>
          {t('home.dueAll')}
        </Link>
      }
    >
      <ul className="flex flex-col gap-0.5 @2xl:grid @2xl:grid-cols-7 @2xl:gap-1">
        {days.map(({ date, items }, i) => {
          const day = parseYmd(date)!
          const today = i === 0
          const { shown, more } = shownOf(items, IN_A_DAY)
          const empty = !items.length && !(today && late)
          return (
            <li
              key={date}
              data-testid="home-day"
              data-date={date}
              className={`min-w-0 rounded-[calc(var(--radius-lg)-0.375rem)] px-2.5 py-2 @2xl:block @2xl:min-h-[5.75rem] ${empty ? 'hidden' : 'flex gap-2.5'} ${today ? 'bg-accent-soft' : ''}`}
            >
              <h3
                aria-label={`${fmtDate(day, { month: 'long', day: 'numeric', weekday: 'long' })}${today ? `, ${t('common.today')}` : ''}`}
                className={`flex w-13 shrink-0 items-baseline gap-1.5 pt-0.5 text-xs @max-2xl:pointer-coarse:pt-1.5 @2xl:w-auto @2xl:pt-0 ${today ? 'text-accent' : 'text-sub'}`}
              >
                <span className={`text-[0.9375rem] font-semibold tabular-nums ${today ? '' : 'text-ink'}`}>{day.getDate()}</span>
                {today ? t('common.today') : fmtDate(day, { weekday: 'short' })}
              </h3>
              <div className="-mt-1.5 flex min-w-0 flex-1 flex-col @2xl:mt-0">
                {today && late > 0 && (
                  <Link to={all} className={`${NOTE} font-medium text-red-600`} data-testid="home-overdue">
                    {t('home.overdue', { count: late })}
                  </Link>
                )}
                {shown.map((x) => (
                  <Link
                    key={itemKey(x)}
                    to={itemHref(wsId, x)}
                    title={`${x.title || t('common.untitled')} · ${itemSource(x)}`}
                    data-testid="home-due-item"
                    className={`mt-1.5 block rounded-md px-2 py-1 text-xs leading-snug text-ink hover:underline pointer-coarse:py-2 ${today ? 'bg-panel dark:bg-ground' : 'bg-ground'}`}
                  >
                    <span className="line-clamp-2 break-words">{x.title || t('common.untitled')}</span>
                  </Link>
                ))}
                {more > 0 && (
                  <Link to={all} className={`${NOTE} text-sub`}>
                    {t('home.more', { count: more })}
                  </Link>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </Group>
  )
}
