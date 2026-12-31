# 2951. A month on a phone shows how much a day has, and lists the day below

- Status: Accepted
- Date: 2026-12-25

## Context
A day of the month is about 50px wide on a phone: titles were cut after two or three letters, five filters pushed the calendar
down, and the list under it began with the first day of the month whatever one was looking for.

## Decision
- On a phone a day has its number and a dot for each of its first three items, in the colour of the kind, grey when done.
- A press on a day chooses it. The list below begins with that day, empty or not, and goes on with the days after it.
  Adding to a day is the + beside its name (before: a press on the day).
- An item is moved by a long press on its row in the list, dropped on a day of the grid. The day under the finger takes it,
  not the one the row covers most (`pointerWithin`).
- The filters are one button in the bar, on every screen size, with a mark while something is hidden.
- With a mouse the days are faces with room between them, without lines; everything else works as before.

## Alternatives
- *One title and a count in the cell*: still cut, and the day would need a press anyway.
- *Week view as the default on phones*: a choice the person already has.
