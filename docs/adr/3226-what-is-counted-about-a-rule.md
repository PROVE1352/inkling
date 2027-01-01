# 3226. What is counted about a rule

- Status: Accepted
- Date: 2027-01-01

## Context
People want to know whether a rule helps. The server sees that a rule was given to an agent. It does not see whether the agent followed it, nor whether a later correction is about the same thing.

## Decision
- **Given**: on how many days to how many connections (`agent_rule_loads`: rule, day in UTC, connection). An agent that asks ten times a day counts once. Days older than a month are folded into a number (`loads_before`), so the table stays small and the count what it was. The server does not know where a run begins, so it does not say "runs".
- **The same correction again**: how many later candidates a person marked as the same as this rule, of those the reader may see: a number over all would tell of a goal they cannot open. It is a person's word. The server does not compare sentences: it would have to guess what they mean.
- With fewer than 5 loads and no such mark the screen says that it is too early to tell. There is no percentage, no score, no verdict, and no estimate from a small number.
- Under the list stands that it is not known whether the rule was followed.

## Consequences
- A correction nobody marks is not counted. The number is a lower bound, and it is not called anything else.
- The numbers of a rule are seen by who sees the rule.

## References
- apps/server/src/agentRules.ts (`noteRulesGiven`), apps/web/src/pages/AgentRulesView.tsx
