import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { usePages, useWorkspaces } from '../../api'
import { useT, t as say } from '../../i18n'
import { useOfflineStatus } from '../../lib/offline/runtime'
import { flushDraft, hasNoteButton, keepDraft, noteUploaded, noteWorkspace, quickFolderOf, readDraft, saveNote, type NoteSaved } from '../../lib/quickNote'
import { ariaKeys } from '../MenuShortcut'
import { useCommand } from '../../lib/shortcuts'
import { toast } from '../../lib/toast'
import { FolderIcon, NotePlusIcon, XIcon } from '../Icons'
import { Button, IconButton } from '../ui/Button'
import './quickNote.css'

/** `/w/…` with the note open keeps its address: the note is a step of the history, so the phone's back closes it. */
type NoteState = { quickNote?: true } | null

export function useQuickNote() {
  const navigate = useNavigate()
  const location = useLocation()
  const open = !!(location.state as NoteState)?.quickNote
  return {
    open,
    openNote: () => {
      if (!open) navigate(location.pathname + location.search + location.hash, { state: { quickNote: true } })
    },
  }
}

/** Undo of throwing a note away. */
function reopen(text: string): void {
  keepDraft(text)
  latestNavigate?.(window.location.pathname + window.location.search, { state: { quickNote: true } })
}
let latestNavigate: ReturnType<typeof useNavigate> | null = null

function saidWhere(note: NoteSaved, go: (to: string) => void): void {
  void noteUploaded(note.pageId).then((up) =>
    toast({
      message: say(up ? 'quick.saved' : 'quick.savedHere'),
      wrap: true,
      actionLabel: say('common.open'),
      onAction: () => go(`/w/${note.wsId}/p/${note.pageId}`),
    }),
  )
}

/**
 * The box itself. It saves when it goes away, however that happens: its button, Esc, a press outside, the
 * phone's back, another page. The text is read from the field at that moment, so a syllable the Korean
 * keyboard is still putting together is in it.
 */
export function QuickNoteBox({ openWsId, onClose, full = false }: { openWsId?: string; onClose: () => void; full?: boolean }) {
  const t = useT()
  const navigate = useNavigate()
  const workspaces = useWorkspaces().data
  const ws = noteWorkspace(workspaces, openWsId)
  const pages = usePages(ws?.id ?? '')
  const { offline, fromDevice, enabled, storage } = useOfflineStatus()
  const keeps = enabled && storage === 'ok'
  const area = useRef<HTMLTextAreaElement>(null)
  // where somebody was typing: they go on there, and undo and the other keys of that text work again
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  const [empty, setEmpty] = useState(true)
  const [state, setState] = useState<'writing' | 'saving' | 'failed'>('writing')
  const latest = useRef({ ws, pages: pages.data, navigate, done: false })
  Object.assign(latest.current, { ws, pages: pages.data, navigate })

  const changed = () => {
    const text = area.current?.value ?? ''
    keepDraft(text)
    setEmpty(!text.trim())
    if (state === 'failed') setState('writing')
  }

  /** True once the text is safe (or there is none). */
  const save = async (text: string): Promise<boolean> => {
    const { ws: to, pages: tree } = latest.current
    if (latest.current.done) return true
    if (!text.trim()) return true
    if (!to) return false
    latest.current.done = true
    try {
      const note = await saveNote(to.id, text, tree ?? [])
      // written on while it was being sent (only where the device keeps nothing)
      keepDraft('')
      if (note) saidWhere(note, (p) => latest.current.navigate(p))
      return true
    } catch {
      latest.current.done = false
      return false
    }
  }

  useLayoutEffect(() => {
    const el = area.current
    el?.focus()
    void readDraft().then((text) => {
      if (!el || el.value || !text) return
      el.value = text
      setEmpty(false)
    })
    const away = () => {
      if (document.visibilityState === 'hidden' && el) flushDraft(el.value)
    }
    document.addEventListener('visibilitychange', away)
    return () => {
      document.removeEventListener('visibilitychange', away)
      if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true })
      const text = el?.value ?? ''
      void save(text).then((ok) => {
        if (!ok && text.trim()) toast({ message: say('quick.kept'), wrap: true, duration: 12_000 })
      })
    }
    // once: it saves with what is current then (`latest`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Where this device keeps nothing, the box stays until the server has the note. */
  const close = async () => {
    const text = area.current?.value ?? ''
    if (keeps || !text.trim()) return onClose()
    setState('saving')
    if (await save(text)) onClose()
    else setState('failed')
  }

  const folder = ws && quickFolderOf(ws.id, pages.data)
  const away = offline || fromDevice
  return (
    <div
      className={full ? 'qn-box qn-full' : 'qn-box nd-box'}
      role="dialog"
      aria-modal={full ? undefined : true}
      aria-label={t('quick.title')}
      data-testid="quick-note"
      onKeyDown={(e) => {
        // the Esc that ends a composition belongs to the keyboard
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation()
          void close()
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          void close()
        } else if (e.key === 'Tab' && !full) {
          // the page behind is out of reach while the box is open
          const stops = e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), textarea')
          const end = e.shiftKey ? stops[0] : stops[stops.length - 1]
          if (document.activeElement !== end) return
          e.preventDefault()
          ;(e.shiftKey ? stops[stops.length - 1] : stops[0]).focus()
        }
      }}
    >
      <div className="qn-head">
        <h2 className="qn-title">{t('quick.title')}</h2>
        {folder && (
          <IconButton label={t('quick.showAll')} onClick={() => navigate(`/w/${ws.id}/p/${folder.id}`, { replace: !full })}>
            <FolderIcon size={18} />
          </IconButton>
        )}
        <IconButton label={t('common.close')} onClick={() => void close()}>
          <XIcon size={18} />
        </IconButton>
      </div>
      <textarea
        ref={area}
        className="qn-area"
        aria-label={t('quick.title')}
        placeholder={t('quick.placeholder')}
        onInput={changed}
        // the phone's keyboard comes up with the box
        autoFocus
        enterKeyHint="enter"
        data-testid="quick-note-text"
      />
      <div className="qn-foot">
        <span className={`qn-where ${state === 'failed' ? 'qn-failed' : ''}`} role={state === 'failed' ? 'alert' : undefined} data-testid="quick-note-where">
          {state === 'failed' ? t('quick.failed') : away && keeps ? t('quick.whereHere') : t('quick.where', { workspace: ws?.name ?? '' })}
        </span>
        {!empty && (
          <Button
            variant="quiet"
            onClick={() => {
              const text = area.current?.value ?? ''
              if (area.current) area.current.value = ''
              changed()
              onClose()
              toast({ message: say('quick.dropped'), actionLabel: say('toast.undo'), onAction: () => reopen(text) })
            }}
          >
            {t('quick.drop')}
          </Button>
        )}
        <Button variant="primary" busy={state === 'saving'} disabled={!ws} onClick={() => void close()} data-testid="quick-note-save">
          {t(state === 'saving' ? 'quick.saving' : 'common.save')}
        </Button>
      </div>
    </div>
  )
}

/** In every workspace screen: the box when it is open. On a list also a button for it, under a finger. */
export function QuickNoteHost({ wsId }: { wsId: string }) {
  const t = useT()
  const navigate = useNavigate()
  const { open, openNote } = useQuickNote()
  latestNavigate = navigate
  const pages = usePages(wsId).data
  const button = hasNoteButton(useLocation().pathname, (id) => pages?.find((p) => p.id === id)?.kind)
  const can = !!noteWorkspace(useWorkspaces().data, wsId)
  useCommand('app.quickNote', openNote, () => can)
  if (!can) return null
  const fab = button && (
    <button type="button" className="qn-fab" onClick={openNote} aria-label={t('quick.title')} aria-keyshortcuts={ariaKeys('app.quickNote')} data-testid="quick-note-open">
      <NotePlusIcon size={22} />
    </button>
  )
  if (!open) return fab
  return (
    <>
      {fab}
      <div
        className="qn-ground nd-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) (e.currentTarget.querySelector('[data-testid="quick-note-save"]') as HTMLElement | null)?.click()
        }}
      >
        <QuickNoteBox openWsId={wsId} onClose={() => navigate(-1)} />
      </div>
    </>
  )
}
