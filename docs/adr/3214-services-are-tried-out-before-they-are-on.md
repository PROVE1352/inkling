# 3214. Mail, company sign-in, semantic search and Notion: tried out, then on

- Status: Accepted
- Date: 2026-12-31

## Context
Four things the server reaches out with were left to the file in 3210. Each needs a secret, and each can be wrong in a way nobody sees until a reset mail does not come or nobody can sign in.

## Decision
- **Only what was tried out can be turned on.** The test takes what stands in the fields, with a stored secret where none was typed, and saves nothing. The server remembers a hash of the values of each test that worked, and a save that would put other values into use is
  refused (409 `SETTING_NOT_TESTED`). Values can be saved at any time while the service is off. What is in use may be saved again without a test, also after a restart; the hashes are in memory only.
  - Mail: one mail **to the address of the administrator who asks**, nobody else's. It counts once the button in it was pressed: that a mail server took a mail does not say that it arrived. The link works once, for an hour, on any device, and confirms nothing but this.
  - Company sign-in: a real sign-in in a second tab, with the domains and the second step as they stand on the screen. It ends in the browser and the account that started it, makes no account and connects none.
  - Semantic search: one short sentence. Notion: whose token it is.
- Mail, sign-in and search have a **switch** (`mail.on`, `oidc.on`, `search.on` in `server_settings`, no variable). Notion is on while it has a token.
- **The file has all of a service or nothing of it.** A name, an address or a secret of a service in the file, and the screen shows all of its values with a lock: otherwise a password typed here could go to a server the file names. A switch or a number alone decides
  nothing, since the example file of before has `SMTP_SECURE=0`. Who may come in with a company account (`OIDC_ALLOWED_DOMAINS`, `OIDC_AUTO_CREATE`, `OIDC_LINK_EXISTING`, `OIDC_REQUIRE_MFA`) and the name on the button are settings of their own.
- **Secrets go in and never come out.** They are sealed with `APP_SECRET_KEY` (1061), bound to their name. Answers say whether there is one; the record of changes says that it changed, and cannot take it back. Errors of the other server are cut to a code: some repeat
  what they were sent. Keys and tokens are printable ASCII, because `fetch` repeats a header it cannot send. An address is shown, so it takes no password and no key; one from the file is shown without them. `OIDC_ISSUER` takes `https` only, `http` on this machine, as in the file: who listens on the way could sign in as anybody. `discover()` asks nobody else, whatever the address came from.
- **A stored secret does not follow to another place.** With another server, port or encryption (mail), or another address (search, sign-in), it has to be typed again, in a test and in a save, and in taking a change back. Otherwise somebody at an open session reads it by
  pointing the server at their own. One that cannot be opened at the moment counts as stored: with the first `APP_SECRET_KEY` back it would open, and go to the new place. It can be taken away without a key.
- **Without `APP_SECRET_KEY`** no secret can be saved or tried out; a mail relay or a model without one works. **With another key** the stored secrets count as absent and the status names them. Company sign-in, a search with a key and Notion then do not work. Mail stays on
  and fails: if it went off, `REQUIRE_EMAIL_VERIFICATION` would stop to count and let in everybody who never confirmed an address. For the same reason mail cannot be turned off while that is on, and an unreadable server name stands for one that does not exist.
- **Own addresses are allowed**, unlike in `safeFetch.ts` (0500): a mail relay, a model or a sign-in server on the same machine or network is what many people have, and only an administrator of the server sets these. Link-local addresses and the metadata services of cloud
  providers are not: they hand out credentials to whoever asks from the machine, and nobody runs mail there. An IPv6 address that stands for an IPv4 one (mapped, compatible, NAT64, 6to4) is judged by that one. That leaves an administrator a way to learn whether a port of the network answers. The answers are a handful of codes, and there are ten tests in ten
  minutes, five of them mail. The name is looked up once for this check and again for the connection.
- Everything here asks for the password again when it is saved. An administrator who signs in **with** the company account cannot turn it off, change it or narrow it; one with a password can.
- In use at once: the mail transport and the sign-in are read at each use, and the indexer is stopped and started when the address, the model or the key changes.

## Alternatives
- **Saving first and testing after**: a wrong mail server is in use for as long as it takes to notice.
- **Counting a mail as arrived when the server took it**: most trouble with mail comes after that.
- **Keeping the test across restarts**: a table row with a hash of a password in it, for a test that takes a minute.

## Consequences
- `APP_URL`, the scopes and algorithms of company sign-in, and the tuning and prefixes of the embedding requests stay in the file.
- A restored backup has the sealed secrets of that day. On another server they open only with the same `APP_SECRET_KEY`.
- An `.env` made from the example file of before has `OIDC_AUTO_CREATE=0`, `OIDC_LINK_EXISTING=0` and `OIDC_REQUIRE_MFA=0`, so these three are locked until the lines are emptied.
