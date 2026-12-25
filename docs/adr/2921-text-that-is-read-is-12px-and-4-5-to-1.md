# 2921. Text that is read is at least 12 px and 4.5:1

- Status: Accepted
- Date: 2026-12-25
- Relates to: 1280 (sizes and corners), `lib/contrast.test.ts` (palette)

## Context
260 places used 9–11 px text, set in pixels, so the zoom setting did not enlarge them. A script that reads every text of 239
screen states (both themes, 1440 and 390 px) also found text under 4.5:1, down to 2.03: placeholders (2.8), untitled rows (2.1), days outside the month
(2.5), finished items in the calendar (2.0), overdue labels (3.1) and the amber and green of states (2.9–3.3).

## Decision
- Nothing under `text-xs` (0.75rem): it is 12 px at 100 % and follows the zoom setting.
- `text-sub` is not made paler for text (`/50`–`/80`). Placeholders have the full secondary colour, set once in `index.css`.
  The page title's hint stays paler: at its size 3:1 is enough.
- `amber-600` and `emerald-600` are darker in the light theme and read as the 400 shades in the dark one, the way `red-600`
  already works, so the classes in the components stay.
- A finished item in the calendar is struck through on a grey ground instead of drawn at half strength.
- Exempt: signs that carry nothing (`›` between the parts of a path, `·` between two facts). They are `aria-hidden`, and the
  order and the spacing say the same. Also disabled controls. The token colours of code are
  the theme's, 12 % darker in the light theme, where its red and blue were 4.3:1.

## Alternatives
- *11 px for badges*: they hold the numbers people look for.
- *Darken `--color-sub`*: it already passes on every ground; the paleness came from the opacity on top.

## Consequences
- The same script finds nothing under 12 px and nothing under 4.5:1 on those 239 states now.
- `lib/uiText.test.ts` refuses pixel sizes under 12.
- Korean labels and sentences of the app no longer break inside a word (`word-break: keep-all`, as the text of pages already
  did), so a row that is too tight shows up as a row that is too tight.
- Notes that float over a page have a solid ground instead of a blurred one: what is behind them cannot lower their contrast.
