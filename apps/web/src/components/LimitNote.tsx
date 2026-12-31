import type { PageMetaDTO } from '@inkling/shared'
import { useT } from '../i18n'
import { holdsLimited, limitSource } from '../lib/pageLimit'
import { UsersIcon } from './Icons'

// The line over a page that only some people see, and over an open database or folder with such pages in it
// (docs/adr/3016-*). It opens the share dialog, which says who and why.
export function LimitNote({ page, pages, onOpen }: { page: PageMetaDTO; pages: PageMetaDTO[] | undefined; onOpen: () => void }) {
  const t = useT()
  const source = page.limited ? limitSource(pages, page.id) : null
  const mixed = !page.limited && holdsLimited(pages, page)
  if (!page.limited && !mixed) return null
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="limit-note"
      className="mb-2 flex max-w-full items-center gap-1.5 rounded-md bg-hover px-2.5 py-1 text-left text-xs text-sub transition-colors duration-150 hover:bg-active hover:text-ink pointer-coarse:min-h-11"
    >
      <UsersIcon size={12} className="shrink-0" />
      <span>
        {mixed
          ? t(page.kind === 'collection' ? 'roles.mixedDatabase' : 'roles.mixedFolder')
          : source?.limitedTo?.length
            ? t('roles.onlyThese', { roles: source.limitedTo.join(', ') })
            : t('roles.onlySome')}
      </span>
    </button>
  )
}
