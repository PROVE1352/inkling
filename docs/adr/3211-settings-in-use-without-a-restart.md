# 3211. Settings in use without a restart

- Status: Accepted
- Date: 2026-12-31

## Context
`limits`, `env`, `agentUploadEnv` and `updateEnv` were read once at import. Most code read them at each use already, some copied them into constants or into a route.

## Decision
- The stored values are read **once at boot**, after the migrations and before the server is made, and kept in memory. Reading a setting costs what it did: a field of an object, no query.
- A save commits and then changes those four objects **in place, in one step without an await**. A request sees all of a save or nothing of it. Saves wait for each other in the process and under a lock in the database.
- What had been copied is read where it is used now: the times of `guard.ts`, the sizes of uploads by AI (`uploadCheck.ts`, `agentImport.ts`, the tools), `ONBOARDING`. The body limit of `/mcp` is fixed when a route is made, so the route has the highest there can be and
  each request is held to the present one: by its declared length before it is read, or while it arrives.
- Code that asks about a setting more than once in a request, with an await between, reads it once. Sign-up does so for the signup key: a key is checked, spent and given back by the same rule.
- Two limits leave marks: a server or a workspace that is full has live connections that only read. After a change of `LIMIT_INSTANCE_STORAGE_MB` the storage is measured at once, after one of `LIMIT_WORKSPACE_STORAGE_MB` every workspace is counted again,
  in the background. Without a limit nothing used to measure, so nobody would have told the full ones. Until a workspace is counted (seconds, on a large server minutes) its last known size
  holds, as after a start with a new limit.
- One process owns a database (1925), so nothing has to be told to others.

## Alternatives
- **Reading the database on each request**, or every few seconds: a cost on every request for something that changes a few times a year.
- **Restarting the server from the screen**: cuts off everybody who is writing, for a new name.

## Consequences
- A new setting must be read where it is used. The test of the store saves each one and looks at what the server then does; a setting without such a check fails it.
- Sockets that were open when the first storage limit was set have no limit on their speed until they connect again; what they write is still counted.
- Tabs that are open learn a changed name, notice or feature when they load again. The server refuses what is turned off at once.
