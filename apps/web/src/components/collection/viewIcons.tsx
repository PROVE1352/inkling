import type { ViewType } from '@inkling/shared'
import type { ReactNode } from 'react'
import { CalendarIcon, DatabaseIcon, PropertiesIcon } from '../Icons'

// One line icon per kind of view, for the tabs, the switcher and "New view". Drawn like components/Icons.tsx.
const Svg = ({ size, children }: { size: number; children: ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)

export function ViewIcon({ type, size = 16 }: { type: ViewType; size?: number }) {
  switch (type) {
    case 'list':
      return <PropertiesIcon size={size} />
    case 'calendar':
      return <CalendarIcon size={size} />
    case 'board':
      return (
        <Svg size={size}>
          <rect x="4" y="4" width="6.5" height="16" rx="2" />
          <rect x="13.5" y="4" width="6.5" height="10" rx="2" />
        </Svg>
      )
    case 'gallery':
      return (
        <Svg size={size}>
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.8" />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8" />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8" />
          <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8" />
        </Svg>
      )
    case 'timeline':
      return (
        <Svg size={size}>
          <path d="M4 6h9M8 12h10M12 18h8" strokeWidth={3} />
        </Svg>
      )
    case 'chart':
      return (
        <Svg size={size}>
          <path d="M5 20v-7M12 20V4M19 20v-11" />
        </Svg>
      )
    case 'flow':
      return (
        <Svg size={size}>
          <rect x="3" y="4" width="6" height="5" rx="1.6" />
          <rect x="3" y="15" width="6" height="5" rx="1.6" />
          <rect x="15" y="9.5" width="6" height="5" rx="1.6" />
          <path d="M9 6.5h1.5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9M12.5 12H15" />
        </Svg>
      )
    case 'form':
      return (
        <Svg size={size}>
          <rect x="4" y="4" width="16" height="6" rx="2" />
          <rect x="4" y="14" width="16" height="6" rx="2" />
        </Svg>
      )
    default:
      return <DatabaseIcon size={size} />
  }
}
