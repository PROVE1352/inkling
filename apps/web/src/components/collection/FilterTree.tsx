// The condition editor: all / any, NOT and one level of groups (docs/adr/2142-*). A view's filter
// (ViewSettings) and an automation's condition (AutomationEditor, docs/adr/2812-*) are the same tree and
// are edited by the same rows. The caller stores what it gets; `tidyFilterTree` has run on it.
import type { ReactNode } from 'react'
import type { CollectionField, FilterCondition, FilterGroup, FilterOp, MemberDTO, ViewFilter, ViewFilterItem } from '@inkling/shared'
import { VIEW_FILTER_MAX_ITEMS, formatUniqueId, isFilterGroup, isPersonLikeType, isTimestampType } from '@inkling/shared'
import { t, type TKey } from '../../i18n'
import { needsValue, opsForType, tidyFilterTree } from '../../lib/filterTree'
import { VOTE_FILTERS, voteCondition, voteFilterOf, type VoteFilter } from '../../lib/votes'
import { XIcon } from '../Icons'
import { IconButton } from '../ui/Button'
import { PANEL_FIELD, PanelAdd, PanelSection } from './panel'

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
  /** what no condition means, where it is not plain */
  emptyText?: string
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
    if (!needsValue(op)) return <span aria-hidden className="hidden w-36 shrink-0 @sm:block" />
    const cls =
      `${PANEL_FIELD} order-2 grow basis-0 @sm:order-none @sm:w-36 @sm:flex-none`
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

  const notButton = (on: boolean | undefined, toggle: () => void) => (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={!!on}
      title={t('filter.notTitle')}
      className="nd-db-toggle"
    >
      {t('filter.not')}
    </button>
  )
  const modeSelect = (mode: 'and' | 'or', set: (m: 'and' | 'or') => void) => (
    <select aria-label={t('filter.match')} value={mode} onChange={(e) => set(e.target.value as 'and' | 'or')} className={PANEL_FIELD}>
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
          className={`min-w-0 grow ${votes ? 'basis-[calc(100%-3rem)]' : 'basis-[calc(100%-7rem)]'} ${PANEL_FIELD} @sm:basis-0`}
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
              className={`${PANEL_FIELD} order-2 min-w-0 grow basis-0 @sm:order-none @sm:w-24 @sm:flex-none`}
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
                className={`${PANEL_FIELD} order-3 min-w-0 grow basis-0 @sm:order-none @sm:w-16 @sm:flex-none`}
              />
            )}
          </>
        ) : (
          <>
            {notButton(flt.not, () => {
              const { not, ...rest } = flt
              set(not ? rest : { ...rest, not: true })
            })}
            <select aria-label={t('automation.conditionOp')} value={flt.op} onChange={(e) => set({ ...flt, op: e.target.value as FilterOp })} className={`${PANEL_FIELD} order-2 min-w-0 grow basis-0 @sm:order-none @sm:w-24 @sm:flex-none`}>
              {ops.map((op) => (
                <option key={op} value={op}>
                  {t(OP_LABEL_KEY[op])}
                </option>
              ))}
            </select>
            {field && renderFilterValue(field, flt.op, flt.value, (value) => set({ ...flt, value }))}
          </>
        )}
        <IconButton label={t('filter.remove')} onClick={remove} className="order-1 @sm:order-none">
          <XIcon size={14} />
        </IconButton>
      </div>
    )
  }
  const groupBox = (i: number, g: FilterGroup) => {
    const setGroup = (next: FilterGroup) => (next.items.length ? setItem(i, next) : removeItem(i))
    return (
      <div key={i} className="nd-db-inset">
        <div className="flex items-center gap-1.5 text-xs text-sub">
          <span className="font-medium">{t('filter.groupLabel')}</span>
          {notButton(g.not, () => {
            const { not, ...rest } = g
            setGroup(not ? rest : { ...rest, not: true })
          })}
          {g.items.length > 1 && modeSelect(g.mode, (mode) => setGroup({ ...g, mode }))}
          <IconButton label={t('filter.removeGroup')} onClick={() => removeItem(i)} className="ml-auto">
            <XIcon size={14} />
          </IconButton>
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
        <PanelAdd
          disabled={g.items.length >= VIEW_FILTER_MAX_ITEMS}
          onClick={() => {
            const c = newCondition()
            if (c) setGroup({ ...g, items: [...g.items, c] })
          }}
        >
          {t('filter.addToGroup')}
        </PanelAdd>
      </div>
    )
  }

  return (
    <div data-filter-tree className="@container">
      <PanelSection
        title={title}
        // all / any only means something with two or more items
        end={tree.items.length > 1 && modeSelect(tree.mode, (mode) => setTree({ ...tree, mode }))}
      >
        {tree.items.length === 0 && emptyText && <p className="text-sm text-sub">{emptyText}</p>}
        {tree.items.map((item, i) =>
          isFilterGroup(item)
            ? groupBox(i, item)
            : conditionRow(i, item, (c) => setItem(i, c), () => removeItem(i)),
        )}
        <div className="flex flex-wrap items-center gap-x-4">
          <PanelAdd onClick={addFilter} disabled={tree.items.length >= VIEW_FILTER_MAX_ITEMS}>
            {addText}
          </PanelAdd>
          <PanelAdd onClick={addGroup} disabled={tree.items.length >= VIEW_FILTER_MAX_ITEMS}>
            {t('filter.addGroup')}
          </PanelAdd>
        </div>
      </PanelSection>
    </div>
  )
}
