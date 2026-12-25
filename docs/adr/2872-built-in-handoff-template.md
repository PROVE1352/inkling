# 2872. A built-in handoff template

- Status: Accepted
- Date: 2026-12-25
- Amends: 0921 (built-in templates)

## Context
Work passes from one agent session to the next, and to people. What gets lost is not the result but what was tried without
success, what was never checked and how to go back. The next session tries it again.

## Decision
- **Built-in template `handoff`** ("Handoff" / "넘겨주기", documents), one page with seven short parts: what changed; checked, and the
  result; tried, but did not work, and why; not checked; next step; how to undo; sources.
- "Not checked" is its own heading, so that "done" is not read as "verified". Sources are links, not copies: a copied log
  is stale and costs the next reader tokens.
- One sentence in the server instructions and one line in the `inklingctl` guide name it. The instructions name the
  template and not the tool, which the core profile does not list. No new tool: `create_from_template(template="handoff")`
  works in both profiles (through `more_tools` in core).

## Consequences
- The parts can be filled in without saying anything. The template asks for one line each and does not check.
- Server instructions: 515 → 553 tokens, with the sentence of ADR 2871.

## Alternatives considered
- **A `handoff` tool**: tokens in every session for what a template does.
- **Handoff fields on the task board**: a row's cell is too small for what did not work.
