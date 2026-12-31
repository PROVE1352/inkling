import { useRef, useState } from 'react'
import type { CollectionField, CollectionViewDTO, ViewConfig } from '@inkling/shared'
import { useT } from '../../i18n'
import { galleryCardFields } from '../../lib/galleryFields'
import { CheckIcon, EditIcon, PropertiesIcon } from '../Icons'
import { Popover } from '../Popover'
import { MENU_ROW } from './panel'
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
    <section>
      <div className="nd-label px-2!">{title}</div>
      {fields.map((f) => (
        <label key={f.id} className={`${MENU_ROW} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-accent ${isOn(f.id) ? '' : 'text-sub!'}`}>
          <input type="checkbox" checked={isOn(f.id)} onChange={() => onToggle(f.id)} className="sr-only" />
          <span className="min-w-0 flex-1 truncate">{f.name}</span>
          {isOn(f.id) && <CheckIcon size={15} className="shrink-0 text-accent" />}
        </label>
      ))}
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
        aria-label={t('collection.properties')}
        title={t('collection.properties')}
        className="nd-db-tool"
      >
        <PropertiesIcon size={16} />
        <span className="hidden @2xl:inline">{t('collection.properties')}</span>
      </button>
      {open && (
        <Popover anchorRef={ref} align="end" onClose={() => setOpen(false)} className="w-60">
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
          {fields.length > 0 && <div role="separator" className="nd-menu-sep" />}
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              onManage()
            }}
            className={MENU_ROW}
          >
            <EditIcon size={16} className="shrink-0 text-sub" /> {t('fields.manage')}
          </button>
        </Popover>
      )}
    </div>
  )
}
