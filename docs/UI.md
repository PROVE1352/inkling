# UI parts

How screens of the web app are built. The parts are in `apps/web/src/components/ui`, their values and classes at the
end of `apps/web/src/index.css` ("Screens"). The measure is the workspace menu (`WorkspaceSwitcher.tsx`).

## Rules

1. **Surfaces, not lines.** A list or a form stands on a surface (`--color-panel`) one step lighter than the ground
   (`--color-ground`). Rows are divided by room. No `border` around or between things.
2. **One row**: an icon, a clear name, at most one grey line under it, one thing at the end. In the list of a screen it
   is 36px with a mouse and 44px under a finger (`--nd-row-h`). In a menu it is 32px with 14px text everywhere, a phone
   included: menus are close on purpose, and their rows meet without a gap, so a press never falls between two.
3. **Two sizes of text**: the name (`--nd-row-text`) and 12px grey for group names, times and the second line.
4. **Chosen = a filled round face.** Never a frame or coloured words.
5. **Colour is rare**: the one primary button, the tile of a person or workspace, red for what is late or destroys.
6. **What people came for is first.** What is used daily is a tile or the first row; what is rare opens from a button.
7. **Explanations go behind "?"** (`help`), except what cannot be undone, who can see it, and what it costs.
8. The same action is not written out in every row: the row itself opens the thing, and further tools appear at its end
   on hover and keyboard focus. Under a finger they must also be reachable in what the row opens.

## Parts

| Part | Use |
|---|---|
| `Screen`, `ScreenHeader`, `ScreenBody` | The frame of a screen: a bar and one column. On a wide window the name stands over the column with the quiet actions at its right end; on a phone both are in the bar (`over`: over the column there too). |
| `Group` | A small grey name (count, quiet action) over a surface. `tone="late"` for overdue; `strong` where a screen is made of different things (the workspace home). |
| `ListRow`, `RowText` | A row that opens something (`to` or `onClick`). With a checkbox or buttons: `<li className="nd-row nd-row-press">`, the control, then `<button className="nd-row-main">` around `RowText`. |
| `Button`, `IconButton`, `buttonClass()` | `primary` (one per screen or dialog), default, `quiet`, `danger` (opens a step that destroys), `dangerFill` (its last press). Sizes `md`, `sm`. `buttonClass()` gives a link the same look. |
| `Field`, `Input`, `SelectInput`, `DateInput` | A label over a control. `DateInput` shows the date in words and opens the platform's picker. |
| `Choice`, `Segmented`, `Switch` | One of a few with an explanation each; two to four short ones side by side; on or off at once. |
| `Slider` | A range, in the look of the switch. |
| `EmptyState` | What would be here and one button for the next step. |
| `Notice` | `info`, `warn`, `danger`. Something that is merely switched off is none of them. |
| `HelpButton` | The "?" that opens an explanation. Settings rows take `help` instead. |
| `DECIDE_BAR`, `DECIDE_BTN` (`ui/decide.ts`) | The buttons that answer an AI (suggested edits, access requests). They stay at the lower edge of a long box; on a phone they are equal and wide. Say who asks, where and for what above them. |
| `SidebarButton`, `WaitingDot` | The first button of every bar. An amber dot on it, and on `⋯` of the page it is about, says that an AI waits for an answer this person can give; blue dots say what is set on the page. |

Settings sections use `Group` and `Row` of `components/SettingsRows.tsx`: rows without a box, the control at the right,
one grey line of explanation, a thin line between groups (`components/settings.css`; do not add margins of your own).
A group with nothing in it takes `empty`. A new row goes into `lib/settingsIndex.ts`, where the search finds it. Dialogs are `Modal`, questions `askConfirm`; both draw the box of a menu.
A dialog with a box of its own takes `useDialogFocus` (`lib/dialogFocus.ts`): the focus goes in, stays in and goes back,
and no key reaches the page under it. Listen for keys on the dialog, not on `window`.
A screen of settings is `SettingsFrame`: a window over the page (ADR 2947); on a phone a list and its parts. What may be
done to one row of a list is `RowMenu`, and screens outside the app (sign in, invitations) are `AuthScreen`.

```tsx
<Screen title={t('later.title')}>
  <Group title={t('later.open')} count={items.length}>
    {items.map((i) => (
      <ListRow key={i.id} to={href(i)} icon={<ClockIcon size={16} />} title={i.pageTitle} end={relativeTime(i.createdAt)} />
    ))}
  </Group>
</Screen>
```

Checks: `components/ui/ui.test.ts` (names, one tab stop, converted screens draw nothing of their own; add a screen to its
list when it is converted) and `lib/contrast.test.ts` (4.5:1 on the ground, on surfaces and on hovered rows).

## Around a page of text

The text is what the page is for: its ground stays `--color-app`, and what stands around it is quiet (`pages/pageView.css`).

- The bar of a phone has the sidebar, `⋯` and the bell. The page's name comes up in it once the title has gone by.
- What only shows under a pointer (`Add cover`, `Add icon`) takes no room where nothing hovers, and has an item in `⋯`.
- The heights over the text are frozen for handwriting: see ADR 2942 before changing one.
- The right panel is surfaces on the ground (`.nd-pane`); its rows are `.nd-pane-row`, 30px and 13px text, 44px under a finger.
- A line over the text with several facts is `NoteParts`: no line of it starts with a dot, and its height is that of the
  plain text.
