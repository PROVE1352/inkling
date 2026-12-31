// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/sidebarMenu.test.ts
// Sidebar menu customization: stored { order, hidden } + this build's menus → what the sidebar shows (docs/adr/1020-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SIDEBAR_MENU_DEFAULT_HIDDEN, SIDEBAR_MENU_IDS } from '@inkling/shared'
import {
  compactSidebarFooter,
  expandedMenusLayout,
  expandedTreeMinHeight,
  menusThatFit,
  moveEntry,
  resolveSidebarMenu,
  rowsOutOfView,
  setEntryHidden,
  sidebarLayout,
  sidebarTreeMinHeight,
  splitFixed,
  toSidebarPrefs,
  visibleSidebarMenu,
} from './sidebarMenu'

const KNOWN = ['search', 'graph', 'tags', 'shared', 'due', 'calendar', 'activity', 'today']
// 0.11 adds Later and Threads right after search (docs/adr/1410-*, 1412-*).
const CURRENT = ['search', 'later', 'threads', 'graph', 'tags', 'shared', 'due', 'calendar', 'templates', 'activity', 'team-agents', 'today']

describe('splitFixed: search has its own place (docs/adr/2950-*)', () => {
  const store = (prefs, top) => {
    const { fixed, rest } = splitFixed(resolveSidebarMenu(prefs, CURRENT, SIDEBAR_MENU_DEFAULT_HIDDEN), 'search')
    return toSidebarPrefs([top ?? fixed, ...rest], CURRENT, prefs, SIDEBAR_MENU_DEFAULT_HIDDEN)
  }
  it('an order saved earlier that moved search is read without it, and the next save puts it first', () => {
    const prefs = { order: ['today', 'due', 'search', 'later', 'threads', 'graph', 'tags', 'shared', 'calendar', 'activity'], hidden: ['tags'] }
    const { fixed, rest } = splitFixed(resolveSidebarMenu(prefs, CURRENT), 'search')
    assert.deepEqual(fixed, { id: 'search', hidden: false })
    assert.deepEqual(rest.map((e) => e.id), ['today', 'due', 'later', 'threads', 'graph', 'tags', 'shared', 'calendar', 'templates', 'activity', 'team-agents'])
    assert.equal(store(prefs).order[0], 'search')
  })
  it('only search was moved: nothing differs from the default, so there is nothing to reset', () => {
    const order = [...CURRENT.slice(1), 'search']
    assert.deepEqual(store({ order, hidden: [...SIDEBAR_MENU_DEFAULT_HIDDEN] }), { order: [], hidden: [] })
  })
  it('search can still be hidden and shown', () => {
    const hidden = store({ order: [], hidden: [] }, { id: 'search', hidden: true })
    assert.ok(hidden.hidden.includes('search'))
    assert.ok(!visibleSidebarMenu(hidden, CURRENT, SIDEBAR_MENU_DEFAULT_HIDDEN).includes('search'))
    assert.deepEqual(store(hidden, { id: 'search', hidden: false }), { order: [], hidden: [] })
  })
  it('a list without it is left alone', () => {
    assert.deepEqual(splitFixed([{ id: 'due', hidden: false }], 'search'), { fixed: null, rest: [{ id: 'due', hidden: false }] })
  })
})

describe('visibleSidebarMenu', () => {
  it('the shared default list is the current sidebar order', () => {
    assert.deepEqual([...SIDEBAR_MENU_IDS], CURRENT)
  })

  it('a hidden menu that something waits in shows at its place, and only while it does', () => {
    const hidden = ['threads', 'graph']
    assert.ok(!visibleSidebarMenu(null, CURRENT, hidden).includes('threads'))
    assert.deepEqual(visibleSidebarMenu(null, CURRENT, hidden, ['threads']).slice(0, 4), ['search', 'later', 'threads', 'tags'])
    // hidden by hand as well; one that shows anyway shows once
    assert.deepEqual(visibleSidebarMenu({ order: [], hidden: ['threads'] }, ['search', 'threads'], [], ['threads']), ['search', 'threads'])
    assert.deepEqual(visibleSidebarMenu(null, ['search', 'threads'], [], ['threads']), ['search', 'threads'])
  })

  it('a list saved before 0.11 shows Later and Threads after search, wherever search is', () => {
    const prefs = { order: ['today', 'graph', 'search', 'tags', 'shared', 'due', 'calendar', 'activity'], hidden: ['tags'] }
    assert.deepEqual(visibleSidebarMenu(prefs, CURRENT), ['today', 'graph', 'search', 'later', 'threads', 'shared', 'due', 'calendar', 'templates', 'activity', 'team-agents'])
  })

  it('nothing stored, or empty lists → every menu in the default order', () => {
    assert.deepEqual(visibleSidebarMenu(null, KNOWN), KNOWN)
    assert.deepEqual(visibleSidebarMenu(undefined, KNOWN), KNOWN)
    assert.deepEqual(visibleSidebarMenu({ order: [], hidden: [] }, KNOWN), KNOWN)
  })

  it('applies the saved order and removes hidden menus', () => {
    const prefs = { order: ['today', 'calendar', 'search', 'graph', 'tags', 'shared', 'due', 'activity'], hidden: ['tags', 'due'] }
    assert.deepEqual(visibleSidebarMenu(prefs, KNOWN), ['today', 'calendar', 'search', 'graph', 'shared', 'activity'])
  })

  it('ignores ids this build does not know, in both lists', () => {
    const prefs = { order: ['inbox', 'graph', 'search', 'old-thing'], hidden: ['inbox', 'nope'] }
    const out = visibleSidebarMenu(prefs, KNOWN)
    assert.ok(!out.includes('inbox') && !out.includes('old-thing') && !out.includes('nope'))
    assert.ok(out.indexOf('graph') < out.indexOf('search'))
    assert.equal(out.length, KNOWN.length)
  })

  it('a menu added later shows at its default slot: after its default predecessor', () => {
    // Saved before "activity" existed: the person moved today to the top.
    const prefs = { order: ['today', 'search', 'graph', 'tags', 'shared', 'due', 'calendar'], hidden: [] }
    assert.deepEqual(visibleSidebarMenu(prefs, KNOWN), ['today', 'search', 'graph', 'tags', 'shared', 'due', 'calendar', 'activity'])
    // Predecessor moved: the new menu follows it wherever it is now.
    const moved = { order: ['calendar', 'today', 'search', 'graph', 'tags', 'shared', 'due'], hidden: [] }
    assert.deepEqual(visibleSidebarMenu(moved, KNOWN), ['calendar', 'activity', 'today', 'search', 'graph', 'tags', 'shared', 'due'])
    // A new first menu (no predecessor) goes to the front.
    const first = { order: ['graph', 'tags', 'shared', 'due', 'calendar', 'activity', 'today'], hidden: [] }
    assert.deepEqual(visibleSidebarMenu(first, KNOWN)[0], 'search')
  })

  it('a new menu is visible even when its default predecessor is hidden', () => {
    const prefs = { order: ['search', 'graph', 'tags', 'shared', 'due', 'calendar', 'today'], hidden: ['calendar'] }
    assert.deepEqual(visibleSidebarMenu(prefs, KNOWN), ['search', 'graph', 'tags', 'shared', 'due', 'activity', 'today'])
  })

  it('duplicates in a stored order count once', () => {
    const prefs = { order: ['graph', 'graph', 'search'], hidden: [] }
    const out = visibleSidebarMenu(prefs, KNOWN)
    assert.equal(out.filter((id) => id === 'graph').length, 1)
    assert.equal(out.length, KNOWN.length)
  })

  it('everything hidden → an empty list (the settings link lives outside this block)', () => {
    assert.deepEqual(visibleSidebarMenu({ order: [], hidden: [...KNOWN] }, KNOWN), [])
  })
})

describe('resolveSidebarMenu / toSidebarPrefs', () => {
  it('round-trips an edit', () => {
    let list = resolveSidebarMenu(null, KNOWN)
    list = moveEntry(list, 7, 0) // today to the top
    list = setEntryHidden(list, 'tags', true)
    const prefs = toSidebarPrefs(list, KNOWN, null)
    assert.deepEqual(prefs, { order: ['today', 'search', 'graph', 'tags', 'shared', 'due', 'calendar', 'activity'], hidden: ['tags'] })
    assert.deepEqual(resolveSidebarMenu(prefs, KNOWN), list)
  })

  it('collapses back to the default value when the edit undoes itself', () => {
    let list = moveEntry(resolveSidebarMenu(null, KNOWN), 0, 3)
    list = moveEntry(list, 3, 0)
    assert.deepEqual(toSidebarPrefs(list, KNOWN, null), { order: [], hidden: [] })
  })

  it('keeps ids from a newer device in place when an older build saves', () => {
    const prev = { order: ['inbox', 'today', 'search', 'graph', 'tags', 'shared', 'due', 'calendar', 'activity'], hidden: ['inbox', 'graph'] }
    const list = setEntryHidden(resolveSidebarMenu(prev, KNOWN), 'graph', false)
    const saved = toSidebarPrefs(list, KNOWN, prev)
    assert.deepEqual(saved.order, prev.order)
    assert.deepEqual(saved.hidden, ['inbox'])
  })

  it('moveEntry ignores out-of-range moves', () => {
    const list = resolveSidebarMenu(null, KNOWN)
    assert.deepEqual(moveEntry(list, 0, -1), list)
    assert.deepEqual(moveEntry(list, 7, 8), list)
  })
})

// 0.13 (docs/adr/1641-*): a person who never arranged the sidebar starts with four menus; whatever
// someone saved keeps meaning what it meant (every menu not in `hidden` shows).
describe('default-hidden menus (0.13)', () => {
  const DH = SIDEBAR_MENU_DEFAULT_HIDDEN

  it('new default: search, later, due, calendar, templates', () => {
    assert.deepEqual(visibleSidebarMenu(null, CURRENT, DH), ['search', 'later', 'due', 'calendar', 'templates'])
    assert.deepEqual(visibleSidebarMenu({ order: [], hidden: [] }, CURRENT, DH), ['search', 'later', 'due', 'calendar', 'templates'])
  })

  it('a saved value is read as before: only its own hidden ids are hidden', () => {
    assert.deepEqual(visibleSidebarMenu({ order: [], hidden: ['graph'] }, CURRENT, DH), CURRENT.filter((id) => id !== 'graph'))
    const order = ['today', 'search', 'later', 'threads', 'graph', 'tags', 'shared', 'due', 'calendar', 'templates', 'activity', 'team-agents']
    assert.deepEqual(visibleSidebarMenu({ order, hidden: [] }, CURRENT, DH), order)
  })

  it('the new default saves as the empty value', () => {
    assert.deepEqual(toSidebarPrefs(resolveSidebarMenu(null, CURRENT, DH), CURRENT, null, DH), { order: [], hidden: [] })
  })

  it('showing every menu in the default order is stored explicitly, so it does not read back as the new default', () => {
    let list = resolveSidebarMenu(null, CURRENT, DH)
    for (const id of DH) list = setEntryHidden(list, id, false)
    const saved = toSidebarPrefs(list, CURRENT, null, DH)
    assert.deepEqual(saved, { order: CURRENT, hidden: [] })
    assert.deepEqual(visibleSidebarMenu(saved, CURRENT, DH), CURRENT)
  })

  it('hiding one more menu from the new default keeps the others hidden', () => {
    const list = setEntryHidden(resolveSidebarMenu(null, CURRENT, DH), 'later', true)
    const saved = toSidebarPrefs(list, CURRENT, null, DH)
    assert.deepEqual(visibleSidebarMenu(saved, CURRENT, DH), ['search', 'due', 'calendar', 'templates'])
  })
})

describe('fitting the menus above the page tree (docs/adr/1640-*)', () => {
  it('tree minimum: 40 % of the sidebar height, between 200 and 280 px', () => {
    assert.equal(sidebarTreeMinHeight(480), 200)
    assert.equal(sidebarTreeMinHeight(600), 240)
    assert.equal(sidebarTreeMinHeight(900), 280)
    assert.equal(sidebarTreeMinHeight(1280), 280)
  })

  it('every menu when they fit', () => {
    assert.equal(menusThatFit({ count: 4, available: 200, rowHeight: 32 }), 4)
    assert.equal(menusThatFit({ count: 10, available: 320, rowHeight: 32 }), 10)
  })

  it('otherwise as many as fit with one row left for "more"', () => {
    assert.equal(menusThatFit({ count: 10, available: 319, rowHeight: 32 }), 8)
    assert.equal(menusThatFit({ count: 10, available: 152, rowHeight: 32 }), 3)
  })

  it('never negative; no room → only the "more" row', () => {
    assert.equal(menusThatFit({ count: 10, available: 20, rowHeight: 32 }), 0)
    assert.equal(menusThatFit({ count: 10, available: -50, rowHeight: 32 }), 0)
  })

  it('a bad row height shows everything (measurement not ready)', () => {
    assert.equal(menusThatFit({ count: 10, available: 100, rowHeight: 0 }), 10)
  })

  it('the footer turns into one row of icons below 720 px', () => {
    assert.equal(compactSidebarFooter(480), true)
    assert.equal(compactSidebarFooter(719), true)
    assert.equal(compactSidebarFooter(720), false)
    assert.equal(compactSidebarFooter(0), false) // not measured yet
  })
})

describe('"More" opened: every folded menu shows (docs/adr/1643-*)', () => {
  it('the tree gives way down to 120 px, never more than its folded minimum', () => {
    assert.equal(expandedTreeMinHeight(280), 120)
    assert.equal(expandedTreeMinHeight(200), 120)
    assert.equal(expandedTreeMinHeight(90), 90)
  })

  it('1280×620, ten menus: "More (4)" folded, all ten when opened, no scroll', () => {
    // sidebar 620, other rows 129 → tree minimum 248, available 243
    const available = 243
    const treeMin = 248
    const shown = menusThatFit({ count: 10, available, rowHeight: 32 })
    assert.equal(shown, 6)
    assert.deepEqual(expandedMenusLayout({ count: 10, available, treeMin, rowHeight: 32 }), { treeMin: 120, maxHeight: null })
  })

  it('opened rows + "Show less" + the smaller tree never exceed the folded budget', () => {
    for (const asideH of [420, 480, 560, 620, 700, 800, 900]) {
      const treeMin = sidebarTreeMinHeight(asideH)
      const available = asideH - 129 - treeMin
      for (let count = 1; count <= 10; count++) {
        const { treeMin: floor, maxHeight } = expandedMenusLayout({ count, available, treeMin, rowHeight: 32 })
        const listH = maxHeight == null ? count * 32 : maxHeight + 24
        if (menusThatFit({ count, available, rowHeight: 32 }) < count) {
          assert.ok(listH + 32 + floor <= asideH - 129 || maxHeight === 32, `${asideH} px, ${count} menus`)
        }
      }
    }
  })

  it('a very short sidebar (1280×420): the list scrolls in whole rows above a "k more below" row', () => {
    // sidebar 420, other rows 129 → tree minimum 200, available 91: one menu and "More (9)"
    assert.equal(menusThatFit({ count: 10, available: 91, rowHeight: 32 }), 1)
    assert.deepEqual(expandedMenusLayout({ count: 10, available: 91, treeMin: 200, rowHeight: 32 }), { treeMin: 120, maxHeight: 96 })
  })

  it('at least one row even with no room; an unmeasured row height shows everything', () => {
    assert.deepEqual(expandedMenusLayout({ count: 10, available: -200, treeMin: 200, rowHeight: 32 }), { treeMin: 120, maxHeight: 32 })
    assert.deepEqual(expandedMenusLayout({ count: 10, available: 50, treeMin: 200, rowHeight: 0 }), { treeMin: 120, maxHeight: null })
  })

  it('rows out of view: a row cut by an edge counts as hidden', () => {
    const rows = (scrollTop: number) => rowsOutOfView({ count: 10, rowHeight: 32, scrollTop, clientHeight: 96 })
    assert.deepEqual(rows(0), { above: 0, below: 7 })
    assert.deepEqual(rows(0.5), { above: 0, below: 7 }) // fractional scroll position
    assert.deepEqual(rows(16), { above: 1, below: 7 })
    assert.deepEqual(rows(96), { above: 3, below: 4 })
    assert.deepEqual(rows(224), { above: 7, below: 0 }) // scrolled to the end
    assert.deepEqual(rowsOutOfView({ count: 4, rowHeight: 32, scrollTop: 0, clientHeight: 200 }), { above: 0, below: 0 })
    assert.deepEqual(rowsOutOfView({ count: 4, rowHeight: 0, scrollTop: 0, clientHeight: 0 }), { above: 0, below: 0 })
  })
})

describe('the "Getting started" card in the sidebar budget (docs/adr/2384-*)', () => {
  // Measured in Chrome at 1280 px wide (0.19): header 48, "New page" row 40, footer 100 + 89 → other rows 277;
  // menu rows 32; the card folded 64 (56 + 8 margin), open 437, two items 138.
  const OTHER = 277
  const CARD_OPEN = { folded: 64, open: 437, minOpen: 138 }
  const CARD_FOLDED = { folded: 64, open: null, minOpen: 138 }
  const layout = (asideH: number, count: number, expanded: boolean, card: any) =>
    sidebarLayout({ free: asideH - OTHER, count, rowHeight: 32, treeMin: sidebarTreeMinHeight(asideH), expanded, card })
  const used = (l: any, count: number) => {
    const menus = l.open
      ? (l.open.maxHeight == null ? count * 32 : l.open.maxHeight + 24) + 32
      : (l.shown + (l.folding ? 1 : 0)) * 32
    return menus + l.navMin + (l.card?.height ?? 0)
  }

  it('without a card it is menusThatFit + expandedMenusLayout as before', () => {
    for (let asideH = 420; asideH <= 1000; asideH += 20) {
      const treeMin = sidebarTreeMinHeight(asideH)
      const available = asideH - OTHER - treeMin
      for (let count = 0; count <= 10; count++) {
        const shown = menusThatFit({ count, available, rowHeight: 32 })
        for (const expanded of [false, true]) {
          const l = layout(asideH, count, expanded, null)
          assert.equal(l.shown, shown)
          assert.equal(l.card, null)
          if (expanded && shown < count) {
            assert.deepEqual(l.open, expandedMenusLayout({ count, available, treeMin, rowHeight: 32 }))
            assert.equal(l.navMin, 120)
          } else {
            assert.equal(l.open, null)
            assert.equal(l.navMin, treeMin)
          }
        }
      }
    }
  })

  it('720–1000 px × 1–10 menus × card folded/open × "More" closed/open: everything fits, the count does not move', () => {
    for (let asideH = 720; asideH <= 1000; asideH += 10) {
      for (let count = 1; count <= 10; count++) {
        for (const card of [CARD_OPEN, CARD_FOLDED]) {
          const closed = layout(asideH, count, false, card)
          const opened = layout(asideH, count, true, card)
          const where = `${asideH} px, ${count} menus, card ${card.open ? 'open' : 'folded'}`
          assert.equal(opened.shown, closed.shown, `${where}: the count in "More (k)" is the same open and closed`)
          for (const l of [closed, opened]) {
            assert.ok(used(l, count) <= asideH - OTHER, `${where}: ${used(l, count)} > ${asideH - OTHER}`)
            assert.ok(l.navMin >= 120, `${where}: tree ${l.navMin}`)
            if (l.card!.open) {
              assert.ok(l.card!.height >= card.minOpen && l.card!.height <= card.open!, where)
            } else {
              assert.equal(l.card!.height, card.folded, where)
            }
          }
          if (!card.open) assert.equal(closed.card!.open, false)
        }
      }
    }
  })

  it('1280×720/800/900/1000, ten menus, card open: it scrolls inside when it must, and the menus fold', () => {
    // 720: free 443, room 443 − 120 − 32 = 291 → the card is drawn 291 px tall and scrolls; all menus under "More (10)"
    assert.deepEqual(layout(720, 10, false, CARD_OPEN), { shown: 0, folding: true, open: null, navMin: 120, card: { open: true, height: 291 } })
    assert.deepEqual(layout(800, 10, false, CARD_OPEN).card, { open: true, height: 371 })
    // 900 and 1000: the whole card fits; the tree keeps what is left (≥ 120)
    const l900 = layout(900, 10, false, CARD_OPEN)
    assert.deepEqual(l900.card, { open: true, height: 437 })
    assert.equal(l900.shown, 0)
    assert.equal(l900.navMin, 900 - OTHER - 437 - 32)
    const l1000 = layout(1000, 10, false, CARD_OPEN)
    assert.equal(l1000.navMin, 1000 - OTHER - 437 - 32)
  })

  it('"More" opened: the menus come first, the card gets what is left or is drawn folded', () => {
    // 720: every menu + "Show less" + tree 120 leave −29 px → card folded, the list scrolls above "k more below"
    const l720 = layout(720, 10, true, CARD_OPEN)
    assert.deepEqual(l720.card, { open: false, height: 64 })
    assert.notEqual(l720.open!.maxHeight, null)
    // 900: 623 − 120 − 352 = 151 ≥ two items → drawn open in 151 px, all ten menus without a scroll
    const l900 = layout(900, 10, true, CARD_OPEN)
    assert.deepEqual(l900.card, { open: true, height: 151 })
    assert.deepEqual(l900.open, { treeMin: 120, maxHeight: null })
  })

  it('1280×900, card folded: "More (3)" (the tree keeps its 280 px minimum); 1280×1000 shows all ten', () => {
    assert.equal(layout(900, 10, false, CARD_FOLDED).shown, 7)
    assert.equal(layout(900, 10, false, null).shown, 10)
    assert.equal(layout(1000, 10, false, CARD_FOLDED).shown, 10)
  })
})
