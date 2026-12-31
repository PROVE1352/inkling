import type { PageMetaDTO } from '@inkling/shared'
import { t } from '../i18n'
import { askConfirm } from './confirm'
import { comesUnderLimit } from './pageLimit'

/** Asks before a move puts a page everyone sees under a limit (docs/adr/3014-*). True: go on. */
export async function mayComeUnderLimit(pages: readonly PageMetaDTO[] | undefined, moving: readonly string[], parentId: string | null): Promise<boolean> {
  const source = comesUnderLimit(pages, moving, parentId)
  if (!source) return true
  const roles = source.limitedTo?.length ? source.limitedTo.join(', ') : t('roles.nobody')
  return askConfirm(t('roles.moveInto', { title: source.title || t('common.untitled'), roles }), t('roles.move'), { tone: 'plain' })
}
