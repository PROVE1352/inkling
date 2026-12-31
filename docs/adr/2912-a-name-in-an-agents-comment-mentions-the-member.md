# 2912. `@Name` in an agent's comment mentions that member

- Status: Accepted
- Date: 2026-12-25

## Context
The web app sends the ids of the people picked from its @ list with a comment. The MCP tools sent text only, so "@Bob, can you
check?" looked like a mention and told nobody.

## Decision
- `add_comment` and `reply_comment` find `@Name` in the text and send the member's id with it. No new argument.
- Names come from the member list the connection's person may read. A guest may not, so for a guest's agent `@Name` is plain text
  and the answer says nothing about members.
- The longest member name that fits counts, in any letter case. After a Korean name only a title or particle may follow
  directly ("@김철님", not "@김철수"). An `@` inside a word (mail addresses), in code or before a path (`@types/node`) is text.
- Two members with one name: nobody is told, and the answer gives the ids. `@[Name](user:<id>)`, the form `read_page` prints,
  names one of them; the comment is stored with `@Name`.
- The answer says who is `mentioned` and who is `notMentioned` with the reason: no such member, several, the person the agent acts for (a
  person gets no notification of their own comments), a private page.
- A suggest-only connection (ADR 2040) mentions nobody: what it read may have told it whom to call. The text is posted as written and
  the answer says so in one line. The comment route drops the ids as well, so sending them past the tools does not help.
- Looking names up costs the same in every workspace: each `@` is compared with the name lengths there are, in a table of names folded
  once, and an `@` past the hundredth is plain text. It counts towards 30 a minute per connection before the member list is read,
  the limit the comment route has. Comparing every `@` with every member held the server for seconds with 1,000 members and a long
  comment; now it takes about a millisecond.
- Who is told is decided as before by the notification engine: members who can see the page, by their own settings, quietly for an
  agent's comment (ADR 1000).

## Alternatives
- A `mention` argument with ids: about 27 tokens on each of two core tools, and a call to list the members before it.
- Refusing a comment whose name is unknown. "@param" and "@media" are ordinary text.

## Consequences
- Text that agents already write now reaches people. The comment limit (30 a minute) and the hourly notification cap bound it.
- An answer lists at most 20 names it did not find, and at most 20 ids for a name several members have.

## Amended in 0.30
- The person the agent acts for can be named: in a new thread that asks them (ADR 3071). A reply still tells them nothing.
