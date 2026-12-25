# 2791. A chart leaves the public page together with its database

- Status: Accepted (amends [2443](2443-public-render-cache-keyed-by-whose-charts.md))
- Date: 2026-12-25

## Context
A public page is rendered at most once in ten minutes per revision. ADR 2443 accepted two things as one: numbers that are
some minutes old, and a database that was made private or trashed and stays on the page as long. The second is about
access, not freshness.

## Decision
- A render keeps the ids of the pages its charts took data from: the collection, every collection it links to (their values
  arrive through rollups, formulas over them and view filters), the linked pages that name a group, and for a query its rows
  and the pages its groups name. Linked collections count whether the chart uses them or not: a wrong guess would show hidden
  values, a spare one costs one more render.
- Before a kept render is served, one read checks that all of them are still live and visible to the person whose access
  the charts use. If not, the page is rendered again.
- Only pages with charts of approved sources pay for it. Charts of collections inside a folder link are covered by the
  link's membership, which is in the cache key.

## Alternatives
- **The workspace's access version in the key**: it does not move when a page is made private or trashed.
- **Drop the renders when a page changes**: the change would have to find every public page that shows it.

## Consequences
- Numbers can still be ten minutes old, and a row trashed on its own still counts until then in a chart of its collection.

## References
- apps/server/src/charts/publicCharts.ts (`stillVisible`), routes/public.ts (`cachedRender`)
