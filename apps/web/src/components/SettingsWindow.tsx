import { Suspense, useMemo, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Navigate } from 'react-router'
import { useWorkspaces } from '../api'
import { useDialogFocus } from '../lib/dialogFocus'
import { SettingsWindowContext } from '../lib/settingsWindow'
import { AppErrorBoundary } from './AppErrorBoundary'
import { Spinner } from './Spinner'
import './settings.css'

// The settings as one window over the app (docs/adr/2947-*). The page behind stays as it was: the keys are held back
// from it as under any dialog (docs/adr/2946-*). What is in the window is a SettingsFrame.
export function SettingsWindow({ wsId, screen, onClose, children }: { wsId: string; screen: string; onClose: () => void; children: ReactNode }) {
  const ws = useWorkspaces().data?.find((w) => w.id === wsId)
  // a guest has no workspace settings; a workspace that is closed until two-step verification is on shows that alone
  if (ws?.role === 'guest' && screen === 'workspace-settings') return <Navigate to={`/w/${wsId}`} replace />
  if (ws?.twoFactor?.state === 'blocked') return null
  return <OpenWindow screen={screen} onClose={onClose}>{children}</OpenWindow>
}

function OpenWindow({ screen, onClose, children }: { screen: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  // the window itself has the focus first: its name is read, and Tab goes to the search
  const keys = useDialogFocus({ box, open: true, onClose, first: box })
  const value = useMemo(() => ({ close: onClose }), [onClose])
  return createPortal(
    <div
      {...keys}
      className="nd-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="settings-section-title" tabIndex={-1} data-testid="settings-window" className="nd-dialog nd-box nd-set nd-set-window outline-none">
        <SettingsWindowContext.Provider value={value}>
          <AppErrorBoundary inline resetKey={screen}>
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center">
                  <Spinner size={24} />
                </div>
              }
            >
              {children}
            </Suspense>
          </AppErrorBoundary>
        </SettingsWindowContext.Provider>
      </div>
    </div>,
    document.body,
  )
}
