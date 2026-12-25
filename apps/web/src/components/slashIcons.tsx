import type { ReactNode } from 'react'
import { ChartGlyph } from './charts/ChartPanel'
import { CheckSquareIcon, DatabaseIcon, FileTextIcon, GlobeIcon, ImageIcon } from './Icons'

// The slash menu's icons: line drawings in the style of Icons.tsx (24 box, 1.8 stroke). BlockNote's own set
// mixes outlined and filled glyphs, and Inkling's blocks had an emoji (💡) and letters (∑, x², ▦) beside them.
// Keyed by the item keys of lib/slashLayout.ts. The block handle menu uses the same ones.

const SIZE = 18

function Line({ children }: { children: ReactNode }) {
  return (
    <svg
      width={SIZE}
      height={SIZE}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/** 1–6 in the right half of the box, drawn between y 10 and 18. */
const DIGIT = [
  'M17 11.5 19.2 10v8',
  'M16 12a2.2 2.2 0 1 1 4.1 1.1C19.2 14.9 16 16 16 18h4.6',
  'M16 10h4.4l-2.6 3.2a2.4 2.4 0 1 1-2 3.9',
  'M19.4 18v-8L15.6 15.6h5.2',
  'M20.2 10h-3.6l-.4 3.7a2.5 2.5 0 1 1-.3 3.6',
  'M19.4 10c-2.2 1-3.5 3-3.5 5.5a2.4 2.4 0 1 0 2.4-2.4c-1.2 0-2.1.8-2.4 1.8',
]
const heading = (level: number) => (
  <Line>
    <path d="M3.5 6v12M11.5 6v12M3.5 12h8" />
    <path d={DIGIT[level - 1]} />
  </Line>
)
const toggleHeading = (level: number) => (
  <Line>
    <path d="M1.8 9.6v4.8L4.8 12zM8.3 6.5v11M13.7 6.5v11M8.3 12h5.4" />
    <path d={DIGIT[level - 1]} />
  </Line>
)
const columns = (dividers: string) => (
  <Line>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d={dividers} />
  </Line>
)

const table = (
  <Line>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 9.5h18M3 14.75h18M9.5 9.5V20" />
  </Line>
)

export const SLASH_ICONS: Record<string, ReactNode> = {
  paragraph: (
    <Line>
      <path d="M5 8V5.5h14V8M12 5.5v13M9.5 18.5h5" />
    </Line>
  ),
  heading: heading(1),
  heading_2: heading(2),
  heading_3: heading(3),
  heading_4: heading(4),
  heading_5: heading(5),
  heading_6: heading(6),
  toggle_heading: toggleHeading(1),
  toggle_heading_2: toggleHeading(2),
  toggle_heading_3: toggleHeading(3),
  bullet_list: (
    <Line>
      <path d="M10 6h10M10 12h10M10 18h10M5 6h.01M5 12h.01M5 18h.01" />
    </Line>
  ),
  numbered_list: (
    <Line>
      <path d="M11 6h9M11 12h9M11 18h9" />
      <path d="M4 5.2 5.5 4.2V9M3.8 15.4a1.4 1.4 0 1 1 2.6.8L3.8 19.6h2.9" />
    </Line>
  ),
  check_list: <CheckSquareIcon size={SIZE} />,
  toggle_list: (
    <Line>
      <path d="m4 4 3.5 3L4 10M12 7h8M12 12h8M12 17h8" />
    </Line>
  ),
  table,
  table_size: table,
  quote: (
    <Line>
      <path d="M10 7H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h4zM10 7v7c0 2-1.2 3.2-3.5 3.6M20 7h-4a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h4zM20 7v7c0 2-1.2 3.2-3.5 3.6" />
    </Line>
  ),
  callout: (
    <Line>
      <path d="M9 17.5h6M10 21h4M8.7 14.6a6 6 0 1 1 6.6 0c-.5.4-.8 1-.8 1.6v1.3h-5v-1.3c0-.6-.3-1.2-.8-1.6z" />
    </Line>
  ),
  code_block: (
    <Line>
      <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />
    </Line>
  ),
  divider: (
    <Line>
      <path d="M3 12h18" />
    </Line>
  ),
  columns_2: columns('M12 4v16'),
  columns_3: columns('M9 4v16M15 4v16'),
  image: <ImageIcon size={SIZE} />,
  file: <FileTextIcon size={SIZE} />,
  link_embed: <GlobeIcon size={SIZE} />,
  db_new: <DatabaseIcon size={SIZE} />,
  db_view: <DatabaseIcon size={SIZE} />,
  chart: <ChartGlyph size={SIZE} />,
  query: (
    <Line>
      <path d="M3 6h18M3 12h7M3 18h6" />
      <circle cx="16" cy="15" r="3.5" />
      <path d="m18.6 17.6 2.4 2.4" />
    </Line>
  ),
  button: (
    <Line>
      <rect x="3" y="5" width="18" height="10" rx="3" />
      <path d="m12 11 1.8 8 1.7-2.8 3.2-.6z" />
    </Line>
  ),
  math: (
    <Line>
      <path d="M18 7.5V5H6l6.5 7L6 19h12v-2.5" />
    </Line>
  ),
  inline_math: (
    <Line>
      <path d="m4 9 8 10M12 9 4 19M16 6.2a2 2 0 1 1 3.7 1C19 8.5 16 9.4 16 11h4" />
    </Line>
  ),
  emoji: (
    <Line>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5a4.2 4.2 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
    </Line>
  ),
  video: (
    <Line>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m10 9 5 3-5 3z" />
    </Line>
  ),
  audio: (
    <Line>
      <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" />
    </Line>
  ),
}
