import type { PageKind } from '@inkling/shared'
import { t } from '../i18n'

export function kindLabel(kind: PageKind): string {
  if (kind === 'folder') return t('common.folder')
  if (kind === 'canvas') return t('common.canvas')
  if (kind === 'collection') return t('common.database')
  return t('common.document')
}
