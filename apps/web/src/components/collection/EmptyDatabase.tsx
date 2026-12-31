import { useId, useState, type ReactNode } from 'react'
import { getLocale, useT } from '../../i18n'
import { readStartText } from '../../lib/startTable'
import { PlusIcon, PropertiesIcon, UploadIcon } from '../Icons'
import { Button } from '../ui/Button'
import { S } from './strings'

// A database without a row: the ways to the first one stand where the rows will be (docs/adr/2961-*). What is
// pasted goes through the import dialog, which shows how it will be read and makes the columns it needs.

/** Pasted or typed text as a sheet with a line of column names, or null when there is nothing to read. */
export function pastedSheet(text: string, o: { korean: boolean; titleName: string; columnName: (n: number) => string; fileName: string }): File | null {
  const table = readStartText(text, { header: undefined, ...o })
  if (!table?.columns.length) return null
  // every cell quoted, nothing escaped: "+82 10" is read back as it was pasted
  const lines = [table.columns.map((c) => c.name), ...table.rows].map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join('\t'))
  return new File([lines.join('\n')], `${o.fileName}.tsv`, { type: 'text/tab-separated-values' })
}

function Tile({ icon, children, onClick, disabled }: { icon: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="nd-db-tile">
      <span className="text-sub">{icon}</span>
      <span className="min-w-0 truncate">{children}</span>
    </button>
  )
}

export function EmptyDatabase({
  onCreateRow,
  creating,
  onOpenFields,
  onImport,
}: {
  onCreateRow: () => void
  creating?: boolean
  /** omitted for someone who adds rows but does not change the columns (a page guest) */
  onOpenFields?: () => void
  /** null: pick a file */
  onImport?: (file: File | null) => void
}) {
  const t = useT()
  const id = useId()
  const [text, setText] = useState('')
  const read = (raw: string) => {
    const file = pastedSheet(raw, { korean: getLocale() === 'ko', titleName: t('table.title'), columnName: S.importColumnN, fileName: t('emptyDb.paste') })
    if (file) onImport?.(file)
    return !!file
  }
  return (
    <div className="nd-db-empty" data-testid="empty-database" data-print-hide>
      <p className="text-[0.9375rem] font-medium text-ink">{t('emptyDb.title')}</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-1.5">
        <Tile icon={<PlusIcon size={18} />} onClick={onCreateRow} disabled={creating}>
          {t('emptyDb.firstRow')}
        </Tile>
        {onOpenFields && (
          <Tile icon={<PropertiesIcon size={18} />} onClick={onOpenFields}>
            {t('emptyDb.columns')}
          </Tile>
        )}
        {onImport && (
          <Tile icon={<UploadIcon size={18} />} onClick={() => onImport(null)}>
            {t('emptyDb.file')}
          </Tile>
        )}
      </div>
      {onImport && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-xs font-medium text-sub">
            {t('emptyDb.paste')}
          </label>
          <textarea
            id={id}
            rows={3}
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              if (!text && read(e.clipboardData.getData('text/plain'))) e.preventDefault()
            }}
            placeholder={t('emptyDb.pasteHint')}
            className="nd-field w-full resize-y py-2!"
          />
          {text.trim() && (
            <Button className="self-start" onClick={() => read(text)}>
              {t('emptyDb.read')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
