# 2902. Hidden names never leave the server, and hiding is for good

- Status: Accepted
- Date: 2026-12-25

## Decision
- With **Hide names** on (`votes.anonymous`), answers hold the count and whether *I* voted. That goes for everyone: the organizer, owners,
  admins, tokens, exports, charts. The number of votes each person used is left out too, since it says who took part.
- **It cannot be turned off once there are votes** (`409 VOTES_HIDDEN`). Turning it on marks the votes there are as hidden, each new vote
  is stored as hidden, and the setting is checked against the stored votes, not against the setting before. So neither
  another type and back, nor deleting the property and adding one with its id, brings names out.
- A connection never turns names on for a property that is there, votes or not: a refusal that depends on the votes would tell of
  those on rows hidden from it (2761).
- `voters:<id>` leaves hidden votes out by their own mark as well.
- **Whether I voted is told to me only.** A chart or file is often made as one member and read by others: a public link's charts use the
  rights of the manager who turned them on, an export or a page sent to Notion those of whoever made it. A view filtered by "I voted"
  would show the readers that person's votes. So the reader's own vote is off unless the answer goes to that person's screen
  (`VotesFor.viewer`, `ChartViewer.ownVotes`), and elsewhere the filter finds nothing.
- **The request says what the person saw** (`anonymous`). Until somebody votes the setting can still be turned off; a press on a screen
  that hid the names is then refused (`409 VOTES_SHOWN`) and the screen reads the database again, instead of casting it with a name.
- The setting says so before it is saved.

## Consequences
- The server keeps who voted: without it nobody could take a vote back or be held to a limit. Whoever runs the server can read it in the
  database and in backups. The guide says so.
- In a small group a count that changes while one person is on the page can be guessed. A count alone cannot prevent that.
- Names seen before they were hidden were seen.
