# 2810. A shared workspace is not deleted for good in its first week

- Status: Accepted
- Date: 2026-12-25

## Context
A deleted workspace can be restored by an owner for `WORKSPACE_RESTORE_DAYS` (ADR 0910). Since ADR 2513
any owner may also press **Delete now**, and the workspace, its pages and files are gone at once. Alone
that is what the button is for. With other members, one owner can take everything from the others in two
clicks, before they have read the notice that the workspace was deleted.

## Decision
- With other members, `DELETE /workspaces/:id/permanent` answers 409 `WORKSPACE_GRACE` (with
  `permanentFrom`) until seven days after `workspaces.deleted_at`. Members are counted under the member
  lock of the same transaction. Alone, nothing changes. No new column: the time is derived.
- The seven days are never longer than the restore window: an operator who set a shorter
  `WORKSPACE_RESTORE_DAYS` keeps it. The hourly purge at the end of the window is unchanged, so nothing is
  deleted earlier than before.
- Deleting one's account was a way around it: a deleted workspace whose only owner leaves was purged with the
  account. In the grace it now passes to the next owner as a live one does (ADR 2517), still deleted, and the
  notice "you are now the owner" is shown although the workspace is deleted. An admin's forced deletion of an
  account purges it as before.
- What is seen of the workspace while it is deleted, in the grace and after it:

| Who or what | Sees | A restore |
|---|---|---|
| Owners | the name in "Deleted workspaces", with Restore, the days left and the date Delete now opens | brings it back as it was |
| Members | one notice: who deleted it, and that an owner can restore it (also on the start screen, when it was their last workspace) | the notice is removed |
| Guests | nothing, no notice (they are not members) | their pages are back |
| AI connections and API tokens | nothing: not listed, not found by search or find_context, reads and writes answer "not found" | works again, no new sign-in |
| Search, changes, calendar feed, notifications of its pages | nothing | back |
| Public links and forms | 404, and a form takes no answer | the same links open again |
| Webhooks, Slack, sheet sync | nothing is queued; a delivery queued before the deletion is dropped and is not a failure | sent for new events |
| Automations | no date runs; a run queued before does nothing and is not a failure | rules are on as they were; dates that passed meanwhile are not made up for |

The automation row was wrong until now: date rules kept running in a deleted workspace, every action failed
with "not found", and after enough failures the rule was turned off, so a restored workspace came back with
its rules off.

## Alternatives
- Purge by itself after seven days: shortens the 30 days members have today.
- A second owner's consent: a workspace often has one owner, and the others could still not stop it.
- Counting guests as members: a guest keeps nothing of a workspace when its owner closes it, today as well.

## Consequences
- Under `LIMIT_WORKSPACES_PER_USER` a deleted shared workspace keeps its place for the seven days.
- An owner who first removes every other member is alone and can delete at once. Those people are told
  nothing by this rule; removing members was already the owner's right.
- Tests: `workspaceGrace.db.test.ts` (both owners, the race with a restore, the table above),
  `accountDeletion.db.test.ts`, `automations.db.test.ts`.
