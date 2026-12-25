/**
 * Which stored values of a row may leave (docs/adr/2905-*). A removed property leaves its values in the rows, so that
 * it can be put back, and a row moved from another database keeps the values it had there. Nothing on the screen shows
 * them, so whoever shares a database cannot know they are there. The web app of a member gets the row as it is stored;
 * a guest, a connection (API token, AI) and a template get the values of the properties the database has now.
 */
import { isDeepStrictEqual } from 'node:util'
import { AGENT_PROP_PREFIX, FORM_TITLE_FIELD, isFilterGroup, VIA_PROP_PREFIX, viewConfigSchema, viewFilterOf, VOTED_PROP_PREFIX, VOTERS_PROP_PREFIX } from '@inkling/shared'
import type { CollectionField, FilterCondition, FilterGroup, ViewConfig, WorkspaceAccessRole } from '@inkling/shared'
import { currentConnectionKey } from '../agentAccess'

type Props = Record<string, unknown>

/** Keys served next to the value of a property: who made it, whose agent has it, the votes. Never for a guest. */
const NEXT_TO = [VIA_PROP_PREFIX, AGENT_PROP_PREFIX, VOTED_PROP_PREFIX, VOTERS_PROP_PREFIX]

/** The keys of `props` that belong to these properties. One set for all rows: a database can have 100,000. */
export function definedKeys(fields: Pick<CollectionField, 'id'>[], nextTo: readonly string[] = []): Set<string> {
  return new Set(fields.flatMap((f) => [f.id, ...nextTo.map((p) => p + f.id)]))
}

/** `props` with these keys only; the same object when it has no other. */
export function onlyKeys(props: Props, keys: ReadonlySet<string>): Props {
  let other = false
  for (const k in props) if (!keys.has(k)) other = true
  if (!other) return props
  const out: Props = {}
  for (const k in props) if (keys.has(k)) out[k] = props[k]
  return out
}

/** The values of these rows for whoever this request answers (in place): the last step before they are sent. */
export function serveProps(fields: CollectionField[], rows: { props?: Props }[], role: WorkspaceAccessRole): void {
  const guest = role === 'guest'
  if (!guest && currentConnectionKey() === null) return
  const keys = definedKeys(fields, guest ? [] : NEXT_TO)
  for (const r of rows) r.props = onlyKeys(r.props ?? {}, keys)
}

/** A view without its conditions and form questions on properties that are gone: they decide nothing, but still say what was looked for. */
export function definedConfig<T extends ViewConfig>(config: T, fields: Pick<CollectionField, 'id'>[]): T {
  if (!config.filters && !config.filter && !config.form) return config
  const has = new Set(fields.map((f) => f.id))
  const known = (list: FilterCondition[]) => list.filter((c) => has.has(c.fieldId))
  return {
    ...config,
    ...(config.filters ? { filters: config.filters.filter((c) => has.has(c.fieldId)) } : {}),
    ...(config.filter
      ? { filter: { ...config.filter, items: config.filter.items.flatMap((i): (FilterCondition | FilterGroup)[] => (isFilterGroup(i) ? [{ ...i, items: known(i.items) }] : known([i]))) } }
      : {}),
    ...(config.form ? { form: { ...config.form, fields: config.form.fields.filter((q) => q.fieldId === FORM_TITLE_FIELD || has.has(q.fieldId)) } } : {}),
  }
}

/**
 * The settings a connection sends, with what `definedConfig` kept from it put back where it was: it cannot have meant to
 * remove what it was never shown. `stored` is the view as it is now. Left out when the result would pass a limit.
 */
export function keepUnseen(stored: ViewConfig, next: ViewConfig, fields: Pick<CollectionField, 'id'>[]): ViewConfig {
  const has = new Set(fields.map((f) => f.id))
  const out: ViewConfig = { ...next }
  type Item = FilterCondition | FilterGroup
  const seenOf = (i: Item): Item | null => (isFilterGroup(i) ? { ...i, items: i.items.filter((c) => has.has(c.fieldId)) } : has.has(i.fieldId) ? i : null)
  const unseenOf = (i: Item): Item => (isFilterGroup(i) ? { ...i, items: i.items.filter((c) => !has.has(c.fieldId)) } : i)

  if (stored.filters?.some((c) => !has.has(c.fieldId))) {
    // a list that became a tree takes them into the tree
    if (out.filter && !stored.filter) out.filter = { ...out.filter, items: weave<Item>(stored.filters, out.filter.items, seenOf, unseenOf) }
    else out.filters = weave(stored.filters, out.filters ?? [], (c) => (has.has(c.fieldId) ? c : null), (c) => c)
  }
  if (stored.filter?.items.some((i) => !isDeepStrictEqual(seenOf(i), i))) {
    // the tree wins over the flat list (viewFilterOf), so the list goes into it
    const tree = out.filter ?? viewFilterOf(out) ?? { mode: stored.filter.mode, items: [] }
    out.filter = { ...tree, items: weave<Item>(stored.filter.items, tree.items, seenOf, unseenOf) }
    if (!next.filter && out.filters?.length) out.filters = []
  }
  if (stored.form && out.form) {
    const known = (q: { fieldId: string }) => q.fieldId === FORM_TITLE_FIELD || has.has(q.fieldId)
    out.form = { ...out.form, fields: weave(stored.form.fields, out.form.fields, (q) => (known(q) ? q : null), (q) => q) }
  }
  return viewConfigSchema.safeParse(out).success ? out : next
}

/** `next` with the items of `stored` that were served in part or not at all, each after the one it stood behind. */
function weave<T>(stored: T[], next: T[], seenOf: (item: T) => T | null, unseenOf: (item: T) => T): T[] {
  const out = [...next]
  const find = (item: T) => out.findIndex((x) => isDeepStrictEqual(x, item))
  let at = 0
  for (const item of stored) {
    const seen = seenOf(item)
    const here = find(item)
    const served = here < 0 && seen ? find(seen) : here
    if (served >= 0) out[served] = item
    else if (!isDeepStrictEqual(seen, item)) out.splice(at, 0, unseenOf(item))
    else continue // shown to it, and gone now: removed
    at = (served >= 0 ? served : at) + 1
  }
  return out
}
