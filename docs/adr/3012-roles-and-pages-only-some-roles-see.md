# 3012. Roles, and pages only some roles see

- Status: Accepted
- Date: 2026-12-25

## Context
A page was private (its author) or shared (the whole workspace). A company that keeps its board minutes, pay table and
handbook in one workspace had to choose between a second workspace and telling everyone.

## Decision
Five rules, and nothing besides them:

1. A role is a named group of members. A person can have several. It gives no rights by itself.
2. A page is seen by everyone in the workspace until roles are chosen for it. Then the people who have one of them see it and
   what is under it, and so do people invited to that very page (1250).
3. When roles are chosen again further down, both choices have to fit. Nothing further down opens more.
4. Who may edit is still the edit lock's to say (0970).
5. Owners and admins see all shared pages. A page one may not see is answered exactly like a page that does not exist.

- **Who sets it.** Roles are made and given by owners and admins. The limit of a page is set by them and by people with full
  access to it. Browser sessions only: an AI connection or a token neither sets nor removes one (403).
- **Nobody locks themselves out** by hand: a change after which the person would not see the page is refused (`WOULD_HIDE`).
- **Said before it is done.** The dialog names how many people no longer see the page and how many public links go off. That mail
  and webhooks cannot be taken back is said once, at the first limit of the workspace.
- **Invitations** that are not taken yet let their person through the limit, so only those stay that were sent by an owner, an admin or
  someone with full access to the page. The others are withdrawn, counted inside the lock with the rights of that moment. The dialog names both.
- **Not public.** A limited page has no public link and is left out of a published folder. Links that go off do not come back.
- **Instructions for agents** cannot be limited: every connection follows them, so everyone has to be able to read them.
- **Channels** (webhooks, Slack) hear nothing of limited pages: who reads a channel is not known here.
- **A role that is deleted opens nothing.** The page stays limited, without that role.
- **A limited page's author** who has none of its roles does not see it. The rule has no exception to explain.

## Alternatives
- *Deny rules, or a page further down that opens more.* Then one has to know the whole tree to say who sees a page.
- *Showing "you may not see this".* It tells that the page exists, and its title in a link would tell more.
- *Roles that also set who may edit.* A later step, in the edit lock.

## Consequences
- The word "role" means this. Owner, admin and member are called "permission" (권한) in the Korean screens.
- Two answers say that something is hidden, without a number or a name, because silence would do harm: moving or deleting a page as a whole
  (3014), and the vault sync, whose client would otherwise take the pages for deleted, or upload an edited file as a new page for everybody (2761).
- Files that were downloaded, synced or exported before a limit stay where they are.
- Whoever runs the server can read the database. A limit is between members, not against the operator.
