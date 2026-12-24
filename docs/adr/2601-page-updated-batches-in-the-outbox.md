# 2601. `page_updated`: body changes collected into one open outbox row per hook and page

- Status: Accepted
- Date: 2026-12-24

## Context
A hook tied to a page or a section (docs/adr/2600-*) should say that the text changed. Saves come every few seconds
while someone types, so one delivery per save is noise. The batch has to survive a restart, go out once, and
not slow down saving.

Two things make it awkward. `page_changes` names sections by anchor and heading path, not by heading block. And outbox
rows keep their dedupe key after they are finished (7 days, 30 when they failed, docs/adr/1081-*), so a fixed key per
hook and page would swallow every later batch.

## Decision
- **Source.** The consumer of the change log hands each logged body change to a hook that `webhookUpdates.ts`
  registers, the way database automations get page events (docs/adr/2240-*): `changeLog.ts` does not import webhook
  code, and saving waits for nothing. The batch is written in the transaction that writes `page_changes`, in a savepoint, so a failure
  there never holds up the log. A workspace without such a hook pays one lookup in the cached hook list.
- **Which section.** An index pass knows the heading blocks of all sections before and after. It stores, with each
  change in the log's outbox row, the section's heading block, the blocks of the headings above it, and a digest of
  heading and body before and after (`context/sectionLineage.ts`). A section hook takes changes whose own block or
  one above is its block: subsections count, by heading level. `page_changes` itself is unchanged.
- **The batch is a pending outbox row** with the key `whu:<hook>:<page>`. A later change is merged into its payload
  and moves it: `available_at = least(now + 60 s, created_at + 5 min)`. Merging happens under the change log's
  advisory lock, so there is one writer.
- **A batch closes when it is leased.** The statement that takes the row for delivery sets its key to NULL. A change
  logged after that finds no open row and starts a new one; finished rows never hold the key. The two sides meet on
  the row lock: either the change is merged first and the row is not due any more, or the row was taken and the change goes to
  the next batch. After that the row is an ordinary delivery: lease, retries, same delivery id, resend.
- **Net change.** The payload has one entry per section with the digest before the batch and the one now. Added,
  modified and removed follow from the two; equal digests mean the text was changed back, and a batch without
  entries is not sent. No text is stored.
- **What counts.** Section bodies and heading texts. Not titles, properties or page moves (v1), and not the order of
  sections: a renamed or moved heading does not report the sections under it, though their anchors change.
- **A new page's first body is no update**, because `page_created` announces the page. It is one when the page
  itself is the target (the hook is then younger than the page and never announced it), or when the page is older than a batch could wait,
  that is, an empty page filled later.
- **Who.** The change log's author. When several people typed in one index window the log names nobody (docs/adr/1625-*);
  the delivery lists all who were typing, and `actor` stays the last known single author.
- **Payload and message.** Page, at most 20 sections with their count, editors, and a link: to the heading when one
  section changed, else to the target. Names only, no text, as for every other event. The gate of
  docs/adr/2600-* runs again at delivery; a batch started for another section of a hook that was changed since is dropped.
- **Limit.** At most 100 open batches per workspace, half of the workspace's queue (docs/adr/1081-*), so a bulk edit under a
  subtree hook cannot push out mentions and comments.

## Alternatives
- **Compute the batch from `page_changes` at delivery.** Rows there merge within ten minutes, move to a new `seq`, and are deleted
  when an edit is undone, so a batch would depend on when it is read, a retry could differ from the first attempt, and
  heading blocks are missing.
- **A key with a time bucket.** Batches would be cut at fixed times, not after a pause.
- **Delete or rename the key when the delivery finishes.** Changes made during the HTTP call and its retries would
  join a payload that has already been sent.
- **Timers in memory.** Lost on restart, and doubled with two processes.
- **A table of open batches.** The outbox already has the lease, the retries, the takeover after a crash and the wake-up.

## Consequences
- Live typing reaches the index within about 30 s, so a message comes one to two minutes after the last keystroke.
- `occurredAt` of a batch is the time of its first change.
- The change log's outbox rows (deleted once applied) carry block ids, a heading and two short digests more per changed
  section, in every workspace.
- Delivery stays at least once: a crash after the receiver answered sends the same batch again, with the same id.
