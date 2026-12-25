# 2740. "Today" is the server's day unless the caller says otherwise

- Status: Accepted
- Date: 2026-12-25
- Amends: 0934, 1602, 2140

## Context
`TZ` already decides "today" for due lists, reminders, daily notes, the digests and automations. Collection filters
(`Due < today`), values agents write, queries without a `today`, public pages and file downloads used the UTC day instead, so a server
in Seoul answered with yesterday every morning until nine (KNOWN-ISSUES B-L6, AGENT-E4). Created / edited time filters compared by the
UTC day as well (COLL17-4), next to cells that show the viewer's own day.

## Decision
- **Order**: the day and offset in the request, then the server's zone (`TZ`, UTC when unset). `serverDay.ts` is the one place; an
  offset without a day decides the day. The web's query and chart blocks keep sending the viewer's day.
- **No zone per person or connection.** Nothing stores one today, it would need a migration and a setting, and an agent whose
  `today` differs from the due list of the same server would be a new disagreement. Agents elsewhere pass explicit dates.
- **Created / edited time**: a day is the time from its start to the next day's start in the zone, so a daylight-saving day has 23 or 25
  hours and an old date uses its own offset. Whose zone: the viewer's in table views (what the cells show), the server's in
  `query_rows`, automations, public pages and downloads. A chart of a collection takes the viewer's zone (`tz` in
  `POST /charts/aggregate`, IANA name, optional) for its view's filter and its groups, so it counts the rows the table shows.
- The bounds are computed in Node and compared as text with the ISO value, so Postgres needs no zone name.
- Cells keep printing the timestamp in UTC with its `Z`; the tool description says that the day is the server's.
- Formula dates stay UTC (1825): they must give the same result on every machine.

## Consequences
- A server without `TZ` answers as before. With `TZ`, `today` and created / edited time move to the local day; scripts that passed a
  date or an offset are not affected.
- `file.ctime` / `file.mtime` in queries still use one offset for all dates (the one of now), as the web block does: a page made within
  an hour of midnight in the other half of a daylight-saving year can fall on the day next to its own.

## Alternatives considered
- **`AT TIME ZONE` in SQL.** Depends on Postgres knowing the same zone names as Node, and on `TZ` being an IANA name.
- **The viewer's zone as a header on every request.** Only browsers would send it, and responses cached by ETag would need it in the key.
