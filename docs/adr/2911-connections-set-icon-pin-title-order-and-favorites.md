# 2911. A connection sets a page's icon, pin, title order and its person's favorites

- Status: Accepted. Changes the "browser only" part of ADR 2590 and ADR 2591 for one page's pin and title order.
- Date: 2026-12-25

## Context
ADR 2590 and 2591 kept pins and title order for people: arranging the tree was theirs alone. In use, people ask their agent
for exactly this ("pin the summary", "sort the lecture notes by title"), and an agent may already rename, move and
trash the same pages. The icon had a route open to tokens and no tool. The favorites route only switched, so a request sent
twice undid itself.

## Decision
- One tool, `set_page(pageId, icon, pinned, sortByTitle, favorite)`. Only what is passed changes, and the same call again
  changes nothing. It is not in the core profile (hidden group `structure`).
- `PUT /api/pages/:id/pin` and `/child-sort` accept tokens. Edit rights on the page decide, as for people: locks, page
  levels, the connection's range, blocked agents, read-only and suggest-only connections. Guests stay refused. Where agent edits
  wait for a person, both are refused, because an arrangement cannot be left as a suggestion. An icon is not held: it changes nothing the page says or where it stands.
- The place of a page belongs to the pages around it. A connection limited to one subtree may not pin that subtree's own page
  or give it another `sortOrder` (403 `OUT_OF_RANGE`; the second had been open since ADR 1202), because the pages next to it
  are outside its range. The order below that page is its own to change.
- `POST /api/pages/:id/bookmark` takes `{ bookmarked }`; without a body it switches, as the web app's star does. The list is
  the person's own, so the edit rights on the page do not matter.
- The icon is one emoji, what the web app's picker gives.
- Still a person's: the order of the workspace's top level, the agents' default place, cover and width, and everything that decides
  who sees a page (sharing, access, locks).

## Alternatives
- Arguments on `rename_page`. It is a core tool, and core's cost is paid by every small connection.
- One tool per setting: about 75 tokens each, 300 for the four, instead of 160 together.
- A favorites toggle in the tool: an agent that sends a lost request again would take the star away.

## Consequences
- Pins and title order are shared: an agent changes what every member sees. They need the rights a rename needs and are undone the
  same way.
- The settings are separate writes. If a later one is refused, the error names those that stand.
