# 2764. Connections may draw, name and move sidebar dividers

- Status: Accepted
- Date: 2026-12-25

## Context
Dividers (2598) were for browser sessions only, so an agent asked to tidy the sidebar could move pages but not mark the
groups.

## Decision
- `PUT /pages/:id/divider` takes bearer requests, with the rights of an edit on the page. `from` moves a line from another
  page of the same list in one step, with its name and its level.
- In a list where a divider sets a level, only a person changes where dividers stand: `from`, order, pins, the name of a divider's page in
  a list by title, the sort order itself, moving, restoring. The pages there now would keep their limits, but the next page someone
  makes would land in another section (2768). `set_page` (2911) follows this for pins and the title order. A divider that sets a level is also removed by a person only.
- A page a person opened further than its place (2768) stays open until a person changes it: a connection does not move it to another
  parent, and draws, removes or re-sorts no divider that would put it into another section.
- What needs a sentence is said in the answer, not in the tool list that every session pays for: the marks of `list_pages`
  under a tree that has any, that more access waits for a person, how many pages a change reached.

## Alternatives
- **A tool for dividers.** The tool list has a token budget; arguments on existing tools do.

## Consequences
- API tokens that got 403 on this route now write.

## References
- apps/server/src/routes/sidebarOrder.ts
- 2598, 2762
