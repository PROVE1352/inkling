import { useEffect, useId, useState } from 'react'
import { t, useT } from '../i18n'
import { en } from '../i18n/en'
import { ko } from '../i18n/ko'
import { PLATFORM, SHORTCUTS, useShortcutKeys } from '../lib/shortcuts'
import {
  SCOPE_LABEL,
  SCOPE_ORDER,
  currentKeys,
  isOverridden,
  isRemappable,
  keyLabels,
  type Scope,
  type ShortcutDef,
} from '../lib/shortcuts/registry'
import { scoreText } from '../lib/shortcuts/search'
import { SearchIcon } from './Icons'
import { Modal } from './Modal'

export type Row = {
  id: string
  label: string
  hint?: string
  keys: string[]
  texts: string[]
  /** the key cannot be changed in Settings (the editor's or the browser's own) */
  fixed: boolean
  /** the user changed the key in Settings */
  changed: boolean
}
export type Group = { scope: Scope; title: string; rows: Row[] }

const both = (key: string) => [(en as Record<string, string>)[key] ?? '', (ko as Record<string, string | undefined>)[key] ?? '']

// Built from the shortcut registry (lib/shortcuts/registry.ts, docs/adr/1403-*): every command with a
// key now (the user's own keys included, docs/adr/1404-*), grouped by where it works. Nothing here is
// written by hand, so the help window, Settings › Shortcuts, the menus and the palette always show the
// same keys. `all`: also the commands without a key that Settings can give one.
export function shortcutGroups(defs: readonly ShortcutDef[] = SHORTCUTS, { all = false }: { all?: boolean } = {}): Group[] {
  const listed = (d: ShortcutDef) =>
    currentKeys(d.id, PLATFORM).length > 0 || (all && (!!d.keys || (isRemappable(d) && d.palette !== false)))
  return SCOPE_ORDER.map((scope) => ({
    scope,
    title: t(SCOPE_LABEL[scope]),
    rows: defs
      .filter((d) => d.scope === scope && listed(d))
      .map((d) => {
        const keys = [...keyLabels(d.id, PLATFORM), ...(d.alsoTyped ?? [])]
        return {
          id: d.id,
          label: t(d.label),
          hint: d.hint ? t(d.hint) : undefined,
          keys,
          // found by its name in either language, the key, and the group it is in
          texts: [...both(d.label), ...(d.paletteLabel ? both(d.paletteLabel) : []), ...(d.hint ? both(d.hint) : []), ...keys, ...both(SCOPE_LABEL[scope])],
          fixed: !isRemappable(d),
          changed: isOverridden(d.id, PLATFORM),
        }
      }),
  })).filter((g) => g.rows.length > 0)
}

export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-[1.5rem] items-center justify-center rounded-sm bg-hover px-1.5 py-0.5 text-xs font-medium text-ink">
      {children}
    </kbd>
  )
}

/**
 * The shortcut table, shared by this modal (`?`) and Settings › Shortcuts. `query` keeps the rows whose
 * name (English or Korean, initial consonants too), key or group matches every word; groups left
 * empty are dropped.
 */
/** The groups with only the rows whose texts match every word of `query`; empty groups dropped. */
export function filterGroups(groups: Group[], query: string): Group[] {
  const words = query.trim().split(/\s+/).filter(Boolean)
  return groups
    .map((g) => ({
      ...g,
      rows: words.length ? g.rows.filter((r) => words.every((w) => r.texts.some((s) => scoreText(s, w) > 0))) : g.rows,
    }))
    .filter((g) => g.rows.length > 0)
}

export function ShortcutList({ query = '' }: { query?: string }) {
  useT()
  useShortcutKeys()
  const groups = filterGroups(shortcutGroups(), query)
  if (groups.length === 0) return <p className="py-2 text-sm text-sub">{t('shortcuts.noMatch')}</p>
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-5 sm:grid-cols-2">
      {groups.map((g) => (
        <section key={g.scope} aria-label={g.title} data-scope={g.scope}>
          <h3 className="mb-2 text-xs font-medium text-sub">{g.title}</h3>
          <div className="flex flex-col gap-1.5">
            {g.rows.map((r) => (
              <div key={r.id} data-shortcut={r.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate text-ink">
                  {r.label}
                  {r.hint && <span className="ml-1 text-xs text-sub">({r.hint})</span>}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {r.keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  useT()
  const [query, setQuery] = useState('')
  const titleId = useId()

  useEffect(() => {
    if (open) setQuery('')
  }, [open])

  return (
    <Modal open={open} onClose={onClose} title={t('shortcuts.title')} size="lg">
      <div data-testid="shortcuts-help" className="flex flex-col gap-4">
        <div>
          <label className="nd-field flex items-center gap-2">
            <SearchIcon size={15} className="shrink-0 text-sub" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('shortcuts.search')}
              aria-label={t('shortcuts.search')}
              aria-describedby={`${titleId}-hint`}
              className="min-w-0 flex-1 bg-transparent text-sm text-ink focus-visible:outline-none"
            />
          </label>
          <p id={`${titleId}-hint`} className="mt-1.5 px-1 text-xs text-sub">
            {t('cmd.helpSearchHint')}
          </p>
        </div>
        {/* its height stays while the list gets shorter under the typing */}
        <div className="nd-scroll h-[60dvh]">
          <ShortcutList query={query} />
        </div>
      </div>
    </Modal>
  )
}
