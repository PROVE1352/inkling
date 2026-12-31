import { useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { usePages, useSharedList, useUnshare } from '../api'
import type { SharedItemDTO } from '../api'
import { Spinner } from '../components/Spinner'
import { ClockIcon, ExternalLinkIcon, FileJumpIcon, GlobeIcon, LinkIcon, MoreHorizontalIcon, TrashIcon } from '../components/Icons'
import { MENU_BOX, MenuList } from '../components/MenuList'
import { PageIconGlyph } from '../components/PageIconGlyph'
import { Popover } from '../components/Popover'
import { ExpiryEditor } from '../components/ShareLinkOptions'
import { Button, IconButton } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Group, RowText } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { copyText } from '../lib/clipboard'
import { askConfirm } from '../lib/confirm'
import { pagePath } from '../lib/searchText'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import { fmtDate, useT } from '../i18n'

// Workspace web-share list: /w/:wsId/shared. The pages and folders published via "Share to web" (page header or tree
// menu) in one place: what is open to anyone now, first what stays open until somebody thinks of it (docs/adr/3141-*),
// and links that do not open (expired, not started yet) apart from it. Copy a link, open it, or (owner) give it an end
// or stop sharing.
export function SharedView() {
  const { wsId } = useParams()
  const ws = wsId ?? ''
  const t = useT()
  const list = useSharedList(ws)
  const pages = usePages(ws)
  const byId = useMemo(() => new Map((pages.data ?? []).map((p) => [p.id, p])), [pages.data])

  const items = list.data?.items ?? []
  const closed = (it: SharedItemDTO) => it.expired || it.notStarted
  const group = (title: string, of: SharedItemDTO[], testId: string) =>
    of.length > 0 && (
      <Group title={title} count={of.length} testId={testId}>
        <ul>
          {of.map((it) => (
            <SharedRow
              key={it.id}
              wsId={ws}
              item={it}
              path={pagePath(byId, it.parentId, t('common.untitled'))}
              canManage={list.data!.canManage}
            />
          ))}
        </ul>
      </Group>
    )

  return (
    <Screen title={t('shared.title')}>
      {list.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : list.isError ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void list.refetch()}>{t('common.retry')}</Button>}>
          {t('shared.loadFailed')}
        </Notice>
      ) : items.length === 0 ? (
        <EmptyState icon={<GlobeIcon size={20} />} title={t('shared.empty')} hint={t('shared.emptyHint')} />
      ) : (
        <>
          {/* who can see it: always in sight (docs/UI.md) */}
          <Notice>{t('shared.intro')}</Notice>
          {group(t('shared.noEndGroup'), items.filter((it) => !closed(it) && !it.expiresAt), 'shared-no-end')}
          {group(t('shared.openGroup'), items.filter((it) => !closed(it) && it.expiresAt), 'shared-open')}
          {group(t('shared.closedGroup'), items.filter(closed), 'shared-closed')}
        </>
      )}
    </Screen>
  )
}

function SharedRow({ wsId, item, path, canManage }: { wsId: string; item: SharedItemDTO; path: string; canManage: boolean }) {
  const navigate = useNavigate()
  const t = useT()
  const unshare = useUnshare(item.id)
  const moreRef = useRef<HTMLSpanElement>(null)
  const [more, setMore] = useState<false | 'list' | 'first'>(false)
  const endRef = useRef<HTMLSpanElement>(null)
  const [ending, setEnding] = useState<false | 'button' | 'menu'>(false)
  const url = `${window.location.origin}/s/${item.token}`
  const title = item.title || t('common.untitled')
  const copy = async () => toast({ message: (await copyText(url)) ? t('shared.linkCopied') : t('shared.copyFailed') })
  const stop = async () => {
    if (!(await askConfirm(t('shared.stopConfirm', { title }), t('shared.stopSharing')))) return
    unshare.mutate(undefined, { onError: () => toast({ message: t('shared.stopFailed') }) })
  }

  // How far it is open, then what it is (docs/adr/1170-*, 1171-*). A link without an end says so.
  const start = item.notStarted && item.startsAt ? t('shareLink.startsBadge', { date: fmtDate(item.startsAt, { dateStyle: 'medium', timeStyle: 'short' }) }) : null
  const state = [
    item.expired ? t('shareLink.expiredBadge') : start,
    !item.expired && (item.expiresAt ? t('shareLink.expiresBadge', { date: fmtDate(item.expiresAt) }) : !start && t('shared.noEnd')),
    item.hasPassword ? t('shared.withPassword') : t('shared.noPassword'),
  ].filter(Boolean)
  const about = [
    item.kind === 'folder' && item.exposedCount !== undefined && t('shared.exposedCount', { count: item.exposedCount }),
    path,
  ].filter(Boolean)

  return (
    <li className="nd-row nd-row-press" data-testid="shared-item">
      <button type="button" onClick={() => navigate(`/w/${wsId}/p/${item.id}`)} title={t('shared.edited', { time: relativeTime(item.updatedAt) })} className="nd-row-main gap-2.5">
        <span className="flex w-5 shrink-0 justify-center text-[15px] leading-none text-sub">
          <PageIconGlyph page={item} size={16} />
        </span>
        <RowText
          title={title}
          sub={
            // over two lines rather than cut: whether there is a password must be readable
            <span className="line-clamp-2 whitespace-normal">
              <span className={item.expired ? 'font-medium text-red-600' : 'text-ink'}>{state.join(' · ')}</span>
              {about.length > 0 && ` · ${about.join(' · ')}`}
            </span>
          }
        />
      </button>
      {canManage && !item.expiresAt && !item.notStarted && (
        // on a phone it is in the menu: the name needs the room
        <span ref={endRef} className="flex max-sm:hidden">
          <Button size="sm" variant="quiet" aria-haspopup="dialog" aria-expanded={ending === 'button'} onClick={() => setEnding((v) => (v ? false : 'button'))} data-testid="shared-set-end">
            {t('shared.setEnd')}
          </Button>
        </span>
      )}
      <IconButton label={t('shared.copyLink')} title={url} onClick={() => void copy()} className="pointer-coarse:size-9!">
        <LinkIcon size={16} />
      </IconButton>
      <span ref={moreRef} className="flex">
        <IconButton
          label={t('shared.more', { title })}
          aria-haspopup="menu"
          aria-expanded={!!more}
          onClick={(e) => setMore((v) => (v ? false : e.detail === 0 ? 'first' : 'list'))}
          className="pointer-coarse:size-9!"
        >
          <MoreHorizontalIcon size={16} />
        </IconButton>
      </span>
      {more && (
        <Popover anchorRef={moreRef} align="end" onClose={() => setMore(false)} className={MENU_BOX}>
          <MenuList
            label={t('shared.more', { title })}
            focus={more}
            onClose={() => setMore(false)}
            groups={[
              [
                { id: 'web', label: t('shared.openLink'), icon: <ExternalLinkIcon size={16} />, onSelect: () => window.open(url, '_blank', 'noopener,noreferrer') },
                { id: 'page', label: t('shared.openPage'), icon: <FileJumpIcon size={16} />, onSelect: () => navigate(`/w/${wsId}/p/${item.id}`) },
              ],
              canManage
                ? [
                    { id: 'end', label: item.expiresAt ? t('shared.changeEnd') : t('shared.setEnd'), icon: <ClockIcon size={16} />, onSelect: () => setEnding('menu'), testId: 'shared-end' },
                    { id: 'stop', label: t('shared.stopSharing'), icon: <TrashIcon size={16} />, danger: true, onSelect: () => void stop() },
                  ]
                : [],
            ]}
          />
        </Popover>
      )}
      {ending && (
        <Popover anchorRef={ending === 'button' ? endRef : moreRef} align="end" autoFocus onClose={() => setEnding(false)} className="flex w-max max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-2 p-3" role="dialog" aria-label={t('shared.setEnd')}>
          <ExpiryEditor pageId={item.id} ends={!!item.expiresAt} extraDays={null} onDone={() => setEnding(false)} onError={(message) => toast({ message })} />
        </Popover>
      )}
    </li>
  )
}
