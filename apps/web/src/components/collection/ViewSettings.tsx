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
import { SlidersIcon, XIcon } from '../Icons'
import { IconButton } from '../ui/Button'
import { Segmented } from '../ui/Field'
import { FilterTree } from './FilterTree'
import { PANEL_FIELD, PanelAdd, PanelSection } from './panel'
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

  const fieldSelect = (value: string | undefined, onPick: (id: string | undefined) => void, list: CollectionField[], empty: string, label: string) => (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onPick(e.target.value || undefined)} className={`${PANEL_FIELD} w-full`}>
      <option value="">{empty}</option>
      {list.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
    </select>
  )
  const active = sorts.length + tree.items.length

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={active ? `${t('viewSettings.button')} (${active})` : t('viewSettings.button')}
        title={t('viewSettings.button')}
        className={`nd-db-tool ${active ? 'text-ink!' : ''}`}
      >
        <SlidersIcon size={16} />
        <span className="hidden @2xl:inline">{t('viewSettings.button')}</span>
        {active > 0 && <span className="nd-db-count">{active}</span>}
      </button>
      {open && (
        // Phones: the 320 px panel hung from the button's right edge ran off the left of a 375 px screen
        // once the toolbar wrapped (docs/adr/1354-*); there it spans the screen with a 16 px gutter,
        // just under the button (top: auto keeps its place in the flow).
        <div className="nd-pop nd-menu nd-db-panel absolute right-0 top-full z-40 mt-1 max-h-[75vh] w-[21rem] origin-top-right overflow-y-auto max-sm:fixed max-sm:inset-x-4 max-sm:top-auto max-sm:w-auto">
          <PanelSection title={t('sort.title')}>
            {sorts.map((s, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <select
                  aria-label={t('sort.title')}
                  value={s.fieldId}
                  onChange={(e) => setSort(i, { fieldId: e.target.value, ...(fields.find((f) => f.id === e.target.value)?.type === 'votes' ? { dir: 'desc' as const } : {}) })}
                  className={`${PANEL_FIELD} flex-1`}
                >
                  {fields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                <select aria-label={t('sort.direction')} value={s.dir} onChange={(e) => setSort(i, { dir: e.target.value as 'asc' | 'desc' })} className={`${PANEL_FIELD} shrink-0`}>
                  <option value="asc">{t('sort.asc')}</option>
                  <option value="desc">{t('sort.desc')}</option>
                </select>
                <IconButton label={t('sort.remove')} onClick={() => removeSort(i)}>
                  <XIcon size={14} />
                </IconButton>
              </div>
            ))}
            <PanelAdd onClick={addSort} disabled={sorts.length >= fields.length}>
              {t('sort.add')}
            </PanelAdd>
          </PanelSection>

          <FilterTree tree={tree} fields={fields} members={members} title={t('filter.title')} addText={t('filter.add')} onChange={setTree} />

          {/* sub-items: tree or flat rows (table, list) */}
          {parentField && (view.type === 'table' || view.type === 'list') && (
            <PanelSection title={t('subItems.display')}>
              <Segmented
                label={t('subItems.display')}
                value={config.subItems ?? 'nested'}
                options={[
                  { value: 'nested', label: t('subItems.nested') },
                  { value: 'flat', label: t('subItems.flat') },
                ]}
                onChange={(m) => patch({ subItems: m })}
              />
            </PanelSection>
          )}

          {view.type === 'board' && (
            <PanelSection title={t('group.by')}>{fieldSelect(config.groupByFieldId, (id) => patch({ groupByFieldId: id }), selectFields, t('group.pickField'), t('group.by'))}</PanelSection>
          )}

          {view.type === 'calendar' && (
            <PanelSection title={t('viewSettings.dateBy')}>
              {fieldSelect(config.dateFieldId, (id) => patch({ dateFieldId: id }), dateFields, t('viewSettings.pickDateField'), t('viewSettings.dateBy'))}
            </PanelSection>
          )}

          {/* gallery: card preview / size (the properties on the cards are in PropertiesMenu) */}
          {view.type === 'gallery' && (
            <>
              <PanelSection title={S.cardCover}>
                <select
                  aria-label={S.cardCover}
                  value={config.cardCover === 'field' ? `field:${config.coverFieldId}` : (config.cardCover ?? 'cover')}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v.startsWith('field:')) patch({ cardCover: 'field', coverFieldId: v.slice('field:'.length) })
                    else patch({ cardCover: v as NonNullable<ViewConfig['cardCover']>, coverFieldId: undefined })
                  }}
                  className={`${PANEL_FIELD} w-full`}
                >
                  <option value="cover">{S.coverPage}</option>
                  <option value="firstImage">{S.coverFirstImage}</option>
                  {fields
                    .filter((f) => f.type === 'files')
                    .map((f) => (
                      <option key={f.id} value={`field:${f.id}`}>
                        {t('gallery.coverField', { name: f.name })}
                      </option>
                    ))}
                  <option value="none">{S.coverNone}</option>
                </select>
              </PanelSection>
              <PanelSection title={S.cardSize}>
                <Segmented
                  label={S.cardSize}
                  value={config.cardSize ?? 'md'}
                  options={[
                    { value: 'sm', label: S.sizeSm },
                    { value: 'md', label: S.sizeMd },
                    { value: 'lg', label: S.sizeLg },
                  ]}
                  onChange={(sz) => patch({ cardSize: sz })}
                />
              </PanelSection>
            </>
          )}

          {/* timeline: start / end date fields */}
          {view.type === 'timeline' && (
            <>
              <PanelSection title={S.timelineStart}>{fieldSelect(config.startFieldId, (id) => patch({ startFieldId: id }), dateFields, t('viewSettings.pickDateField'), S.timelineStart)}</PanelSection>
              <PanelSection title={S.timelineEnd}>
                {fieldSelect(config.endFieldId, (id) => patch({ endFieldId: id }), dateFields.filter((f) => f.id !== config.startFieldId), S.timelineSameAsStart, S.timelineEnd)}
              </PanelSection>
            </>
          )}
        </div>
      )}
    </div>
  )
}
