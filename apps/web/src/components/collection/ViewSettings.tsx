import { useRef, useState } from 'react'
import type {
  CollectionField,
  CollectionViewDTO,
  MemberDTO,
  ViewConfig,
  ViewFilter,
} from '@inkling/shared'
import { subItemsField, viewFilterOf, viewFilterPatch } from '@inkling/shared'
import { t } from '../../i18n'
import { useDismiss } from '../../lib/useDismiss'
import { PlusIcon, XIcon } from '../Icons'
import { FilterTree } from './FilterTree'
import { S } from './strings'

export function ViewSettings({
  view,
  fields,
  members,
  onUpdateConfig,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  members?: MemberDTO[]
  onUpdateConfig: (config: ViewConfig) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const config = view.config

  useDismiss(ref, open, () => setOpen(false))

  const patch = (p: Partial<ViewConfig>) => onUpdateConfig({ ...config, ...p })

  // ---- sort ----
  const sorts = config.sorts ?? []
  const addSort = () => {
    const used = new Set(sorts.map((s) => s.fieldId))
    const f = fields.find((x) => !used.has(x.id))
    if (f) patch({ sorts: [...sorts, { fieldId: f.id, dir: f.type === 'votes' ? ('desc' as const) : ('asc' as const) }] })
  }
  const setSort = (i: number, p: Partial<{ fieldId: string; dir: 'asc' | 'desc' }>) =>
    patch({ sorts: sorts.map((s, j) => (j === i ? { ...s, ...p } : s)) })
  const removeSort = (i: number) => patch({ sorts: sorts.filter((_, j) => j !== i) })

  // ---- filter (tree: all/any, NOT, one level of groups; docs/adr/2142-*) ----
  const tree: ViewFilter = viewFilterOf(config) ?? { mode: 'and', items: [] }
  // a plain AND list is saved as the legacy `filters` (0.16 clients keep applying it)
  const setTree = (next: ViewFilter) => patch(viewFilterPatch(next))

  const selectFields = fields.filter((f) => f.type === 'select')
  const dateFields = fields.filter((f) => f.type === 'date')
  const parentField = subItemsField(fields)

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="nd-tap rounded-md px-2 py-1 text-xs text-sub hover:bg-hover hover:text-ink"
      >
        {t('viewSettings.button')}
      </button>
      {open && (
        // Phones: the 320 px panel hung from the button's right edge ran off the left of a 375 px screen
        // once the toolbar wrapped (docs/adr/1354-*); there it spans the screen with a 16 px gutter,
        // just under the button (top: auto keeps its place in the flow).
        <div className="nd-pop nd-menu absolute right-0 top-full z-40 mt-1 origin-top-right max-h-[75vh] w-80 overflow-y-auto p-3 max-sm:fixed max-sm:inset-x-4 max-sm:top-auto max-sm:w-auto">
          {/* sort */}
          <section className="mb-3">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
              {t('sort.title')}
            </div>
            {sorts.length === 0 && <p className="text-xs text-sub">{t('common.none')}</p>}
            <div className="flex flex-col gap-1.5">
              {sorts.map((s, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <select
                    value={s.fieldId}
                    onChange={(e) => setSort(i, { fieldId: e.target.value, ...(fields.find((f) => f.id === e.target.value)?.type === 'votes' ? { dir: 'desc' as const } : {}) })}
                    className="min-w-0 flex-1 rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
                  >
                    {fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={s.dir}
                    onChange={(e) =>
                      setSort(i, { dir: e.target.value as 'asc' | 'desc' })
                    }
                    className="rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
                  >
                    <option value="asc">{t('sort.asc')}</option>
                    <option value="desc">{t('sort.desc')}</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => removeSort(i)}
                    aria-label={t('sort.remove')}
                    className="rounded p-1 text-sub hover:bg-hover hover:text-red-600"
                  >
                    <XIcon size={13} />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={addSort}
              className="mt-1.5 flex items-center gap-1 rounded px-1.5 py-1 text-xs text-sub hover:bg-hover hover:text-ink"
            >
              <PlusIcon size={12} /> {t('sort.add')}
            </button>
          </section>

          {/* filter */}
          <section className="mb-3 border-t border-line pt-3">
            <FilterTree
              tree={tree}
              fields={fields}
              members={members}
              title={<span className="text-xs font-semibold uppercase tracking-wide text-sub">{t('filter.title')}</span>}
              emptyText={t('common.none')}
              addText={t('filter.add')}
              onChange={setTree}
            />
          </section>

          {/* sub-items: tree or flat rows (table, list) */}
          {parentField && (view.type === 'table' || view.type === 'list') && (
            <section className="mb-3 border-t border-line pt-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
                {t('subItems.display')}
              </div>
              <div className="flex gap-1">
                {(['nested', 'flat'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => patch({ subItems: m })}
                    className={`flex-1 rounded border px-2 py-1 text-xs ${
                      (config.subItems ?? 'nested') === m
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line text-sub hover:bg-hover'
                    }`}
                  >
                    {m === 'nested' ? t('subItems.nested') : t('subItems.flat')}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* group (board) */}
          {view.type === 'board' && (
            <section className="mb-3 border-t border-line pt-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
                {t('group.by')}
              </div>
              <select
                value={config.groupByFieldId ?? ''}
                onChange={(e) =>
                  patch({ groupByFieldId: e.target.value || undefined })
                }
                className="w-full rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
              >
                <option value="">{t('group.pickField')}</option>
                {selectFields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </section>
          )}

          {/* date property (calendar) */}
          {view.type === 'calendar' && (
            <section className="mb-3 border-t border-line pt-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
                {t('viewSettings.dateBy')}
              </div>
              <select
                value={config.dateFieldId ?? ''}
                onChange={(e) => patch({ dateFieldId: e.target.value || undefined })}
                className="w-full rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
              >
                <option value="">{t('viewSettings.pickDateField')}</option>
                {dateFields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </section>
          )}

          {/* gallery: card preview / size (the properties on the cards are in PropertiesMenu) */}
          {view.type === 'gallery' && (
            <section className="mb-3 border-t border-line pt-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
                {S.cardCover}
              </div>
              <select
                value={config.cardCover ?? 'cover'}
                onChange={(e) =>
                  patch({ cardCover: e.target.value as NonNullable<ViewConfig['cardCover']> })
                }
                className="mb-2 w-full rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
              >
                <option value="cover">{S.coverPage}</option>
                <option value="firstImage">{S.coverFirstImage}</option>
                <option value="none">{S.coverNone}</option>
              </select>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
                {S.cardSize}
              </div>
              <div className="flex gap-1">
                {(['sm', 'md', 'lg'] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => patch({ cardSize: sz })}
                    className={`flex-1 rounded border px-2 py-1 text-xs ${
                      (config.cardSize ?? 'md') === sz
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line text-sub hover:bg-hover'
                    }`}
                  >
                    {sz === 'sm' ? S.sizeSm : sz === 'md' ? S.sizeMd : S.sizeLg}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* timeline: start / end date fields */}
          {view.type === 'timeline' && (
            <section className="mb-3 border-t border-line pt-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
                {S.timelineStart}
              </div>
              <select
                value={config.startFieldId ?? ''}
                onChange={(e) => patch({ startFieldId: e.target.value || undefined })}
                className="mb-2 w-full rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
              >
                <option value="">—</option>
                {dateFields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
                {S.timelineEnd}
              </div>
              <select
                value={config.endFieldId ?? ''}
                onChange={(e) => patch({ endFieldId: e.target.value || undefined })}
                className="w-full rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
              >
                <option value="">{S.timelineSameAsStart}</option>
                {dateFields
                  .filter((f) => f.id !== config.startFieldId)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
              </select>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
