// The slash menu's order and groups. BlockNote lists its own items by feature (quote and toggle list before
// body text, table under "Advanced"), and Inkling's blocks came after them in the order they were added. Here
// what is typed most comes first and what is rare (toggle headings, headings 4–6, video, audio) last.

import type { DefaultReactSuggestionItem } from '@blocknote/react'

/** Group label (i18n key) → item keys, in menu order. BlockNote's keys are its own (heading_2, check_list, …). */
export const SLASH_LAYOUT = [
  {
    group: 'slashMenu.basic',
    keys: [
      'paragraph',
      'heading',
      'heading_2',
      'heading_3',
      'bullet_list',
      'numbered_list',
      'check_list',
      'table',
      'table_size',
      'quote',
      'callout',
      'toggle_list',
      'code_block',
      'divider',
      'columns_2',
      'columns_3',
    ],
  },
  { group: 'slashMenu.media', keys: ['image', 'file', 'link_embed'] },
  { group: 'slashMenu.data', keys: ['db_new', 'db_view', 'chart', 'query', 'button'] },
  { group: 'slashMenu.math', keys: ['math', 'inline_math', 'emoji'] },
  {
    group: 'slashMenu.more',
    keys: ['toggle_heading', 'toggle_heading_2', 'toggle_heading_3', 'heading_4', 'heading_5', 'heading_6', 'video', 'audio'],
  },
] as const

export type SlashGroup = (typeof SLASH_LAYOUT)[number]['group']

/** A menu item with its key in the layout above (BlockNote's own items carry one; its type drops it). */
export type SlashItem = DefaultReactSuggestionItem & { key?: string }

const PLACE = new Map<string, { group: SlashGroup; at: number }>(
  SLASH_LAYOUT.flatMap((g) => g.keys.map((key) => [key, g.group] as const)).map(([key, group], at) => [key, { group, at }]),
)
/** Items the layout does not know (plugin blocks, a block BlockNote adds later) come right before the last group. */
const UNKNOWN = PLACE.get(SLASH_LAYOUT[SLASH_LAYOUT.length - 1].keys[0])!.at - 0.5

/**
 * The items in menu order, each with its group's label; an unknown item keeps its own group. While something is
 * typed (`searching`) the order in which the items were given decides, not the layout: there "/video" must find
 * the video block before the embed card that also answers to "video". Either way every group is one run: the
 * menu writes a label per run and keys it by the label, so a split group would show twice.
 */
export function arrangeSlashItems<T extends { key?: string; group?: string }>(
  items: readonly T[],
  label: (group: SlashGroup) => string,
  searching = false,
): T[] {
  const place = (i: T) => (i.key === undefined ? undefined : PLACE.get(i.key))
  const order = searching ? [...items] : [...items].sort((a, b) => (place(a)?.at ?? UNKNOWN) - (place(b)?.at ?? UNKNOWN))
  const runs = new Map<string | undefined, T[]>()
  for (const item of order) {
    const p = place(item)
    const it = p ? { ...item, group: label(p.group) } : item
    const run = runs.get(it.group)
    if (run) run.push(it)
    else runs.set(it.group, [it])
  }
  return [...runs.values()].flat()
}

/** The key that makes a block of this kind: a registry command, or BlockNote's own key when no command has it. */
export const SLASH_KEYS: Record<string, { command: string } | { spec: string }> = {
  paragraph: { command: 'editor.paragraph' },
  heading: { command: 'editor.heading1' },
  heading_2: { command: 'editor.heading2' },
  heading_3: { command: 'editor.heading3' },
  heading_4: { spec: 'Mod-Alt-4' },
  heading_5: { spec: 'Mod-Alt-5' },
  heading_6: { spec: 'Mod-Alt-6' },
  bullet_list: { command: 'editor.bulletList' },
  numbered_list: { command: 'editor.numberedList' },
  check_list: { command: 'editor.checkList' },
  toggle_list: { command: 'editor.toggleList' },
  code_block: { spec: 'Mod-Alt-c' },
  inline_math: { command: 'editor.inlineMath' },
}
