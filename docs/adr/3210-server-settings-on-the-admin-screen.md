# 3210. Server settings on the admin screen

- Status: Accepted
- Date: 2026-12-31

## Context
Every setting of a server is a variable in `.env`: changing the name of the server, a limit or who can sign up means a terminal, the right line, and a restart that cuts everybody off.
Whoever runs a server for a small company can use a browser and often not a terminal.

## Decision
- **One list**, `apps/server/src/settings/registry.ts`: each setting with its name, kind, range, default, whether it asks for the password, and what stands in for a value that cannot be read (3212). It also names the settings
  that stay in the file. A test holds `.env.example`, `compose.yaml` and the tables in `docs/OPERATIONS*.md` against it.
- A setting is named by its **environment variable** everywhere, and its value is the text the variable would have. The parsers that read `.env` read a stored value as well, so the two cannot come to mean different things.
- **The file wins.** A variable with a value in the environment decides, and the screen shows the value with a lock and the variable's name. An empty one is the same as none, as compose passes it. A server whose `.env` stays as it is behaves as before:
  the table starts empty, and nothing is copied from the file into the database.
- The screen has the settings that can change **while the server runs**: names and notices, sign-up, blocking after failed sign-ins, limits, features, uploads by AI, updates. What is read before there is a database, belongs to another container or
  decides how accounts work (`LOGIN_ID_MODE`, `LEGAL_DIR`, delegated sign-in, trial accounts) stays in the file. Mail, company sign-in, semantic search and Notion are tried out before they can be turned on (3214).
- **Who**: administrators of the server with a browser session. `requireAdmin` refuses every token, the routes are in `SESSION_ONLY` as well, and there is no MCP tool: text in a note must not be able to talk an agent into opening a server.
- Settings of sign-up and sign-in ask for the password, and the two-step code, again (`account/reauth.ts`), as connecting a sign-in service does (2845). A session that somebody else got hold of is not enough to open the server.
- **Nobody shuts themselves out**: requiring a confirmed email is refused to an administrator who would then not get in, the screen does not go below three failures before a block, and a server whose storage limit was set too low still takes changes of settings (2532).
- Changes wait for one **Save**. They are saved together or not at all. Switches too: a switch that acts at once beside a number that waits for a button is a trap when it opens sign-up.

## Alternatives
- **Writing `.env` from the app**: the container does not see the file, and giving it write access to the folder with the passwords is worse than what it solves.
- **The screen wins over the file**: a server set up by a script would stop following it after one click, and nobody would see why.
- **A table with a column for each setting**: a migration for every new one, and a second place that says what there is.

## Consequences
- An `.env` made from the `.env.example` of before has six of these filled in with their defaults (`REQUIRE_EMAIL_VERIFICATION`, `AUTH_GUARD_*`), so they are locked on such a server until the lines are emptied. The file in this release leaves them empty.
- Moving a setting from the file to the screen takes a restart, and between the two the default counts. The documentation says so.
- The migration notes on servers that have an account already that they are set up (`setup.done`), so that a guide for new servers does not open on them.
