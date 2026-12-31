# 3141. Public links without an end come first, and an end is one press away

- Status: Accepted (changes the look of [1170](1170-public-link-expiry.md), not its rules)
- Date: 2026-12-27

## Context
Every public link in use had no end date. The dialog had the choice in a closed list, under the start time, with "Never" chosen; the list of shared pages said
"No end date" in grey and could only stop a link.

## Decision
- The choices for the end stand side by side at the top of the options of a new link. The first choice is what it was: the default of the workspace, else none.
- The list of shared pages starts with the links that are open without an end. Owners and admins give a link an end, or another one, right there; it goes
  through the same route as in the dialog.

## Alternatives considered
- **An end date by default**: links people have handed out would stop working for a reason nobody told them. A workspace that wants it has the setting (ADR 1172).
- **When a link was last opened**: visits are not recorded, and a record of who reads a public page is not made for this.

## Consequences
- Links that exist are not changed.
