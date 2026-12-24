import { createContext, useContext } from 'react'

/**
 * What an empty cell says. Nothing in a grid, where the column heading already names the cell; next to
 * a property's name on a row's page a blank would look like a display error.
 */
export const EmptyLabelContext = createContext<string | null>(null)

export function EmptyMark() {
  const label = useContext(EmptyLabelContext)
  return label ? (
    <span className="truncate text-sm text-sub">{label}</span>
  ) : (
    // keeps the line height of an empty button
    <span className="select-none text-transparent">·</span>
  )
}
