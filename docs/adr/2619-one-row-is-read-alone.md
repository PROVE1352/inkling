# 2619. A row's page reads its row, not the whole database

- Status: Accepted
- Date: 2026-12-24

## Context
The side panel of a row, and since 0.28.1 the properties under its title, need one row's values. The web app read
`GET /pages/:id/collection` for that: every row of the database, again on each poll that found a change.

## Decision
`GET /pages/:id/row?raw=1` answers one row with raw property values, the property list, link titles and the property order
of the first view with columns. The values come from the same function as the full read (`rowsForViewer`), so rollups,
automatic values and what a guest may see cannot differ. Without `raw=1` the answer is unchanged. The page and the side
panel share one cache entry under the collection's key; a collection already loaded gives the first picture.

Measured on Node 22 and Postgres 16 containers on a shared 4-core server with other work running: one client, both routes
and all sizes interleaved, median of 20, five simple properties.

| Rows | Whole database | One row |
|---|---|---|
| 100 | 45.8 KB (4.0 KB gzip), 20 ms | 0.66 KB (0.39 KB gzip), 18 ms |
| 1,000 | 456 KB (33.7 KB gzip), 39 ms | 0.67 KB (0.40 KB gzip), 16 ms |
| 2,000 | 914 KB (66.7 KB gzip), 77 ms | 0.67 KB (0.40 KB gzip), 23 ms |

## Consequences
- A row opened by its address gets its properties after the page itself, so the text moves down once.

## References
- apps/server/src/routes/collections.ts, apps/web/src/lib/rowDetail.ts, apps/web/src/api.ts (`useRowDetail`)
