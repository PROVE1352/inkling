# 3165. Another site sends rows through a public form

- Status: Accepted
- Date: 2026-12-30

## Context
People review something on a site of their own (frames of a video, drafts, a shop) and want what they write there to be a card on
a board here, with a link back to the very place. An incoming webhook would be a second way to write without an account, with its
own secret, limits and closed states, and a bot has to be set up first. A form's public link (ADR 1821) already takes one row from
anybody and shows nothing, but a program had to know property ids, and a page of another site could not call it.

## Decision
- No new route that writes and no new table. A connection is a form view with a public link. `ViewConfig.form.forSite` marks the
  ones made in "Connect another site", so that the window can list them and take the view away with the link. It changes nothing else.
- `POST /api/public/forms/:token` also takes `byName: { [property name]: value }`, in place of `values`. The title is `title`.
  - A key of its own, not names among the ids in `values`: an id could be another property's name, and `values` passes over ids the form
    does not ask for (a tab opened before a question was taken out), while an unknown name has to be refused.
  - Names are looked for among the questions of the public form only. An unknown name and a property that is not asked for get the same
    400 (`fields: { name: "unknown" }`); a name two questions share is `"ambiguous"`. Problems with values are told by the name that was used.
- This one route, and its `OPTIONS`, allow every origin (`Access-Control-Allow-Origin: *`, no `Allow-Credentials`), and `csrf.ts` lets it pass
  by method and route pattern. The route drops the cookie and `Authorization` header before anything reads them, so a person signed in to Inkling
  in the same browser is a visitor there. That covers sites next door (same-site for cookies) too. The questions (`GET`) and the rest of `/api` stay closed.
- Everything that guards a public form counts as before: 10 answers a minute from an address, 300 an hour for a form, 32 KiB, the closing date,
  the honeypot, the rights of the member who turned the link on, and the same 404 for every closed state.
- The window makes the view and the link in one press (owners and admins, ADR 1821), adds a link property when there is none, and gives two texts:
  one for the AI that works on the site (address, names, choices, an example, limits, what each answer means), one with the code alone. "Send a test row"
  goes through the same address as the site.
- On a task board, decisions and evidence cannot be picked: agents go by them (ADR 3132), and what comes in may be from anybody.
- The view and its link are made one right after the other, and the list is read again only then. A status of the link that was asked for before and
  answers late is thrown away. If the link is refused, the view is taken back and the reason stands over what was typed. What is being made belongs to
  the database's screen, not to the window: closing the window does not lose it, and opening it again does not start a second one.
- Agents can tell the rows of strangers: `query_rows` ends with one line that names the rows of this answer that came through a public form (no such row, no
  line; it never says that there are others), and `catch_up` lists them under changes by others, as `someone via public form`, also for the person who turned
  the form on. Until now it called them that person's own changes.
- A token that is wrong counts once a window for an IP, however often it is sent; different ones count each (`recordFailure`, `guess`). Otherwise a site that
  still had an address that was turned off would have kept its visitors, and its owner, from signing in to Inkling after ten answers. Only a hash is kept, with the failure
  itself, so no more than there are failures that count.
- The link of a database only some roles see cannot be turned on any more: it answered "on" and let nobody in. (Putting such a limit on already turned the links off.)
- Text the database cannot keep (NUL, half a surrogate pair) is an answer that is not valid, by id and by name.

## Alternatives
- A list of allowed origins per connection: a site is no identity, since any program can send any `Origin`; it would look like protection and make the
  set-up longer.
- Matching by name inside `values`: see above.
- Sending the state of a card back to the site: a webhook does that (docs/WEBHOOKS.md).

## Consequences
- The address is in the site's code, so whoever can open the site can add rows, up to the hourly limit. Disconnecting makes the address worthless; a new
  connection has a new one.
- A form can be filled up to its hourly limit from the browsers of other sites' visitors, not only by a program. The limits per form are what bounds it.
- After a connection was taken away the site gets 404 as for any unknown token. The text for the AI says to stop then.
- A page can read every answer of this route, the ban of its IP included. Not the 404 of a server that has turned public forms off (`DISABLED_FEATURES`),
  which comes before the route.
- A renamed property makes the site's requests a 400. The window's texts always have the current names.
- Tests: `forms.db.test.ts` ("from another site"), `lib/connect.test.ts` (web).
- A row somebody of the workspace changed later is still named by `query_rows`: it says who put the row in, not who wrote each value.
