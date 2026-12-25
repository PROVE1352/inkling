# 2803. Query blocks find names in any case, and people by e-mail address

- Status: Accepted
- Date: 2026-12-25
- Amends: 1352 (exact, case-sensitive matching of names and titles)

## Context
`Owner = "priya nair"` matched nothing in a query block, while the table view's filter and `query_rows` match names without case
and accept e-mail addresses. ADR 1352 left this open.

## Decision
- With a text in quotes, `=`, `!=` and `contains()` on a person field, a relation field and `file.name` / `file.link` ignore
  case. A person also matches by e-mail address, whole addresses only.
- The comparison key of ADR 1352 gains a lower-case list: a member's name and address, or the titles of the linked rows the
  viewer may see. It is built where the key was, so someone who is not a member and a row the viewer cannot see match nothing,
  in any spelling. The address is never part of an answer; members see it in the member list.
- Select labels, other texts, `<`/`>` and SORT stay as they were.

## Alternatives considered
- Every text without case: queries on labels and texts would start to match more, without anyone having asked.
- A `lower()` function in the language: correct, and nobody would find it.

## Consequences
- `!=` leaves out more rows than before when a name differs only in case.
