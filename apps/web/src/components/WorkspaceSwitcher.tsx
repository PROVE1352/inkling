import { useRef, useState } from 'react'
import { WorkspaceAvatar } from './WorkspaceAvatar'
import { useNavigate } from 'react-router'
import {
  createWorkspaceSchema,
  joinWorkspaceSchema,
  type WorkspaceDTO,
} from '@inkling/shared'
import {
  ApiError,
  useCreateWorkspace,
  useJoinWorkspace,
  useMembers,
} from '../api'
import {
  ChevronDownIcon,
  PlusIcon,
  SettingsIcon,
  SlidersIcon,
  UsersIcon,
} from './Icons'
import { Modal } from './Modal'
import { GuestBadge } from './GuestBadge'
import { WorkspaceSwitcherList } from './WorkspaceSwitcherList'
import { WorkspaceOrganizer } from './WorkspaceOrganizer'
import { Spinner } from './Spinner'
import { useDismiss } from '../lib/useDismiss'
import { t, useT } from '../i18n'

const tile =
  'flex min-w-0 items-center gap-2 rounded-lg bg-hover px-2.5 py-2 text-left text-sm font-medium text-ink transition-colors duration-150 hover:bg-active'
const action = 'nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover'
/** An icon as wide as the avatars of the list, so all names start on one line. */
const glyph = 'mx-px shrink-0 text-sub'

export function WorkspaceSwitcher({
  wsId,
  workspaces,
}: {
  wsId: string
  workspaces: WorkspaceDTO[]
}) {
  useT()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [showJoin, setShowJoin] = useState(false)
  const [showOrganize, setShowOrganize] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  const current = workspaces.find((w) => w.id === wsId)
  const guest = current?.role === 'guest'
  // asked for when the menu is open; the count is a detail, the button works without it
  const memberCount = useMembers(open && !guest ? wsId : '').data?.length

  useDismiss(ref, open, () => setOpen(false))

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-hover"
      >
        <WorkspaceAvatar name={current?.name ?? t('workspace.fallbackName')} icon={current?.icon} />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">
          {current?.name ?? t('workspace.fallbackName')}
        </span>
        {guest && <GuestBadge />}
        <ChevronDownIcon size={16} className="shrink-0 text-sub" />
      </button>

      {open && (
        <div className="nd-pop nd-menu absolute left-0 right-0 top-full z-40 mt-1 flex max-h-[calc(100dvh-4.5rem)] origin-top flex-col overflow-hidden [@media(max-height:560px)]:overflow-y-auto">
          {/* A guest has no workspace menu: members and settings answer 403 (docs/adr/1252-*). */}
          {!guest && (
            <>
              {/* Members, sharing, agents, audit, import and export … live on one screen (docs/adr/0945-*, 2692-*) */}
              <div className="grid shrink-0 grid-cols-2 gap-1.5">
                <button
                  type="button"
                  aria-label={t('members.title')}
                  onClick={() => {
                    setOpen(false)
                    navigate(`/w/${wsId}/workspace-settings?tab=members`)
                  }}
                  className={tile}
                >
                  <UsersIcon size={16} className="text-sub" />
                  <span className="truncate">
                    {t('workspace.members')}
                    {memberCount !== undefined && <span className="ml-1 font-normal tabular-nums text-sub">{memberCount}</span>}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t('wsSettings.menu')}
                  onClick={() => {
                    setOpen(false)
                    navigate(`/w/${wsId}/workspace-settings`)
                  }}
                  className={tile}
                >
                  <SettingsIcon size={16} className="text-sub" />
                  <span className="truncate">{t('workspace.settings')}</span>
                </button>
              </div>
            </>
          )}
          <div className={`flex shrink-0 items-center justify-between py-1 pl-2 pr-0.5 text-xs font-medium text-sub ${guest ? '' : 'mt-1.5'}`}>
            {t('wsGroups.title')}
            <button
              type="button"
              data-testid="ws-organize"
              aria-label={t('wsGroups.organize')}
              title={t('wsGroups.organize')}
              onClick={() => {
                setOpen(false)
                setShowOrganize(true)
              }}
              className="nd-tap grid size-7 place-items-center rounded-md transition-colors duration-150 hover:bg-hover hover:text-ink"
            >
              <SlidersIcon size={15} />
            </button>
          </div>
          {/* groups and "Archived" once the person has any; the plain list otherwise (docs/adr/2300-*) */}
          <WorkspaceSwitcherList
            wsId={wsId}
            workspaces={workspaces}
            onPick={(w) => {
              setOpen(false)
              if (w.id !== wsId) navigate(`/w/${w.id}`)
            }}
          />
          <div className="shrink-0">
            <div role="separator" className="nd-menu-sep" />
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                setShowCreate(true)
              }}
              className={action}
            >
              <PlusIcon size={16} className={glyph} /> {t('workspace.new')}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                setShowJoin(true)
              }}
              className={action}
            >
              <span aria-hidden className="w-[18px] text-center text-sub">＃</span> {t('workspace.joinWithCode')}
            </button>
          </div>
        </div>
      )}

      <Modal open={showOrganize} onClose={() => setShowOrganize(false)} title={t('wsGroups.title')} size="md">
        <WorkspaceOrganizer />
      </Modal>
      <CreateWorkspaceModal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        onDone={(ws) => {
          setShowCreate(false)
          navigate(`/w/${ws.id}`)
        }}
      />
      <JoinWorkspaceModal
        open={showJoin}
        onClose={() => setShowJoin(false)}
        onDone={(ws) => {
          setShowJoin(false)
          navigate(`/w/${ws.id}`)
        }}
      />
    </div>
  )
}

function CreateWorkspaceModal({
  open,
  onClose,
  onDone,
}: {
  open: boolean
  onClose: () => void
  onDone: (ws: WorkspaceDTO) => void
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const create = useCreateWorkspace()

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const parsed = createWorkspaceSchema.safeParse({ name })
    if (!parsed.success) {
      setError(t('workspace.nameRequired'))
      return
    }
    create.mutate(parsed.data, {
      onSuccess: (ws) => {
        setName('')
        onDone(ws)
      },
      onError: (err) => setError(err instanceof ApiError ? err.message : t('workspace.createFailed')),
    })
  }

  return (
    <Modal open={open} onClose={onClose} title={t('workspace.new')}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('workspace.namePlaceholder')}
          className="rounded-md border border-line bg-app px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={create.isPending}
          className="flex items-center justify-center gap-2 rounded-md bg-accent px-3 py-2 text-sm font-medium text-white transition duration-150 hover:opacity-90 active:scale-[.98] disabled:opacity-60"
        >
          {create.isPending && <Spinner size={16} className="border-white/40 border-t-white" />}
          {t('common.create')}
        </button>
      </form>
    </Modal>
  )
}

function JoinWorkspaceModal({
  open,
  onClose,
  onDone,
}: {
  open: boolean
  onClose: () => void
  onDone: (ws: WorkspaceDTO) => void
}) {
  const t = useT()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const join = useJoinWorkspace()

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const parsed = joinWorkspaceSchema.safeParse({ inviteCode: code })
    if (!parsed.success) {
      setError(t('workspace.codeRequired'))
      return
    }
    join.mutate(parsed.data, {
      onSuccess: (ws) => {
        setCode('')
        onDone(ws)
      },
      onError: (err) => {
        if (err instanceof ApiError && err.code === 'INVALID_CODE') {
          setError(t('workspace.codeInvalid'))
        } else {
          setError(err instanceof ApiError ? err.message : t('workspace.joinFailed'))
        }
      },
    })
  }

  return (
    <Modal open={open} onClose={onClose} title={t('workspace.joinWithCode')}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <input
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder={t('workspace.codePlaceholder')}
          className="rounded-md border border-line bg-app px-3 py-2 text-sm uppercase tracking-wider text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={join.isPending}
          className="flex items-center justify-center gap-2 rounded-md bg-accent px-3 py-2 text-sm font-medium text-white transition duration-150 hover:opacity-90 active:scale-[.98] disabled:opacity-60"
        >
          {join.isPending && <Spinner size={16} className="border-white/40 border-t-white" />}
          {t('workspace.join')}
        </button>
      </form>
    </Modal>
  )
}
