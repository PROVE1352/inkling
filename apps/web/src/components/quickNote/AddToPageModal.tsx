import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import type { PageMetaDTO } from '@inkling/shared'
import { useDeletePage, usePages } from '../../api'
import { useT } from '../../i18n'
import { outbox } from '../../lib/offline/runtime'
import { addNoteTo } from '../../lib/quickNote'
import { toast } from '../../lib/toast'
import { Modal } from '../Modal'
import { PageIconGlyph } from '../PageIconGlyph'
import { Spinner } from '../Spinner'
import { Input } from '../ui/Field'
import { ListRow } from '../ui/Group'
import { Notice } from '../ui/Notice'

const LISTED = 50

/** A quick note goes to the end of a page and then to the trash (docs/adr/3043-*). */
export function AddToPageModal({ open, onClose, wsId, page }: { open: boolean; onClose: () => void; wsId: string; page: PageMetaDTO }) {
  const t = useT()
  const navigate = useNavigate()
  const pages = usePages(wsId)
  const trash = useDeletePage(wsId)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (pages.data ?? [])
      .filter((p) => p.kind === 'doc' && !p.deletedAt && p.id !== page.id && !outbox.unmade(p.id) && (!q || p.title.toLowerCase().includes(q)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, LISTED)
  }, [pages.data, query, page.id])

  const add = async (to: PageMetaDTO) => {
    if (busy) return
    setBusy(to.id)
    setFailed(null)
    try {
      if (outbox.unmade(page.id)) throw new TypeError('not uploaded yet')
      await addNoteTo(page, to.id)
      const href = `/w/${wsId}/p/${to.id}`
      const said = () =>
        toast({ message: t('quick.added', { title: to.title || t('common.untitled') }), actionLabel: t('common.open'), onAction: () => navigate(href) })
      trash.mutate(page.id, {
        onSuccess: () => {
          onClose()
          said()
          if (window.location.pathname.endsWith(`/p/${page.id}`)) navigate(href, { replace: true })
        },
        onError: () => setBusy(null),
      })
    } catch (err) {
      setBusy(null)
      setFailed(err instanceof TypeError ? t('offline.noConnection') : t('quick.cannotAdd'))
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t('quick.addTitle')}>
      <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('quick.findPage')} aria-label={t('quick.findPage')} />
      {failed && (
        <div className="mt-2">
          <Notice tone="danger">{failed}</Notice>
        </div>
      )}
      <ul className="nd-scroll -mx-2 mt-2 max-h-[50dvh] overflow-y-auto" aria-busy={!!busy}>
        {shown.map((p) => (
          <li key={p.id}>
            <ListRow
              icon={<PageIconGlyph page={p} size={16} />}
              title={p.title || t('common.untitled')}
              end={busy === p.id ? <Spinner size={14} /> : undefined}
              onClick={() => void add(p)}
              testId="add-to-page"
            />
          </li>
        ))}
      </ul>
    </Modal>
  )
}
