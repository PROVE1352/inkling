# 2641. One read_page call reads several sections

- Status: Accepted
- Date: 2026-12-24
- Amends: 0928 (section reads), 1041 (section source)

## Context
A section runs from its heading to the next heading of any level, so a chapter with ten subsections took ten calls.
With outlines first (ADR 2640) that is the common next step.

## Decision
- `section` takes a list: `§a §b` (each name starts with `§`, as outlines print them; a comma may separate them) and `§a/*`,
  the section and everything under its heading. The answer has one header, then `§anchor v=…` and the text of each
  section in page order inside one data block. Each `v=` works as `baseVersion`.
- Names that match nothing are listed (`no such section: §x`); when none matches, the whole text is tried as one name, so
  a heading that reads "§12 §13" still works, and the error is the usual one. A renamed heading is followed (ADR 1501).
- `§_intro/*` is the text before the first heading only, not the whole page.
- REST: `GET /api/pages/:id/section?ref=…` with a list answers `{ page, sections: […], missing, moved? }`. One decode serves
  all sections; one request counts against the rate limit instead of one per section.
- Writes do not take lists: `patch_section` names one section, `patch_sections` lists its edits.

## Alternatives considered
- **An array argument**: a string or a list in the schema is longer in every session's tool list, and `§a/*` would need a
  second argument.
- **A parent section that includes its subsections**: changes what every stored section version means.
