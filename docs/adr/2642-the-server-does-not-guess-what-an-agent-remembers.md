# 2642. The server does not guess what an agent remembers

- Status: Accepted
- Date: 2026-12-24
- Amends: 1540 (known versions)

## Context
In the counted sessions (ADR 2640) 35 whole reads repeated a page the same session had already read, 8% of all characters.
`known` and `knownSections` answer such a read in one line, and agents used them once. The server could remember what it
sent to a connection and answer "unchanged" by itself.

## Decision
- **No automatic hiding.** The server sees a connection, not a conversation. One Claude Code sign-in is shared by every
  session on the machine, MCP over HTTP is stateless here (ADR 2000), and a compacted conversation has lost text the
  server did send. Nothing in the request tells these cases apart, so "you already have this" can be false, and an agent
  that believes it edits from memory. A wrong guess costs a wrong edit; a second copy costs tokens.
- **The caller says what it has**, and the answers now say how:
  - a whole body of 1,500 tokens or more prints `- version: … (reading again: pass it as known, unchanged = one line)`;
    shorter bodies do not, since the line would cost more than it saves;
  - an unasked outline prints `outline v=…`, and `known` takes it without `outline=true`;
  - the tool description asks the question the agent can answer: "Reading again what is still in your context?".
- Outlines first already removes most of the cost of a repeat: a second read of a 27.6k-token page is 805 tokens instead of
  28,284, and 18 with `known`. A second read of a short page stays as it was (320 tokens, 16 with `known`).

## Consequences
- Agents that ignore the hint pay for a second copy, as before. Whether they follow it more often has to be counted in
  real sessions after the release.

## Alternatives considered
- **Hide within a short window (minutes) and send the text when asked again**: a compaction or a second session within the
  window is exactly when it is wrong, and the agent spends a call to find out.
- **A conversation id argument**: models do not keep one reliably, and it costs tokens on every call.
- **`Mcp-Session-Id`**: names a transport session, which clients keep across compaction and may share between
  conversations.
