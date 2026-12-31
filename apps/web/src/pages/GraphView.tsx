import { useCallback, useDeferredValue, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { useGraph, useGraphMentions } from '../api'
import { useT } from '../i18n'
import { GraphCanvas, type GraphCanvasHandle } from '../components/graph/GraphCanvas'
import { GraphControls } from '../components/graph/GraphControls'
import { buildModel, readGraphColors } from '../components/graph/graphModel'
import type { EngineSettings } from '../components/graph/graphEngine'
import { EmptyState } from '../components/ui/EmptyState'
import { ScreenHeader } from '../components/ui/Screen'
import { Spinner } from '../components/Spinner'
import { FitIcon, GraphIcon, SlidersIcon } from '../components/Icons'
import { setGraphPref, usePrefs } from '../lib/prefs'
import { useTheme } from '../lib/theme'
import { useIsPhone } from '../lib/useMediaQuery'

// Workspace knowledge graph view — /w/:wsId/graph (?focus=<pageId> centers on and highlights that page)
export function GraphView() {
  const t = useT()
  const { wsId } = useParams()
  const [params] = useSearchParams()
  const focusId = params.get('focus')
  const navigate = useNavigate()
  const graph = useGraph(wsId ?? '')
  const { graph: gp } = usePrefs()
  const mentions = useGraphMentions(wsId ?? '', gp.showMentions && !!graph.data)
  const { resolved } = useTheme()
  const isPhone = useIsPhone()
  const canvasRef = useRef<GraphCanvasHandle>(null)
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  // Phone: settings live in a bottom sheet (closed by default). Desktop/tablet: saved open/closed state.
  const [sheetOpen, setSheetOpen] = useState(false)
  // "Only this island": hub page id of the island being shown (not saved; cleared on reload)
  const [island, setIsland] = useState<string | null>(null)
  const panelOpen = isPhone ? sheetOpen : gp.panelOpen
  const togglePanel = () => (isPhone ? setSheetOpen((v) => !v) : setGraphPref('panelOpen', !gp.panelOpen))

  const model = useMemo(
    () =>
      graph.data
        ? buildModel(graph.data, {
            showOrphans: gp.showOrphans,
            showTags: gp.showTags,
            mentions: gp.showMentions ? mentions.data : undefined,
            colorBy: gp.colorIslands ? 'island' : 'folder',
            island,
          })
        : null,
    [graph.data, mentions.data, gp.showOrphans, gp.showTags, gp.showMentions, gp.colorIslands, island],
  )
  const settings: EngineSettings = useMemo(
    () => ({
      centerForce: gp.centerForce,
      repelForce: gp.repelForce,
      linkDistance: gp.linkDistance,
      linkForce: gp.linkForce,
      nodeSize: gp.nodeSize,
      arrows: gp.arrows,
      colorGroups: gp.colorGroups || gp.colorIslands,
    }),
    [gp.centerForce, gp.repelForce, gp.linkDistance, gp.linkForce, gp.nodeSize, gp.arrows, gp.colorGroups, gp.colorIslands],
  )
  const colors = useMemo(() => readGraphColors(resolved === 'dark'), [resolved])
  const matchCount = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase()
    if (!q || !model) return null
    return model.nodes.filter((n) => n.label.toLowerCase().includes(q)).length
  }, [deferredSearch, model])

  const onOpen = useCallback((id: string) => navigate(`/w/${wsId}/p/${id}`), [navigate, wsId])

  const empty = !graph.data || graph.data.nodes.length === 0
  // The hint wraps an inline <code> sample; split the translated sentence around its {code} slot.
  const [emptyHintBefore, emptyHintAfter = ''] = t('graph.emptyHint', { code: '\u0000' }).split('\u0000')

  const controls = model ? (
    <GraphControls
      prefs={gp}
      search={search}
      onSearch={setSearch}
      matchCount={matchCount}
      hasTags={model.hasTags}
      groups={model.groups}
      islandCount={model.islandCount}
      hubs={model.hubs}
      onCenter={(id) => {
        canvasRef.current?.centerOn(id)
        if (isPhone) setSheetOpen(false)
      }}
      island={island}
      onIsland={setIsland}
      wsId={wsId ?? ''}
      onOpen={onOpen}
      colors={colors}
      onClose={togglePanel}
    />
  ) : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScreenHeader title={t('graph.title')} />

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {graph.isLoading ? (
          <div className="flex h-full items-center justify-center">
            <Spinner size={22} />
          </div>
        ) : graph.isError ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-sm text-sub">
            {t('localGraph.loadFailed')}
          </div>
        ) : empty || !model ? (
          <div className="flex h-full flex-col justify-center">
            <EmptyState
              icon={<GraphIcon size={20} />}
              title={t('graph.emptyTitle')}
              hint={
                <>
                  {emptyHintBefore}
                  <code>[[{t('graph.emptyHintTitle')}]]</code>
                  {emptyHintAfter}
                </>
              }
            />
          </div>
        ) : (
          <>
            <GraphCanvas
              ref={canvasRef}
              className="nd-enter h-full w-full"
              model={model}
              settings={settings}
              focusId={focusId}
              search={deferredSearch}
              onOpen={onOpen}
            />

            {/* Top right: settings panel (desktop/tablet) */}
            {!isPhone &&
              (panelOpen ? (
                <div className="nd-pop nd-menu absolute right-3 top-3 max-h-[calc(100%-1.5rem)] w-72 overflow-y-auto">
                  {controls}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={togglePanel}
                  aria-label={t('graph.openSettings')}
                  title={t('graph.settingsTitle')}
                  className="absolute right-3 top-3 grid size-9 place-items-center rounded-lg bg-pop text-sub shadow-md hover:text-ink"
                >
                  <SlidersIcon size={16} />
                </button>
              ))}

            {/* Bottom right (plus the settings button on phones): fit to screen */}
            <div className={`absolute bottom-3 flex flex-col gap-2 ${!isPhone && panelOpen ? 'right-[19.5rem]' : 'right-3'}`}>
              {isPhone && (
                <button
                  type="button"
                  onClick={togglePanel}
                  aria-label={t('graph.openSettings')}
                  className="grid size-11 place-items-center rounded-lg bg-pop text-sub shadow-md active:scale-95"
                >
                  <SlidersIcon size={18} />
                </button>
              )}
              <button
                type="button"
                onClick={() => canvasRef.current?.fit()}
                aria-label={t('graph.fit')}
                title={t('graph.fit')}
                className={`grid place-items-center rounded-lg bg-pop text-sub shadow-md hover:text-ink active:scale-95 ${isPhone ? 'size-11' : 'size-9'}`}
              >
                <FitIcon size={isPhone ? 18 : 16} />
              </button>
            </div>

            {/* Phone: bottom sheet */}
            {isPhone && sheetOpen && (
              <>
                <div className="absolute inset-0 bg-black/20" onClick={() => setSheetOpen(false)} />
                <div className="nd-pop nd-box absolute inset-x-0 bottom-0 max-h-[65%] overflow-y-auto rounded-b-none! border-x-0! border-b-0! px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                  <div className="mx-auto my-2 h-1 w-10 rounded-full bg-line" />
                  {controls}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
