import { useRef, useState } from 'react'
import type { CollectionField, CollectionViewDTO, ViewConfig } from '@inkling/shared'
import { useT } from '../../i18n'
import { galleryCardFields } from '../../lib/galleryFields'
import { SettingsIcon } from '../Icons'
import { Popover } from '../Popover'
import { S } from './strings'

function CheckList({
  title,
  fields,
  isOn,
  onToggle,
}: {
  title: string
  fields: CollectionField[]
  isOn: (id: string) => boolean
  onToggle: (id: string) => void
}) {
  return (
    <section className="px-2 pb-2">
      <div className="mb-1 px-1 text-[11px] font-semibold uppercase tracking-wide text-sub">{title}</div>
      <div className="flex flex-col gap-0.5">
        {fields.map((f) => (
          <label
            key={f.id}
            className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs text-ink hover:bg-hover"
          >
            <input type="checkbox" checked={isOn(f.id)} onChange={() => onToggle(f.id)} />
            <span className="min-w-0 truncate">{f.name}</span>
          </label>
        ))}
      </div>
    </section>
  )
}

/**
 * The toolbar's "Properties": which ones this view shows (saved on the view at once), and the way to
 * the dialog that adds and edits them for the whole database.
 */
export function PropertiesMenu({
  view,
  fields,
  onUpdateConfig,
  onManage,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  onUpdateConfig: (config: ViewConfig) => void
  onManage: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const config = view.config
  const hidden = new Set(config.hiddenFields ?? [])
  const onCard = galleryCardFields(fields, config).map((f) => f.id)
  const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])

  return (
    <div ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="rounded-md px-2 py-1 text-xs text-sub hover:bg-hover hover:text-ink"
      >
        {t('collection.properties')}
      </button>
      {open && (
        <Popover anchorRef={ref} align="end" onClose={() => setOpen(false)} className="w-60 pt-2">
          {fields.length > 0 && view.type === 'gallery' && (
            <CheckList
              title={S.cardProps}
              fields={fields}
              isOn={(id) => onCard.includes(id)}
              onToggle={(id) => onUpdateConfig({ ...config, cardFieldIds: toggled(onCard, id) })}
            />
          )}
          {fields.length > 0 && (
            <CheckList
              title={t('viewSettings.visibleFields')}
              fields={fields}
              isOn={(id) => !hidden.has(id)}
              onToggle={(id) => onUpdateConfig({ ...config, hiddenFields: toggled([...hidden], id) })}
            />
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              onManage()
            }}
            className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-ink hover:bg-hover ${
              fields.length > 0 ? 'border-t border-line' : ''
            }`}
          >
            <SettingsIcon size={14} className="shrink-0 text-sub" /> {t('fields.manage')}
          </button>
        </Popover>
      )}
    </div>
  )
}
