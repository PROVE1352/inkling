# 3018. A kept message is for whoever it was written for

- Status: Accepted
- Date: 2026-12-25

## Context
An automation runs with the rights of its author. A refused action answered `"<title>" is locked for editing`, the run kept those words, and everybody
who opens the database read them in the list of runs, with the name of a database only the author sees. The same words were in the last error of a sheet
sync and in the reason why a suggestion was not applied by itself. Every statement used the condition of 3010; the name was inside a text.

## Decision
- A refusal is written for the one who asked. Where it is kept and others read it, what is kept for them is its code and a sentence of ours, without a name.
- A run keeps both, and whose rights it ran with. The full text is told to that person in the app; not to owners or admins, who may be told of a page's
  name elsewhere but not through somebody else's rule, not to the next author of the rule, and not to connections, whose range may be smaller.
- Notifications about a rule that fails carry the short text.
- A row deleted for good takes its runs along, whatever its scope was at the end: it may have been limited when they were written. When the database
  a rule writes to is deleted for good, its runs keep only the text for everyone.

Looked at and left: a webhook's last error and delivery log (status and network errors only), scheduled reports (made for each reader when they are sent), the outbox's
own last error (shown to nobody), imports (answered to the person importing, not kept).

## Consequences
- Runs from before this say only that the action was refused.
