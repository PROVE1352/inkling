/**
 * The value of a "Files & photos" property (`files`, docs/adr/2952-*): a list of files uploaded to this server, stored in
 * the row's props as `[{ url: '/files/<id>', mime, name }]`. The address is the whole of `url`, so everything that looks for
 * the files a page uses (docs/adr/2606-*) finds a cell like a body. `mime` and `name` are written by the server from its own
 * record of the file, whatever the request said. Whoever opens the file is asked about by the file's page, never by the cell.
 *
 * This file must not import values from './index' (index re-exports it); type imports are fine.
 */

/** Files in one cell. */
export const FILES_MAX = 20
const NAME_MAX = 200

/** In the order jsonb gives the keys back in, so a value written and the same value read compare equal as text. */
export interface FileItem {
  /** `/files/<id>`; never another address */
  url: string
  mime: string
  name: string
}

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const URL_RE = new RegExp(`^/files/(${ID})$`, 'i')
const ID_RE = new RegExp(`^${ID}$`, 'i')

export const fileItem = (f: { id: string; name: string; mime: string }): FileItem => ({ url: `/files/${f.id}`, mime: f.mime, name: f.name })

/** The file somebody names: an id, `/files/<id>`, or an object with one of them. Any other address is null. */
export function fileIdOf(v: unknown): string | null {
  if (typeof v === 'string') {
    const s = v.trim()
    return (ID_RE.test(s) ? s : (URL_RE.exec(s)?.[1] ?? null))?.toLowerCase() ?? null
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as { id?: unknown; url?: unknown }
  return typeof o.url === 'string' ? fileIdOf(o.url) : typeof o.id === 'string' ? fileIdOf(o.id) : null
}

/** The files of a stored cell. Whatever else is under the key (an older value, another type's) is no file. */
export function fileItems(value: unknown): FileItem[] {
  if (!Array.isArray(value)) return []
  const out: FileItem[] = []
  for (const v of value) {
    if (out.length >= FILES_MAX) break
    if (!v || typeof v !== 'object') continue
    const { url, mime, name } = v as Record<string, unknown>
    if (typeof url !== 'string' || !URL_RE.test(url) || out.some((x) => x.url === url)) continue
    out.push({ url, mime: typeof mime === 'string' ? mime : '', name: typeof name === 'string' && name ? name.slice(0, NAME_MAX) : 'file' })
  }
  return out
}

/** "a.png, b.pdf": what the cell says where no picture can be shown. */
export const fileNames = (value: unknown): string => fileItems(value).map((f) => f.name).join(', ')

const PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])
/** Drawn as a picture; the types the server sends to be shown, not downloaded. */
export const isPictureItem = (f: Pick<FileItem, 'mime'>): boolean => PICTURES.has(f.mime)
