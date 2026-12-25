import { useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import type { PageMetaDTO, RolePolicy, WorkspaceCapabilities, WorkspaceDTO } from '@inkling/shared'
import {
  ApiError,
  triggerDownload,
  useImportFolder,
  useImportWorkspace,
  useUpdateWorkspaceSettings,
  useWorkspaceSettings,
} from '../api'
import { useT } from '../i18n'
import { toast } from '../lib/toast'
import { DownloadIcon, UploadIcon } from './Icons'
import { NotionImportModal } from './NotionImportModal'
import { useFeatureOff } from './quota/features'
import { Group, Row, ROW_BUTTON, Select } from './SettingsRows'
import { Spinner } from './Spinner'

const MAX_FILES = 300

/** Workspace settings → Import and export (docs/adr/2692-*): the one place for both, out of the workspace menu. */
export function WorkspaceFiles({ ws, can }: { ws: WorkspaceDTO; can: WorkspaceCapabilities }) {
  const t = useT()
  const navigate = useNavigate()
  const wsId = ws.id
  // DISABLED_FEATURES=notion-import (docs/adr/2507-*): the server refuses a Notion import
  const notionOff = useFeatureOff('notion-import')
  const settings = useWorkspaceSettings(wsId).data?.settings
  const update = useUpdateWorkspaceSettings(wsId)
  const importWs = useImportWorkspace(wsId)
  const importFolder = useImportFolder(wsId)
  const importing = importWs.isPending || importFolder.isPending
  const fileRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  // ?import=notion: the command of that name opens the dialog itself
  const [params, setParams] = useSearchParams()
  const showNotion = params.get('import') === 'notion' && !notionOff
  const setNotion = (on: boolean) => setParams(on ? { tab: 'files', import: 'notion' } : { tab: 'files' }, { replace: true })

  const openFirst = (pages: PageMetaDTO[]) => {
    if (pages[0]) navigate(`/w/${wsId}/p/${pages[0].id}`)
  }
  const failed = (fallback: string) => (err: unknown) => setError(err instanceof ApiError ? err.message : fallback)

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError(null)
    importWs.mutate(
      { file },
      {
        onSuccess: ({ pages, duplicateAttachments }) => {
          // Identical attachments were stored once (docs/adr/1122-*).
          if (duplicateAttachments > 0) toast({ message: t('workspace.importDuplicates', { count: duplicateAttachments }) })
          openFirst(pages)
        },
        onError: failed(t('workspace.importFailed')),
      },
    )
  }

  // Folder picked → keep only .md files (skip .git, node_modules and hidden files)
  const onFolder = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (picked.length === 0) return
    const files = picked
      .map((file) => ({ path: file.webkitRelativePath || file.name, file }))
      .filter(({ path }) => {
        const segs = path.split('/')
        if (segs.some((s) => s.startsWith('.') || s === 'node_modules' || s === '__MACOSX')) return false
        return /\.md$/i.test(path)
      })
    setError(null)
    if (files.length === 0) return setError(t('workspace.noMdFiles'))
    if (files.length > MAX_FILES) return setError(t('workspace.tooManyFiles', { count: files.length, max: MAX_FILES }))
    importFolder.mutate({ files }, { onSuccess: openFirst, onError: failed(t('workspace.importFolderFailed')) })
  }

  const button = (label: string, icon: ReactNode, onClick: () => void, disabled: boolean, name: string) => (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      // "Choose file…" twice on one screen: the name says which
      aria-label={`${name}: ${label}`}
      className={ROW_BUTTON}
    >
      {icon}
      {label}
    </button>
  )
  const up = (busy: boolean) => (busy ? <Spinner size={14} /> : <UploadIcon size={14} />)
  const policies: { value: RolePolicy; label: string }[] = [
    { value: 'owners', label: t('wsSettings.policyOwners') },
    { value: 'admins', label: t('wsSettings.policyAdmins') },
    { value: 'members', label: t('wsSettings.policyMembers') },
  ]

  return (
    <>
      <Group title={t('wsSettings.groupImport')}>
        <Row title={t('wsSettings.importFiles')} desc={t('wsSettings.importFilesDesc')}>
          {button(t('wsSettings.chooseFile'), up(importWs.isPending), () => fileRef.current?.click(), importing, t('wsSettings.importFiles'))}
        </Row>
        <Row title={t('wsSettings.importFolder')} desc={t('wsSettings.importFolderDesc')}>
          {button(t('wsSettings.chooseFolder'), up(importFolder.isPending), () => folderRef.current?.click(), importing, t('wsSettings.importFolder'))}
        </Row>
        {!notionOff && (
          <Row title={t('wsSettings.importNotion')} desc={t('wsSettings.importNotionDesc')}>
            {button(t('wsSettings.chooseFile'), up(false), () => setNotion(true), importing, t('wsSettings.importNotion'))}
          </Row>
        )}
      </Group>
      {error && (
        <p role="alert" className="-mt-5 mb-8 px-1 text-xs text-red-600">
          {error}
        </p>
      )}

      <Group title={t('wsSettings.groupExport')}>
        <Row title={t('wsSettings.exportNow')} desc={t(can.export ? 'wsSettings.exportNowDesc' : 'wsSettings.exportNotAllowed')}>
          {can.export &&
            button(
              t('wsSettings.exportButton'),
              <DownloadIcon size={14} />,
              () => triggerDownload(`/api/workspaces/${wsId}/export`),
              false,
              t('wsSettings.exportNow'),
            )}
        </Row>
        {settings && (
          <Row title={t('wsSettings.exportPolicy')} desc={t('wsSettings.exportPolicyDesc')} stack>
            <Select
              value={settings.exportPolicy}
              options={policies}
              disabled={!can.editSettings || update.isPending}
              label={t('wsSettings.exportPolicy')}
              onChange={(v) => {
                setError(null)
                update.mutate({ exportPolicy: v }, { onError: failed(t('wsSettings.saveFailed')) })
              }}
            />
          </Row>
        )}
      </Group>

      <input ref={fileRef} type="file" accept=".md,.zip" className="hidden" onChange={onFile} data-testid="import-file" />
      <input
        ref={folderRef}
        type="file"
        // @ts-expect-error — non-standard attribute (supported by all major browsers), missing from React's types
        webkitdirectory=""
        multiple
        className="hidden"
        onChange={onFolder}
      />
      <NotionImportModal open={showNotion} onClose={() => setNotion(false)} wsId={wsId} />
    </>
  )
}
