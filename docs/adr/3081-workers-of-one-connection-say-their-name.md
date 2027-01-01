# 3081. Workers of one connection say their name

- Status: Accepted
- Date: 2026-12-25

## Context
Subagents use the connection of the agent that started them. What Claude Code sends with a tool call has nothing that tells one subagent
from another, Codex subagents cannot have a connection of their own, and MCP says that state between calls travels in ordinary arguments. So two
workers could both claim one section and both got it, and the history knew the app but not which of ten workers.

## Decision
- The writing tools take `as`, at most 40 characters: `as="TASK-12/2"`, a task and a worker. It is kept with changes of pages and rows, claims
  and suggestions.
- Two workers of one connection **with different names** are two holders: claims, and suggestions for the same section, are told apart. Without a name
  on either side the connection is one, as before.
- The part before the slash counts as the run when it is the ID of a task that **this connection made** (a row without a parent item, in a database
  with an ID property), and only on what is written in the workspace of that task. The server looks it up; `run_id` keeps the row. Two such tasks with the same ID in different databases
  name neither; the first 8 characters of the row's id (`as="1a2b3c4d/2"`) name one of them. A rule proposed on a page of instructions takes only that id (docs/adr/3225-*).
- Shown as `Ann via Claude Code · TASK-12 · "2"`: person and app come from the server and stand first; what the caller says about
  itself is in quotation marks. A task that is not this connection's stays inside them.
- **No right hangs on a name.** Access, call limits, suggest-only after flagged content, claim limits and who may undo look at the connection. A name
  only narrows: `restore_version("last", as=…)` undoes that worker's last call. One connection has at most 20 open suggestions for one section, under
  however many names.
- Reverting page changes can be narrowed with `agent` and `run`.

## Alternatives considered
- **A token for each worker**: not possible in Codex, 20 tokens an account, and somebody has to hand them out.
- **Hooks that fill the name in**: Claude Code only. They can come on top of the argument.
- **A run as an object of its own**: a task with sub-tasks is one already, and people see it in their database.

## Consequences
- A worker can give a wrong name, or none. Then it is the connection's work, and the person still stands in front.
- The parent task is known a moment after it was made, when its history line is stored; until then the ID is only a name. Lines are kept for the time
  the row history is kept.
- The argument stands on twelve tools and is explained on one. Wording said twice elsewhere went out for it: the tool list went from 13,443 to 13,427
  estimated tokens.
- Comments do not carry the name yet.
