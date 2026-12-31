# 2940. Lists and forms stand on surfaces, built from one set of parts

- Status: Accepted
- Date: 2026-12-25

## Context
Every screen drew its own buttons, inputs and boxes: 110 hand-made accent buttons, 1,359 uses of `border`, small grey text
in more places than body text. The workspace menu looked right because it does the opposite: one surface a step lighter than
what is under it, rows with room, no explanations, the chosen row filled.

## Decision
- Two colours carry the layout: `--color-ground` under a list or form screen, `--color-panel` for the surfaces on it
  (1.12:1 apart on light, 1.16:1 on dark, about the menu over the sidebar). Rows are divided by room, not by lines.
- A small set of parts in `components/ui` ([docs/UI.md](../UI.md)). The settings rows (`SettingsRows.tsx`), `Modal` and
  `ConfirmDialog` keep their interface and take the same look, so screens that use them change with them.
- Explanations go behind a "?" beside the name. What cannot be undone, who can see it and what it costs stays in sight.
- An action that every row has is the row itself. Further tools appear at its end on hover and focus; on touch they are in
  what the row opens.
- Pages of text keep the white (or dark) page: only screens around them have the ground.

## Alternatives
- *Grey surfaces on a white ground in the light theme*: keeps one ground everywhere, but the surface is then darker than what
  is under it, the reverse of the menu and of the dark theme, and filled inputs on it have no step left.
- *A component library*: a dependency and its look for ten small parts ([ADR 0882](0882-dependency-policy.md)).

## Consequences
- Screens not converted yet stand on the page colour with their own borders until they are; nothing depends on the order.
- A test keeps converted screens from drawing their own (`components/ui/ui.test.ts`), another the contrast on both colours.
