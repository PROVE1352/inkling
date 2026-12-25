# 2811. A public form closes on its date

- Status: Accepted
- Date: 2026-12-25

## Context
A sign-up form that should close at midnight had to be turned off by somebody at midnight. ADR 1821 left
expiry out of the first version.

## Decision
- `ViewConfig.form.closesAt`, an ISO moment with an offset, next to the other form settings: no migration,
  and a copied database keeps it. The editor picks a date and a time in their own time zone (23:59 when only a
  date is picked, and the minute picked is still open). Visitors read it in theirs, with the zone named.
- After it `GET` and `POST /api/public/forms/:token` answer 410 `FORM_CLOSED` with `closedAt`. The check comes
  after every other one, so a link that is closed for another reason, or belongs to a deleted workspace, stays
  the 404 of an unknown token. The visitor who had the form open is told that the answer was not saved, and
  what they typed stays in the form. The server's clock decides.
- It is the date of the public link. Members add rows in the app as they always can.
- While the link is on, a later date or none is publishing for that time, so it takes what publishing takes
  (ADR 1821, 2614): an owner or admin, in the browser. Any editor may set a first date or an earlier one,
  as any editor may turn the link off. Checked in the transaction of `PATCH /collection-views/:id` with the
  view row locked, so a stale tab that saves the settings without the date is refused as well.

## Alternatives
- A column on `collection_form_links`: the date would be gone when the link is turned off and on again, and it
  needs a migration.
- 404 after the date as for the other closed states: the visitor cannot tell a late link from a wrong one.

## Consequences
- An editor's tab from before 0.29 keeps the date as long as it loaded the view after it was set.
- Tests: `forms.db.test.ts`, `lib/forms.test.ts` (web).
