# 2633. A title mention becomes a link in one click

- Status: Accepted
- Date: 2026-12-24

## Context
"Unlinked mentions" in the right panel listed the pages that write this page's title without linking it. To link
one, a person had to open that page, find the words and type the link.

## Decision
Each entry has a **Link** button: `POST /pages/:id/unlinked/:source/link` sets the link mark on the first place where
the source page writes the title or an alias (`md/linkMention.ts`): a whole word if there is one, else any
occurrence, never inside code or an existing link. Only the mark is set (`Y.XmlText.format`): the words, their other
marks and a neighbour's typing stay as they are.

It is an edit of the **source** page. The caller must see both pages in one workspace and may edit the source (lock
and level, checked again under the write gate, ADR 1150). Browser sessions only: an agent's edits go through the
section tools, where its rules and suggestions apply. 409 `MENTION_GONE` when the words are no longer there.

## Alternatives considered
- **Open the page with the words selected**: two pages and three clicks for one link.
- **Link every occurrence**: changes more of someone's page than one click says. The page leaves the list after its
  first link, so further mentions stay plain text.
- **Rewrite the block through Markdown**: loses what Markdown cannot say.

## References
- apps/server/src/md/linkMention.ts, routes/pages.ts, apps/web/src/components/RightPanel.tsx, graphMentions.db.test.ts
