import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { qk, useMe, usePages, useUpdateRowTitle } from '../../api'
import { useT } from '../../i18n'
import { registerPageEditor } from '../../lib/activeEditor'
import { getConfirm } from '../../lib/confirm'
import { guardKeys } from '../../lib/keyGuard'
import { isTopLayer, pushLayer, type Layer } from '../../lib/layers'
import { closeRowPeek, type RowPeekTarget } from '../../lib/rowPeek'
import { useCanEditPage } from '../../lib/useCanEditPage'
import { PageHeading } from '../../pages/PageView'
import { CollabEditor, type CollabState, type InklingEditor } from '../CollabEditor'
import { ExternalLinkIcon, LockIcon, XIcon } from '../Icons'
import { Spinner } from '../Spinner'
import { InRowPeekContext } from './embedContext'
import { RowClaimButton } from './RowMarks'
import { RowProperties } from './RowProperties'

/**
 * A row opened beside the page its database is shown in (docs/adr/2832-*): the row's page with the page
 * screen's own parts (heading, properties, editor), so it is edited and synced as on its own screen.
 * Comments, history and the other panels are on that screen, one press away.
 */
export function RowPeek({ target }: { target: RowPeekTarget }) {
  const { wsId, rowId } = target
  const t = useT()
  const navigate = useNavigate()
  const me = useMe()
  const pages = usePages(wsId)
  const page = pages.data?.find((p) => p.id === rowId)
  // the title changes in the database's rows at once, as when it is typed in the table
  const collectionId = page?.parentId ?? ''
  const updateTitle = useUpdateRowTitle(wsId, collectionId)
  // an icon set here shows on the card when the panel closes, not at the next poll
  const qc = useQueryClient()
  useEffect(() => () => void (collectionId && qc.invalidateQueries({ queryKey: qk.collection(collectionId) })), [qc, collectionId])
  const may = useCanEditPage(wsId, rowId, true)
  const [scope, setScope] = useState<string>()
  const readOnly = !may.edit || (scope !== undefined && scope !== 'read-write')
  const onCollab = useCallback((s: CollabState) => setScope(s.scope), [])

  // The heading names the tab after its page; the tab goes back to the page underneath.
  const [tabTitle] = useState(() => document.title)
  useEffect(() => () => void (document.title = tabTitle), [tabTitle])

  // buttons in the row's body act on the row
  const [editor, setEditor] = useState<InklingEditor | null>(null)
  useEffect(() => (editor ? registerPageEditor(editor, rowId) : undefined), [editor, rowId])

  const boxRef = useRef<HTMLDivElement>(null)
  const ready = !!page && !!me.data
  useEffect(() => {
    if (!ready) return
    const from = document.activeElement
    // a row just made has no name yet: that is the first thing to type
    const title = boxRef.current?.querySelector<HTMLTextAreaElement>('[data-page-title]')
    if (title && !title.value && !title.readOnly) title.focus()
    else boxRef.current?.focus()
    return () => {
      // back to the cell or card it was opened from
      if (from instanceof HTMLElement && from.isConnected) window.setTimeout(() => from.focus({ preventScroll: true }), 0)
    }
  }, [ready])

  useEffect(() => {
    const layer: Layer = { close: closeRowPeek }
    const remove = pushLayer(layer)
    const release = boxRef.current ? guardKeys(boxRef.current, () => isTopLayer(layer)) : undefined
    const onKey = (e: KeyboardEvent) => {
      // a cell's field, a picker, a menu of the editor or a dialog over this one takes its own Escape
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !isTopLayer(layer) || getConfirm()) return
      if (document.querySelector('.bn-suggestion-menu, [data-floating-ui-portal] [role], body > .nd-pop:not([aria-hidden])')) return
      e.preventDefault()
      closeRowPeek()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      remove()
      release?.()
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  return createPortal(
    <div
      className="nd-backdrop fixed inset-0 z-50 flex justify-end bg-black/30"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeRowPeek()
      }}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-label={page?.title || t('dbView.rowBeside')}
        tabIndex={-1}
        data-testid="row-peek"
        className="nd-drawer-r flex h-full w-[min(46rem,100%)] flex-col bg-app shadow-xl outline-none"
      >
        <div className="flex h-12 shrink-0 items-center gap-1 px-3">
          <button
            type="button"
            className="nd-btn nd-btn-sm nd-btn-quiet nd-tap"
            onClick={() => {
              closeRowPeek()
              navigate(`/w/${wsId}/p/${rowId}`)
            }}
          >
            <ExternalLinkIcon size={13} /> {t('dbView.openRowPage')}
          </button>
          {readOnly && ready && (
            <span className="flex items-center gap-1 text-xs text-sub">
              <LockIcon size={13} /> {t('lock.readOnlyHint')}
            </span>
          )}
          <span className="ml-auto" />
          {collectionId && <RowClaimButton wsId={wsId} rowId={rowId} collectionId={collectionId} />}
          <button type="button" className="nd-icon-btn nd-tap" onClick={closeRowPeek} aria-label={t('common.close')}>
            <XIcon size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {page && me.data ? (
            <InRowPeekContext.Provider value>
              <div key={rowId} className="group/page px-4 pb-24 pt-2 sm:px-6">
                <div className="nd-doc-head">
                  <PageHeading
                    wsId={wsId}
                    page={page}
                    onCommit={(title) => updateTitle.mutate({ id: rowId, title })}
                    onEnter={() => editor?.focus()}
                    readOnly={readOnly}
                  />
                  <RowProperties wsId={wsId} page={page} readOnly={readOnly} mayVote={may.comment} />
                </div>
                <CollabEditor
                  pageId={rowId}
                  wsId={wsId}
                  me={me.data}
                  title={page.title}
                  onCollabChange={onCollab}
                  onEditorReady={setEditor}
                  readOnly={readOnly}
                  comments={false}
                />
              </div>
            </InRowPeekContext.Provider>
          ) : pages.isFetching || !me.data ? (
            <div className="flex justify-center py-16">
              <Spinner size={22} />
            </div>
          ) : (
            <p className="px-6 py-16 text-center text-sm text-sub">{t('page.notFound')}</p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
