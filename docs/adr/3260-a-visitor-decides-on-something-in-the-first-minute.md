# 3260. A visitor of a demo decides on something in the first minute

- Status: Accepted
- Date: 2027-01-01

## Context
On a server with trial accounts (ADR 2555) a visitor met a button above a form, then a long practice page. What Inkling is for, an AI suggests or asks and a person decides, stood further down that page, behind a pencil mark. Most visitors do not read that far.

## Decision
- **One button.** While a trial can be had, `/login` shows "Try it now", what pressing it means (the agreement, when the workspace is deleted) and two links, sign in and sign up; the fields come when one of them is pressed. Sign up is not there when sign-up is full or needs a key. That a trial cannot be opened again from another browser is said after entering, in the sidebar's note about the trial account.
- **The fields at once** for whoever has something to do with them (`opensForm`, lib/trial.ts): a place to go on to, an address filled in, a reset, a deletion or an OpenID Connect sign-in that came back, two-step verification, a page that needed a session, and a browser whose last account was not a trial one (kept in `localStorage`). What was pressed is in the router's state, not in the address.
- Which of the two screens it is comes with `/auth/mode`. Until then nothing is drawn, for a second at most; then the fields. Trials off, full, or not possible: the sign-in screen as it was.
- **An example instead of the sample page**, for trial accounts only (`onboarding/trialExample.ts`): a workspace "Hackathon prep" with four short pages at the top, in the language of the visitor. `instantiateTree` makes the pages under a root without the root (`rootless`), in one transaction. The text is turned into blocks once per language and process.
- The button leads to the first screen of the workspace (ADR 3233), where one suggested edit and one question with two answers wait. They are rows like real ones and are decided on by the same routes. Both carry `connection = 'example'` (ADR 2388): nobody is notified, the answer goes to no inbox, and Team agents, the timeline of an agent and the person's own list leave them out. The first screen leaves example suggestions out as well, except in a workspace made this way (`samples[ws].home` of the onboarding state), so the sample page of everybody else does not show up there.
- **Nothing pretends to be at work.** There are no goals, claims, changes by agents or names of people. The suggestion and the question are by "Claude Code example" and "Codex example", wherever the name is shown. The name of the workspace has "Example" beside it while one of these pages is there, a page of it that nobody edited has no editor in the list, and the activity begins empty (`unlogged`).
- **"Connect my AI"** stands at the top right of the first screen of a trial account until an AI of theirs was connected (`HomeDTO.trial`).
- The onboarding state is written with the account (`autoSample: 'none'`). When the example cannot be made, the account stands with an empty workspace and no sample page is made later. When only the suggestion or the question fails, the rest stands.
- The getting started list is not drawn on the first screen of an example. On every other screen it is in the sidebar.

## Consequences
- From the button to an accepted suggestion it is two presses: the suggestion on the first screen, and Accept.
- Accounts that are no trial, and servers without `TRIAL_ACCOUNTS`, get what they got. Their sign-in screen waits for `/auth/mode` before it draws the fields.
- Nobody goes on after the question is answered: there is no AI. The answer stands in the thread.
- An app of 0.48.0 that is still open in a tab lands on the first page of the example: `samplePageId` is still answered.

## References
- apps/server/src/onboarding/trialExample.ts, trialExample.db.test.ts, apps/server/src/account/trial.ts, apps/server/src/home.ts, apps/web/src/components/auth/TrialEnter.tsx, apps/web/src/lib/trial.ts, apps/web/src/pages/Login.tsx, apps/web/src/pages/WorkspaceHome.tsx
