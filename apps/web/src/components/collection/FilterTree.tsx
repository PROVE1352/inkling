// The condition editor: all / any, NOT and one level of groups (docs/adr/2142-*). A view's filter
// (ViewSettings) and an automation's condition (AutomationEditor, docs/adr/2812-*) are the same tree and
// are edited by the same rows. The caller stores what it gets; `tidyFilterTree` has run on it.
import type { ReactNode } from 'react'
import type { CollectionField, FilterCondition, FilterGroup, FilterOp, MemberDTO, ViewFilter, ViewFilterItem } from '@inkling/shared'
import { VIEW_FILTER_MAX_ITEMS, formatUniqueId, isFilterGroup, isPersonLikeType, isTimestampType } from '@inkling/shared'
import { t, type TKey } from '../../i18n'
import { needsValue, opsForType, tidyFilterTree } from '../../lib/filterTree'
import { VOTE_FILTERS, voteCondition, voteFilterOf, type VoteFilter } from '../../lib/votes'
import { PlusIcon, XIcon } from '../Icons'

// Dictionary keys, translated at render (never call t() at module level).
const OP_LABEL_KEY: Record<FilterOp, TKey> = {
  contains: 'filter.opContains',
  eq: 'filter.opEq',
  ne: 'filter.opNe',
  empty: 'filter.opEmpty',
  notEmpty: 'filter.opNotEmpty',
  gt: 'filter.opGt',
  lt: 'filter.opLt',
}

export function FilterTree({
  tree,
  fields,
  members,
  title,
  emptyText,
  addText,
  forViewer = true,
  onChange,
}: {
  tree: ViewFilter
  fields: CollectionField[]
  members?: MemberDTO[]
  /** heading of the block; the all / any choice sits on its line */
  title: ReactNode
  emptyText: string
  addText: string
  /** false: nobody looks at the rows (an automation), so "I voted" is not offered (docs/adr/2900-*) */
  forViewer?: boolean
  onChange: (next: ViewFilter) => void
}) {
  const byId = new Map(fields.map((f) => [f.id, f]))
  const setTree = (next: ViewFilter) => onChange(tidyFilterTree(next))
  /** a new condition on a property; a vote starts at "at least 1" */
  const startOn = (f: CollectionField): FilterCondition => (f.type === 'votes' ? voteCondition(f.id, 'atLeast', 1) : { fieldId: f.id, op: opsForType(f.type)[0] })
  const newCondition = (): FilterCondition | null => (fields[0] ? startOn(fields[0]) : null)
  const setItem = (i: number, item: ViewFilterItem) =>
    setTree({ ...tree, items: tree.items.map((x, j) => (j === i ? item : x)) })
  const removeItem = (i: number) => setTree({ ...tree, items: tree.items.filter((_, j) => j !== i) })
  const addFilter = () => {
    const c = newCondition()
    if (c && tree.items.length < VIEW_FILTER_MAX_ITEMS) setTree({ ...tree, items: [...tree.items, c] })
  }
  const addGroup = () => {
    const c = newCondition()
    if (c && tree.items.length < VIEW_FILTER_MAX_ITEMS)
      setTree({ ...tree, items: [...tree.items, { mode: 'or', items: [c] }] })
  }

  const renderFilterValue = (
    field: CollectionField,
    op: FilterOp,
    value: string | number | boolean | undefined,
    setValue: (value: string | number | boolean) => void,
  ) => {
    // Wide: the operator and the value stand in the same columns in every row. Narrow (a phone, the view's
    // panel): they are the second line, so the name of the property is not squeezed to one letter.
    if (!needsValue(op)) return <span aria-hidden className="hidden w-32 shrink-0 @sm:block" />
    const cls =
      'rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent order-2 min-w-0 grow basis-0 @sm:order-none @sm:w-32 @sm:flex-none'
    if (field.type === 'select' || field.type === 'multiSelect') {
      return (
        <select
          aria-label={field.name}
          value={String(value ?? '')}
          onChange={(e) => setValue(e.target.value)}
          className={cls}
        >
          <option value="">{t('filter.choose')}</option>
          {(field.options ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )
    }
    if (isPersonLikeType(field.type)) {
      return (
        <select
          aria-label={field.name}
          value={String(value ?? '')}
          onChange={(e) => setValue(e.target.value)}
          className={cls}
        >
          <option value="">{t('filter.choose')}</option>
          {(members ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      )
    }
    if (field.type === 'checkbox') {
      return (
        <select
          aria-label={field.name}
          value={value ? 'true' : 'false'}
          onChange={(e) => setValue(e.target.value === 'true')}
          className={cls}
        >
          <option value="true">{t('filter.checked')}</option>
          <option value="false">{t('filter.unchecked')}</option>
        </select>
      )
    }
    return (
      <input
        aria-label={field.name}
        type={field.type === 'number' || field.type === 'votes' ? 'number' : field.type === 'date' || isTimestampType(field.type) ? 'date' : 'text'}
        value={value === undefined ? '' : String(value)}
        // an ID is typed as shown ("TASK-12"); the filter reads the number out of it
        placeholder={field.type === 'uniqueId' ? formatUniqueId(field, 12) : undefined}
        onChange={(e) => setValue(field.type === 'number' || field.type === 'votes' ? Number(e.target.value) : e.target.value)}
        className={cls}
      />
    )
  }

  const SMALL_SELECT =
    'rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent'
  const notButton = (on: boolean | undefined, toggle: () => void) => (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={!!on}
      title={t('filter.notTitle')}
      className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-1 text-xs ${
        on ? 'border-accent bg-accent-soft text-accent' : 'border-line text-sub hover:bg-hover'
      }`}
    >
      {t('filter.not')}
    </button>
  )
  const modeSelect = (mode: 'and' | 'or', set: (m: 'and' | 'or') => void) => (
    <select aria-label={t('filter.match')} value={mode} onChange={(e) => set(e.target.value as 'and' | 'or')} className={SMALL_SELECT}>
      <option value="and">{t('filter.all')}</option>
      <option value="or">{t('filter.any')}</option>
    </select>
  )
  const conditionRow = (
    key: string | number,
    flt: FilterCondition,
    set: (c: FilterCondition) => void,
    remove: () => void,
  ) => {
    const field = byId.get(flt.fieldId)
    const ops = field ? opsForType(field.type) : (['contains'] as FilterOp[])
    const votes = field?.type === 'votes' ? voteFilterOf(flt) : null
    return (
      <div key={key} className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label={t('automation.field')}
          value={flt.fieldId}
          onChange={(e) => {
            const nf = byId.get(e.target.value)
            // "not" is among a vote's own words
            set({ ...(nf ? startOn(nf) : { fieldId: e.target.value, op: 'contains' as const }), ...(flt.not && nf?.type !== 'votes' && field?.type !== 'votes' ? { not: true } : {}) })
          }}
          // room for "not" and the remove button on the first line; a vote has no "not"
          className={`min-w-0 grow ${votes ? 'basis-[calc(100%-2.5rem)]' : 'basis-[calc(100%-5.5rem)]'} rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent @sm:basis-0`}
        >
          {fields.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        {votes ? (
          <>
            <select
              aria-label={t('automation.conditionOp')}
              value={votes.kind}
              onChange={(e) => set(voteCondition(flt.fieldId, e.target.value as VoteFilter, votes.n))}
              className={`${SMALL_SELECT} order-2 min-w-0 grow basis-0 @sm:order-none @sm:w-24 @sm:flex-none`}
            >
              {VOTE_FILTERS.filter((k) => forViewer || k === votes.kind || (k !== 'mine' && k !== 'notMine')).map((k) => (
                <option key={k} value={k}>
                  {t(`filter.votes.${k}` as TKey)}
                </option>
              ))}
            </select>
            {(votes.kind === 'atLeast' || votes.kind === 'atMost') && (
              <input
                type="number"
                min={0}
                value={votes.n}
                aria-label={field!.name}
                onChange={(e) => set(voteCondition(flt.fieldId, votes.kind, Math.max(0, Math.floor(Number(e.target.value)))))}
                className={`${SMALL_SELECT} order-3 min-w-0 grow basis-0 @sm:order-none @sm:w-16 @sm:flex-none`}
              />
            )}
          </>
        ) : (
          <>
            {notButton(flt.not, () => {
              const { not, ...rest } = flt
              set(not ? rest : { ...rest, not: true })
            })}
            <select aria-label={t('automation.conditionOp')} value={flt.op} onChange={(e) => set({ ...flt, op: e.target.value as FilterOp })} className={`${SMALL_SELECT} order-2 min-w-0 grow basis-0 @sm:order-none @sm:w-24 @sm:flex-none`}>
              {ops.map((op) => (
                <option key={op} value={op}>
                  {t(OP_LABEL_KEY[op])}
                </option>
              ))}
            </select>
            {field && renderFilterValue(field, flt.op, flt.value, (value) => set({ ...flt, value }))}
          </>
        )}
        <button
          type="button"
          onClick={remove}
          aria-label={t('filter.remove')}
          className="order-1 rounded p-1 text-sub @sm:order-none hover:bg-hover hover:text-red-600"
        >
          <XIcon size={13} />
        </button>
      </div>
    )
  }
  const groupBox = (i: number, g: FilterGroup) => {
    const setGroup = (next: FilterGroup) => (next.items.length ? setItem(i, next) : removeItem(i))
    return (
      <div key={i} className="rounded-md border border-line bg-side/30 p-1.5">
        <div className="mb-1 flex items-center gap-1.5 text-xs text-sub">
          <span className="font-medium">{t('filter.groupLabel')}</span>
          {notButton(g.not, () => {
            const { not, ...rest } = g
            setGroup(not ? rest : { ...rest, not: true })
          })}
          {g.items.length > 1 && modeSelect(g.mode, (mode) => setGroup({ ...g, mode }))}
          <button
            type="button"
            onClick={() => removeItem(i)}
            aria-label={t('filter.removeGroup')}
            title={t('filter.removeGroup')}
            className="ml-auto rounded p-1 text-sub hover:bg-hover hover:text-red-600"
          >
            <XIcon size={13} />
          </button>
        </div>
        <div className="flex flex-col gap-1.5">
          {g.items.map((c, j) =>
            conditionRow(
              j,
              c,
              (nc) => setGroup({ ...g, items: g.items.map((x, k) => (k === j ? nc : x)) }),
              () => setGroup({ ...g, items: g.items.filter((_, k) => k !== j) }),
            ),
          )}
        </div>
        <button
          type="button"
          disabled={g.items.length >= VIEW_FILTER_MAX_ITEMS}
          onClick={() => {
            const c = newCondition()
            if (c) setGroup({ ...g, items: [...g.items, c] })
          }}
          className="mt-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-sub hover:bg-hover hover:text-ink disabled:opacity-40"
        >
          <PlusIcon size={11} /> {t('filter.addToGroup')}
        </button>
      </div>
    )
  }

  return (
    <div data-filter-tree className="@container">
      <div className="mb-1 flex items-center gap-1.5">
        {title}
        {/* all / any only means something with two or more items */}
        {tree.items.length > 1 && (
          <span className="ml-auto flex items-center gap-1 text-xs text-sub">
            {t('filter.match')} {modeSelect(tree.mode, (mode) => setTree({ ...tree, mode }))}
          </span>
        )}
      </div>
      {tree.items.length === 0 && <p className="text-xs text-sub">{emptyText}</p>}
      <div className="flex flex-col gap-1.5">
        {tree.items.map((item, i) =>
          isFilterGroup(item)
            ? groupBox(i, item)
            : conditionRow(i, item, (c) => setItem(i, c), () => removeItem(i)),
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-1">
        <button
          type="button"
          onClick={addFilter}
          disabled={tree.items.length >= VIEW_FILTER_MAX_ITEMS}
          className="flex items-center gap-1 rounded px-1.5 py-1 text-xs text-sub hover:bg-hover hover:text-ink disabled:opacity-40"
        >
          <PlusIcon size={12} /> {addText}
        </button>
        <button
          type="button"
          onClick={addGroup}
          disabled={tree.items.length >= VIEW_FILTER_MAX_ITEMS}
          className="flex items-center gap-1 rounded px-1.5 py-1 text-xs text-sub hover:bg-hover hover:text-ink disabled:opacity-40"
        >
          <PlusIcon size={12} /> {t('filter.addGroup')}
        </button>
      </div>
    </div>
  )
}
