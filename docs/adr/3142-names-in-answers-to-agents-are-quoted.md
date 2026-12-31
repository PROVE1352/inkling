# 3142. Names in the lines agents read are quoted

- Status: Accepted (extends [3133](3133-the-board-gives-the-text-for-the-coordinator.md))
- Date: 2026-12-27

## Context
"claimed by X until …" is a sentence of the server with a name in it that a person or an app chose. A name can hold a sentence of its own.

## Decision
- Names of people and apps in the lines about claims stand in quotation marks, on one line, at most 40 characters (`quoted`, trust.ts). `this connection` and
  `another connection` are words of the server and are not quoted.
- The same for the author and the decider of a suggestion, the head line of a comment thread, and who saved something for later.

## Consequences
- Names inside `<untrusted_content>` are data already and stay as they are. The lines of `inbox`, `catch_up` and "edited by" are not changed yet.
