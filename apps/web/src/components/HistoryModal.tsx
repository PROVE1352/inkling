import { useState } from 'react'
import {
  ApiError,
  useCreateSnapshot,
  useRestoreSnapshot,
  useSnapshotPreview,
  useSnapshots,
} from '../api'
import { useSnapshotDiff } from '../notificationsApi'
import { relativeTime } from '../lib/time'
import { ConfirmPopover } from './ConfirmPopover'
import { DiffView, MarkdownText } from './DiffView'
import { HistoryIcon, RestoreIcon } from './Icons'
import { Modal } from './Modal'
import { Spinner } from './Spinner'
import { Button } from './ui/Button'
import { Segmented } from './ui/Field'
import { t, useT, type TKey } from '../i18n'
import type { SnapshotDTO } from '@inkling/shared'

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// Unlabeled snapshots (autosaves) get a default label so their kind is obvious.
// Labels the server stores for system snapshots, in whichever language the creator used
// (routes/snapshots.ts, routes/pageContent.ts). Shown in the viewer's language instead.
const SYSTEM_LABELS: Record<string, TKey> = {
  Manual: 'history.labelManual',
  수동: 'history.labelManual',
  'Before restore': 'history.labelBeforeRestore',
  '복원 전': 'history.labelBeforeRestore',
  'Before AI edit': 'history.labelBeforeAiEdit',
  'AI 편집 전': 'history.labelBeforeAiEdit',
  'AI edit': 'history.labelAiEdit',
  'AI 편집': 'history.labelAiEdit',
  // taken before a revert of logged changes (docs/adr/1623-*)
  'Before revert': 'history.labelBeforeRevert',
  '되돌리기 전': 'history.labelBeforeRevert',
}

/** "Alice" / "Alice (via Claude)" for a snapshot's author line; null when there is none (autosave). */
export function snapAuthor(s: { author?: { name: string } | null; viaClient?: string | null }): string | null {
  if (!s.author) return s.viaClient ? t('comments.via', { client: s.viaClient }) : null
  return s.viaClient ? t('history.byVia', { name: s.author.name, client: s.viaClient }) : s.author.name
}

/** "§goals · +3 −1 lines" for an AI step row (docs/adr/2180-*); null for other versions. */
export function snapStep(step: SnapshotDTO['step']): string | null {
  if (!step) return null
  if (step.restoredFrom) return t('history.stepRestored')
  const where = step.sections.length
    ? `${step.sections.map((a) => `§${a}`).join(', ')}${step.more ? ` ${t('history.stepMore', { n: step.more })}` : ''}`
    : t('history.stepWhole')
  const lines = step.added !== undefined || step.removed !== undefined ? ` · ${t('history.stepLines', { added: step.added ?? 0, removed: step.removed ?? 0 })}` : ''
  return `${where}${lines}`
}

export function snapLabel(label: string | null): string {
  const l = label?.trim()
  if (!l) return t('history.autosave')
  const sys = SYSTEM_LABELS[l]
  return sys ? t(sys) : l
}

export function HistoryModal({
  open,
  onClose,
  pageId,
  initialSid,
}: {
  open: boolean
  onClose: () => void
  pageId: string
  initialSid?: string | null
}) {
  const t = useT()
  const snapshots = useSnapshots(pageId, open)
  const create = useCreateSnapshot(pageId)
  const restore = useRestoreSnapshot(pageId)

  const [selected, setSelected] = useState<string | null>(initialSid ?? null)
  const [error, setError] = useState<string | null>(null)
  const [confirmRestore, setConfirmRestore] = useState(false)
  // 'diff' = compare the selected snapshot with the current document (docs/adr/1004-*).
  const [mode, setMode] = useState<'preview' | 'diff'>('diff')
  const preview = useSnapshotPreview(pageId, open && mode === 'preview' ? selected : null)
  const diff = useSnapshotDiff(pageId, open && mode === 'diff' ? selected : null, 'current')

  const list = snapshots.data ?? []

  const doCreate = () => {
    setError(null)
    create.mutate(undefined, {
      onError: (err) =>
        setError(err instanceof ApiError ? err.message : t('history.snapshotFailed')),
    })
  }

  const doRestore = () => {
    if (!selected) return
    setConfirmRestore(false)
    setError(null)
    restore.mutate(selected, {
      // Restored → close the modal. Open editors update live through collab.
      onSuccess: () => onClose(),
      onError: (err) =>
        setError(err instanceof ApiError ? err.message : t('history.restoreFailed')),
    })
  }

  return (
    <Modal open={open} onClose={onClose} title={t('history.title')} size="xl">
      <div className="flex h-[min(48rem,76dvh)] flex-col gap-3">
        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
          {/* list */}
          <div className="flex max-h-[40%] shrink-0 flex-col gap-1 md:max-h-none md:w-60">
            <Button size="sm" busy={create.isPending} icon={<HistoryIcon size={14} />} onClick={doCreate} className="self-start">
              {t('history.snapshotNow')}
            </Button>
            <div className="nd-scroll min-h-0 flex-1">
            {snapshots.isLoading ? (
              <div className="flex justify-center py-8">
                <Spinner size={18} />
              </div>
            ) : list.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-sub">
                {t('history.empty')}
              </p>
            ) : (
              list.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelected(s.id)}
                  className={`nd-menu-row flex w-full flex-col gap-0.5 py-2 text-left ${
                    selected === s.id ? 'bg-active' : 'hover:bg-hover'
                  }`}
                >
                  <span className="truncate text-sm font-medium text-ink">
                    {s.step ? t('history.aiStep', { n: s.step.n }) : snapLabel(s.label)}
                  </span>
                  {snapStep(s.step) && <span className="truncate text-xs text-sub">{snapStep(s.step)}</span>}
                  {snapAuthor(s) && (
                    <span className="truncate text-xs text-sub">{snapAuthor(s)}</span>
                  )}
                  <span className="flex items-center gap-1.5 text-xs text-sub">
                    <span>{relativeTime(s.createdAt)}</span>
                    <span aria-hidden>·</span>
                    <span>{fmtBytes(s.bytes)}</span>
                  </span>
                </button>
              ))
            )}
          </div>
          </div>

          {/* preview */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-lg bg-hover">
            {selected && (
              <Segmented
                label={t('history.title')}
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'diff', label: t('historyDiff.compare') },
                  { value: 'preview', label: t('historyDiff.preview') },
                ]}
                className="self-start bg-transparent!"
              />
            )}
            <div className="nd-scroll min-h-0 flex-1">
            {!selected ? (
              <p className="px-4 py-10 text-center text-xs text-sub">
                {t('history.selectHint')}
              </p>
            ) : mode === 'diff' ? (
              diff.isLoading ? (
                <div className="flex justify-center py-10">
                  <Spinner size={18} />
                </div>
              ) : diff.isError || !diff.data ? (
                <p className="px-4 py-10 text-center text-xs text-red-600">{t('diff.loadFailed')}</p>
              ) : (
                <div className="px-4 py-3">
                  <p className="mb-2 text-xs text-sub">{t('historyDiff.legend')}</p>
                  <DiffView ops={diff.data.ops} large={diff.data.large} />
                </div>
              )
            ) : preview.isLoading ? (
              <div className="flex justify-center py-10">
                <Spinner size={18} />
              </div>
            ) : preview.isError ? (
              <p className="px-4 py-10 text-center text-xs text-red-600">
                {t('history.previewFailed')}
              </p>
            ) : (
              <div className="px-2 py-3">
                {preview.data ? <MarkdownText text={preview.data} /> : <p className="px-2 text-xs text-sub">{t('history.emptyDoc')}</p>}
              </div>
            )}
          </div>
        </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span role={error ? 'alert' : undefined} className="min-w-0 flex-1 text-xs text-red-600">
            {error}
          </span>
          <ConfirmPopover
            open={confirmRestore}
            onCancel={() => setConfirmRestore(false)}
            onConfirm={doRestore}
            message={t('history.restoreConfirm')}
            confirmLabel={t('common.restore')}
          >
            <Button variant="primary" busy={restore.isPending} disabled={!selected} icon={<RestoreIcon size={15} />} onClick={() => setConfirmRestore(true)}>
              {t('history.restoreThis')}
            </Button>
          </ConfirmPopover>
        </div>
      </div>
    </Modal>
  )
}
