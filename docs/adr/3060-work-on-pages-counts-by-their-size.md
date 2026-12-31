# 3060. Work on pages counts by their size, not by the route it goes through

- Status: Accepted (extends ADR 2660)
- Date: 2026-12-25

## Context
All subagents of a session share the connection of the agent that started them, and with it every limit of a connection. Two of them
were far below what a few workers need:
- **a whole page read: 20 a minute.** `read_page` goes through `GET /pages/:id/export`, whose 20 were meant for zip downloads of a
  subtree (hardening H5). Three workers that read ten short reports ran into it 23 times in three runs, waited, and took 63 s for what
  workers with a connection each did in 44 s.
- **section writes: 30 a minute** for `patch_section` and 30 for `patch_sections`: six workers have five each.

Raising the numbers alone would open a way to more load, because the cost of these calls is that of the page. CPU time of the server
for one call (0.29.1, average of 6, Node 22, a Linux container on a busy Mac, so rather too high):

| Stored state | whole read | `patch_section` | `patch_sections` | one section read |
|---|---|---|---|---|
| 16 KB (2,000 characters) | 0.19 s | 0.22 s | 0.24 s | 0.23 s |
| 111 KB | 0.40 s | 0.33 s | 0.24 s | 0.12 s |
| 1.0 MB (250,000 characters) | 1.1–1.9 s | 0.74 s | 1.4 s | 0.28 s |
| 4.2 MB | 4.7–5.9 s | 3.1 s | 4.4 s | 0.94 s |

The other extreme, very many very short lines: 113 KB of state 0.12 s, 0.14 s and 0.26 s; 1.7 MB 4.1 s, 1.9 s and 4.8 s.

## Decision
- **Reading a document whole and writing its sections count by the size of the stored state**: one for every 64 KB, 16 at most. A
  person or connection has 320 a minute for whole reads and 480 for each of the two section routes; all tokens and connections of an account
  together four times that, as with requests. Checked in the handler once access to the page is, so it says nothing about pages the caller
  cannot see. The size comes from the TOAST header.
- **For a page of 1 MB and more these are the old numbers** (20, 30, 30). Small pages have only the limit of requests, and section writes
  120 a minute for both routes together.
- **The 20 a minute stay for every other export**: a zip, plain and file notation (a chart becomes a table, each a query) and a
  database (its rows, however many). Their cost does not follow from the page's own size. They now share one counter.
- `GET /pages/read` converts whole pages too and had no limit of its own. Its pages of 64 KB and more count as whole reads. (The tool
  `read_pages` gets the outline of a page that is too long, which is not a conversion.)

## Does anyone get more out of the server?
No. For each of the three kinds the worst minute of one connection is the one it was, 4 MB pages again and again: 20 whole reads (94–119 s of
CPU), 30 `patch_section` (92 s) and 30 `patch_sections` (132–143 s). With small pages the same kinds now reach at most 58 s (300 reads) and 29 s
(120 writes). Two ways are narrower than before: `/pages/read` with large pages (it was 300 calls of 20 pages) and many connections of one
account (large whole reads: 20 for each connection without an end, now 80). The limits of requests, 300 and 1,200, are unchanged.
Memory: the peak stayed below 700 MB at every size.

One connection that wants to can still keep the one thread of the server busy, as before: 300 section reads of a 4 MB page are 280 s
of CPU. That is a matter of what such a read costs, not of these limits.

## Alternatives considered
- **A higher number for the export route**: 300 whole reads of a 4 MB page are 25 minutes of CPU, and the same number would hold for a zip.
- **A route of its own for `read_page`**: the same work under another name, still in need of a limit by size.
- **A limit per subagent**: nothing in a request says which subagent sent it, and a name it gives itself must not open a limit.
- **Count CPU time**: cannot be known before the work is done, and the same call would count differently on a busy machine.

## Consequences
- The answer when a limit is reached is the same 429 with `Retry-After`; one log line a minute names the counter (`grant:<id> pages read`).
- Tests: `pageWork.db.test.ts`.
