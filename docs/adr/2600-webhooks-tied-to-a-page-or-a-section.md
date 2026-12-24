# 2600. A webhook can be tied to a page, its subpages or one section, and never widens

- Status: Accepted
- Date: 2026-12-24

## Context
Workspace webhooks (docs/adr/0504-*, 1190-*) send the ticked events of every shared page. People want a channel or an
endpoint for one document ("tell this channel when the runbook changes"), or for one part of it. Filtering at the
receiver means sending it everything else first.

## Decision
- A hook has an optional target: a page, a page with everything below it (`subtree`), or one section of a page
  (`blockId`). No target means the workspace, as before. `workspace_webhooks.target_page_id`, `target_subtree`,
  `target_block_id`, `target_heading` (migration 0067).
- The target narrows **every** subscribed event. It is one more condition of the single gate that already decides at
  delivery what may be sent (`resolveEvent`): the event's page must be inside the target by the page tree of that
  moment, so a page moved in or out counts by where it is now. Daily digests keep the pages inside the target and are
  dropped when none is left. The producers skip hooks an event is clearly outside of, only to keep the queue short.
- Automations and buttons name a hook themselves (docs/adr/2243-*). That is not a subscription, so a target does not
  narrow it.
- **A target never widens.** Page in the trash, in a private section or in another workspace, or heading deleted: nothing is sent.
  The hook stays, the settings say why (`target.missing`), and it works again when the page is restored. Purging the
  page deletes the hook (`ON DELETE CASCADE`): with `SET NULL` it would have become a workspace hook.
- A section is stored as the id of its **heading block**. Anchors and heading paths change when a heading, or one
  above it, is renamed. The heading's text is stored beside it for display after the heading is gone.
- A section hook takes `page_updated` only (docs/adr/2601-*), and `page_updated` needs a target. Comments, mentions and
  dates belong to a page; "comments in this section" would need its own rules for moved blocks. A feed of all changes
  of a workspace is the change feed's job (`changes_since`).
- The owner who sets a target must be able to see the page, and it must be in the shared section. When a target page
  later becomes someone's private page, other owners see that it is missing, not its title.

## Alternatives
- **Filter when the event is queued.** A page moved out during the 20 s delay of `page_created`, or during a
  five-minute batch, would still be reported, and page_created is queued before anything else knows the page.
- **Store the anchor of the section.** One rename and the hook goes silent, or follows another section that takes the
  anchor over.
- **Several targets per hook.** One hook per target is simpler to read in the settings and in the delivery list. It
  does count toward the ten hooks a workspace may have.

## Consequences
- A hook for a single page without subpages never gets `page_created`: a page is created before it can be chosen.
- The digests are cut to 50 pages for the workspace before the target is applied, so in a very busy workspace a page
  of the target can be missing from one.
- Workspaces without targets run the same queries as before; hooks with `subtree` cost one ancestor walk per event.
