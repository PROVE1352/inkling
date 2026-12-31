import { useState, type ReactNode } from 'react'
import {
  DEFAULT_GRAPH_PREFS,
  setGraphPref,
  setPref,
  type GraphPrefs,
} from '../../lib/prefs'
import { useT } from '../../i18n'
import { useGraphIslands } from '../../api'
import { ChevronRightIcon, SearchIcon, XIcon } from '../Icons'
import { Button, IconButton } from '../ui/Button'
import { Switch } from '../ui/Switch'
import { colorOf, G_NEUTRAL, G_ORPHAN, G_TAG, type GraphColors, type GraphModel, type ModelGroup } from './graphModel'
import { Slider as Range } from '../ui/Slider'

// Mimics Obsidian's graph settings panel: filters / groups / display / forces. Values are stored in per-device prefs.

function Toggle({ label, checked, onChange, note }: { label: string; checked: boolean; onChange: (v: boolean) => void; note?: string }) {
  return (
    <div className="flex min-h-8 items-center gap-3 px-2 py-1 text-sm text-ink pointer-coarse:min-h-11">
      <span className="flex min-w-0 flex-1 flex-col">
        {label}
        {note && <span className="text-xs text-sub">{note}</span>}
      </span>
      <Switch label={label} checked={checked} onChange={onChange} />
    </div>
  )
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
}) {
  return (
    <label className="flex min-h-8 items-center gap-3 px-2 text-sm text-ink pointer-coarse:min-h-11">
      <span className="w-20 shrink-0">{label}</span>
      <Range min={min} max={max} step={step} value={value} onChange={onChange} className="flex-1" />
      <span className="w-9 shrink-0 text-right text-xs tabular-nums text-sub">{Number.isInteger(step) ? value : value.toFixed(2)}</span>
    </label>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="[&:not(:first-child)]:mt-2">
      <h3 className="flex min-h-7 items-center px-2 text-xs font-medium text-sub">{title}</h3>
      {children}
    </section>
  )
}

/** A part that is looked at rarely: folded until its name is pressed. */
function Fold({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="nd-menu-row flex min-h-8 w-full items-center gap-1.5 text-left text-xs font-medium text-sub hover:text-ink pointer-coarse:min-h-11"
      >
        <ChevronRightIcon size={12} className="nd-chevron" data-open={open} />
        {title}
      </button>
      {open && children}
    </section>
  )
}

const item = 'nd-menu-row flex min-h-8 w-full items-center gap-2 text-left text-sm text-ink pointer-coarse:min-h-11'

/**
 * Pages with no link in or out, for this viewer (server list: GET /workspaces/:id/graph/islands,
 * docs/adr/1123-*). Folders are left out; trash and other members' private pages never appear.
 */
function UnlinkedPages({ wsId, onOpen }: { wsId: string; onOpen: (id: string) => void }) {
  const t = useT()
  const q = useGraphIslands(wsId)
  if (!q.data) return <p className="px-2 py-1 text-xs text-sub">{q.isError ? t('localGraph.loadFailed') : '…'}</p>
  const { unlinked, unlinkedTotal } = q.data
  if (unlinkedTotal === 0) return <p className="px-2 py-1 text-xs text-sub">{t('graph.unlinkedNone')}</p>
  const shown = unlinked.slice(0, 30)
  return (
    <>
      <p className="px-2 pb-1 text-xs text-sub">{t('graph.unlinkedCount', { count: unlinkedTotal })}</p>
      <ul className="nd-scroll max-h-48">
        {shown.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onOpen(p.id)} className={`${item} hover:bg-hover`}>
              <span className="min-w-0 truncate">
                {p.icon ? `${p.icon} ` : ''}
                {p.title || t('common.untitled')}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {unlinkedTotal > shown.length && (
        <p className="px-2 pt-1 text-xs text-sub">{t('graph.moreUnlinked', { count: unlinkedTotal - shown.length })}</p>
      )}
    </>
  )
}

export function GraphControls({
  prefs,
  search,
  onSearch,
  matchCount,
  hasTags,
  groups,
  islandCount,
  hubs,
  onCenter,
  island,
  onIsland,
  wsId,
  onOpen,
  colors,
  onClose,
}: {
  prefs: GraphPrefs
  search: string
  onSearch: (q: string) => void
  matchCount: number | null
  hasTags: boolean
  groups: ModelGroup[]
  /** Groups of 2+ connected pages in the current view */
  islandCount: number
  /** Most linked pages of the current view */
  hubs: GraphModel['hubs']
  onCenter: (pageId: string) => void
  /** Hub page id of the island shown alone, or null */
  island: string | null
  onIsland: (hubId: string | null) => void
  wsId: string
  onOpen: (pageId: string) => void
  colors: GraphColors | null
  onClose?: () => void
}) {
  const t = useT()
  const shown = groups.slice(0, 8)
  const rest = groups.length - shown.length
  const colored = prefs.colorGroups || prefs.colorIslands
  const swatch = (gi: number) =>
    colors ? colorOf(gi, colors, colored) : 'var(--color-sub)'

  const dot = (gi: number) => (
    <span className="flex w-4 shrink-0 justify-center">
      <span className="size-2.5 rounded-full" style={{ background: swatch(gi) }} />
    </span>
  )
  const legend = (gi: number, label: string, count?: number) => (
    <>
      {dot(gi)}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span className="text-xs tabular-nums text-sub">{count}</span>}
    </>
  )

  return (
    <div className="text-ink">
      {onClose && (
        <div className="flex items-center justify-between pb-1 pl-2">
          <h2 className="text-sm font-semibold">{t('graph.settingsTitle')}</h2>
          <IconButton label={t('graph.closeSettings')} onClick={onClose}>
            <XIcon size={16} />
          </IconButton>
        </div>
      )}

      <label className="nd-field flex cursor-text items-center gap-2 px-2.5!">
        <SearchIcon size={15} className="shrink-0 text-sub" />
        <input
          type="search"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={t('graph.searchTitles')}
          aria-label={t('graph.searchAria')}
          className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none"
        />
        {matchCount !== null && <span className="shrink-0 text-xs text-sub">{t('graph.matchCount', { count: matchCount })}</span>}
      </label>

      <Group title={t('graph.filters')}>
        <Toggle label={t('graph.showOrphans')} checked={prefs.showOrphans} onChange={(v) => setGraphPref('showOrphans', v)} />
        <Toggle
          label={t('graph.showMentions')}
          note={prefs.showMentions ? t('graph.mentionsHint') : undefined}
          checked={prefs.showMentions}
          onChange={(v) => setGraphPref('showMentions', v)}
        />
        {hasTags && <Toggle label={t('graph.showTags')} checked={prefs.showTags} onChange={(v) => setGraphPref('showTags', v)} />}
      </Group>

      <Group title={t('graph.groups')}>
        <Toggle
          label={t('graph.colorByFolder')}
          checked={prefs.colorGroups && !prefs.colorIslands}
          onChange={(v) => {
            setGraphPref('colorGroups', v)
            if (v) setGraphPref('colorIslands', false)
          }}
        />
        <Toggle
          label={t('graph.colorByIsland')}
          note={prefs.colorIslands ? (island ? t('graph.islandShown') : t('graph.islandCount', { count: islandCount })) : undefined}
          checked={prefs.colorIslands}
          onChange={(v) => {
            setGraphPref('colorIslands', v)
            if (!v) onIsland(null)
          }}
        />
        <ul>
          {colored &&
            shown.map((g, i) => (
              <li key={g.key}>
                {prefs.colorIslands ? (
                  <button
                    type="button"
                    onClick={() => onIsland(island ? null : g.key)}
                    title={island ? t('graph.allIslands') : t('graph.onlyThisIsland')}
                    aria-pressed={island === g.key}
                    className={`${item} ${island === g.key ? 'bg-active' : 'hover:bg-hover'}`}
                  >
                    {legend(i, g.label, g.count)}
                  </button>
                ) : (
                  <span className={`${item} min-h-7!`}>{legend(i, g.label, g.count)}</span>
                )}
              </li>
            ))}
          {colored && rest > 0 && (
            <li className="py-1 pl-8 text-xs text-sub">
              {t(prefs.colorIslands ? 'graph.moreIslands' : 'graph.moreGroups', { count: rest })}
            </li>
          )}
          {island && (
            <li>
              <button type="button" onClick={() => onIsland(null)} className={`${item} pl-8! text-sub! hover:bg-hover`}>
                {t('graph.allIslands')}
              </button>
            </li>
          )}
          <li className={`${item} min-h-7!`}>
            {legend(G_NEUTRAL, prefs.colorIslands ? t('graph.noIsland') : prefs.colorGroups ? t('graph.rootPages') : t('common.pages'))}
          </li>
          <li className={`${item} min-h-7!`}>{legend(G_ORPHAN, t('graph.orphans'))}</li>
          {hasTags && prefs.showTags && <li className={`${item} min-h-7!`}>{legend(G_TAG, t('graph.tags'))}</li>}
        </ul>
      </Group>

      {hubs.length > 0 && (
        <Group title={t('graph.hubs')}>
          <ul>
            {hubs.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => onCenter(h.id)} title={t('graph.centerOn')} className={`${item} hover:bg-hover`}>
                  <span className="min-w-0 flex-1 truncate">{h.label}</span>
                  <span className="text-xs tabular-nums text-sub">{h.degree}</span>
                </button>
              </li>
            ))}
          </ul>
        </Group>
      )}

      <Group title={t('graph.unlinked')}>
        <UnlinkedPages wsId={wsId} onOpen={onOpen} />
      </Group>

      <Fold title={t('graph.lookAndForces')}>
        <Toggle label={t('graph.arrows')} checked={prefs.arrows} onChange={(v) => setGraphPref('arrows', v)} />
        <Slider label={t('graph.nodeSize')} value={prefs.nodeSize} min={0.5} max={2.5} step={0.05} onChange={(v) => setGraphPref('nodeSize', v)} />
        <Slider label={t('graph.centerForce')} value={prefs.centerForce} min={0} max={1} step={0.01} onChange={(v) => setGraphPref('centerForce', v)} />
        <Slider label={t('graph.repelForce')} value={prefs.repelForce} min={0} max={20} step={0.5} onChange={(v) => setGraphPref('repelForce', v)} />
        <Slider label={t('graph.linkForce')} value={prefs.linkForce} min={0} max={1} step={0.01} onChange={(v) => setGraphPref('linkForce', v)} />
        <Slider label={t('graph.linkDistance')} value={prefs.linkDistance} min={20} max={300} step={1} onChange={(v) => setGraphPref('linkDistance', v)} />
        <Button size="sm" className="mx-2 my-1" onClick={() => setPref('graph', { ...DEFAULT_GRAPH_PREFS, panelOpen: prefs.panelOpen })}>
          {t('graph.resetDefaults')}
        </Button>
      </Fold>
    </div>
  )
}
