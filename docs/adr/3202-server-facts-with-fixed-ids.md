# 3202. What the server's state is made of: facts with fixed ids

- Status: Accepted
- Date: 2026-12-31

## Context
`inkling status` and `inkling doctor` say in words what is wrong and how to fix it. Monitoring wants the same without reading words, and an admin screen may later show it. Two lists of checks that drift apart would be worse than one.

## Decision
- With `--json` both print one line: `{"schema":1,"command":"doctor","ok":true,"items":[…]}`. An item is `{"id","state","message","fix","command"}`.
- `id` is fixed and never given another meaning: `docker`, `settings`, `version`, `update`, `app`, `account`, `address`, `ports`, `domain`, `certificate`, `tunnel`, `backup`, `backup_passphrase`, `disk`, `memory`. New ones may come; one that does not apply is left out
  (`domain` on a home computer, everything after `docker` when Docker is off).
- `state` is `ok`, `warn` (works, look at it some time) or `fail`. `ok` at the top is false when any item fails, and the exit code is then 1.
- `message` and `fix` are for people, in the language of the terminal. `command` is what to run, or null when the fix is not a command. Only `id`, `state` and `command` are for programs.
- `status` has the quick ones; `doctor` has all. The same functions make the text and the JSON. Neither changes anything.
- `account` holds the one-time setup link while there is no account: the output belongs to whoever may run Docker on the machine, who can read the link in the log as well.

## Alternatives
- **Codes for each message**: nothing reads them yet, and `id` with `state` is enough to translate on a screen.
- **Making the app answer this**: most of it (Docker, ports, disk, a server that does not start) cannot be seen from inside the container.

## Consequences
- An admin screen can use the ids, but needs a way to get the output out of the machine into the app; that is not decided here.
- `inkling.ps1` gives the same ids. A test compares both with the list.
