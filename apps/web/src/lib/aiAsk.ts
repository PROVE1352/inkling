import type { QueryClient } from '@tanstack/react-query'
import type { AiMovePreviewDTO, PageMetaDTO } from '@inkling/shared'
import { ApiError, api, qk } from '../api'
import { t } from '../i18n'
import { effectiveAi } from './aiLevel'
import { askConfirm } from './confirm'
import { isEnvFile, looksSecret } from './secretText'
import { toast } from './toast'

// Questions about AI access (docs/adr/2767-*). A move, a removed line or a pasted key never changes what AI
// connections see by itself: the change is asked for, and "no" leaves the stricter side.

const failed = (err: unknown) => toast({ message: err instanceof ApiError ? err.message : t('aiAccess.saveFailed') })

/** Titles for a question: at most five, then how many more. */
export function titleLines(titles: string[], total = titles.length): string {
  const shown = titles.slice(0, 5).map((x) => `· ${x || t('common.untitled')}`)
  if (total > shown.length) shown.push(t('aiAccess.andMore', { count: total - shown.length }))
  return shown.join('\n')
}

/** After a move: the pages kept their limit. Where the new place allows more, a person may open them. */
export async function askAfterMove(qc: QueryClient, wsId: string, moved: { id: string; parentId: string | null }[]): Promise<void> {
  try {
    const opens: { id: string; parentId: string | null }[] = []
    const titles: string[] = []
    let total = 0
    for (const m of moved) {
      const { preview } = await api<{ preview: AiMovePreviewDTO }>(`/api/pages/${m.id}/ai-access/preview?parentId=${m.parentId ?? 'root'}`)
      if (!preview.widens || !preview.allowed) continue // nothing to ask someone who could not say yes
      opens.push(m)
      titles.push(...preview.opens.titles)
      total += preview.opens.total
    }
    if (!opens.length) return
    const ok = await askConfirm(total ? `${t('aiAccess.moveOpens')}\n\n${titleLines(titles, total)}` : t('aiAccess.moveWidens'), t('aiAccess.openThem'), {
      cancelLabel: t('aiAccess.keepLimit'),
      tone: 'plain',
      primary: 'cancel',
    })
    if (!ok) return
    for (const m of opens) await api(`/api/pages/${m.id}`, { method: 'PATCH', body: JSON.stringify({ parentId: m.parentId, aiAccess: 'follow' }) })
  } catch (err) {
    failed(err)
  } finally {
    void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
  }
}

/** After a line moved or went away: these pages keep the level it gave them. True when a person opened them. */
export async function askAboutLeft(left: PageMetaDTO[], open: () => Promise<unknown>): Promise<boolean> {
  if (!left.length) return false
  // the same section, so the same limits on all of them: may this person lift them?
  const may = await api<{ preview: AiMovePreviewDTO }>(`/api/pages/${left[0].id}/ai-access/preview?parentId=${left[0].parentId ?? 'root'}`).catch(() => null)
  if (!may?.preview.allowed) return false
  const ok = await askConfirm(`${t('aiAccess.lineLeft')}\n\n${titleLines(left.map((p) => p.title))}`, t('aiAccess.openThem'), {
    cancelLabel: t('aiAccess.keepLimit'),
    tone: 'plain',
    primary: 'cancel',
  })
  if (!ok) return false
  try {
    await open()
  } catch (err) {
    failed(err)
  }
  return true
}

/** A page or row made from a template that AI cannot see is hidden too: said to whoever made it, with the way to open it. */
export function sayHiddenFromAi(qc: QueryClient, wsId: string, ids: string[]): void {
  const open = async () => {
    try {
      for (const id of ids) await api(`/api/pages/${id}/ai-access`, { method: 'PUT', body: JSON.stringify({ level: null }) })
    } catch (err) {
      failed(err)
    } finally {
      void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
    }
  }
  toast({ message: t('aiAccess.madeHidden'), wrap: true, actionLabel: t('aiAccess.openThem'), onAction: () => void open() })
}

/** Pages asked about in this tab: a "no" is not asked again for the same page. */
const asked = new Set<string>()

async function offerToHide(qc: QueryClient, wsId: string, pageId: string): Promise<void> {
  if (asked.has(pageId)) return
  const pages = qc.getQueryData<PageMetaDTO[]>(qk.pages(wsId))
  if (!pages || effectiveAi(new Map(pages.map((p) => [p.id, p])), pageId).level === 'none') return
  asked.add(pageId)
  const ok = await askConfirm(`${t('aiAccess.secretAsk')}\n\n${t('aiAccess.secretWhy')}`, t('aiAccess.hide'), { cancelLabel: t('aiAccess.leaveOpen'), tone: 'plain' })
  if (!ok) return
  try {
    await api(`/api/pages/${pageId}/ai-access`, { method: 'PUT', body: JSON.stringify({ level: 'none' }) })
    toast({ message: t('aiAccess.hidden') })
  } catch (err) {
    failed(err)
  } finally {
    void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
  }
}

/** Called on every paste into a page; the paste itself goes on. */
export function noticeSecretPaste(event: ClipboardEvent, qc: QueryClient, wsId: string, pageId: string): false {
  if (looksSecret(event.clipboardData?.getData('text/plain') ?? '')) window.setTimeout(() => void offerToHide(qc, wsId, pageId), 0)
  return false
}

export function noticeSecretFile(name: string, qc: QueryClient, wsId: string, pageId: string | undefined): void {
  if (pageId && isEnvFile(name)) void offerToHide(qc, wsId, pageId)
}
