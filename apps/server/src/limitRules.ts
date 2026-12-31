/**
 * The five rules of docs/adr/3012-* and what a move keeps (3014-*), worked out on plain objects. Tests only: every reading
 * way of the server has to agree with it. It shares no code and no SQL with what it checks.
 *
 *  1. A role is a group of people; a person can have several.
 *  2. A page is seen by everyone until roles are chosen for it. Then those who have one of them see it and what is under it,
 *     and those invited to that very page.
 *  3. Chosen again further down, both have to fit. Nothing further down opens more.
 *  4. Who may edit is another question.
 *  5. Owners and admins see all of it; a private page is its author's alone. What one may not see is not there.
 */
export interface Limit {
  key: string
  /** set by a person on the page, or brought along by a move */
  kept: boolean
  roles: Set<string>
  /** when it began: an invitation from before does not pass a kept limit */
  since: number
}

export interface P {
  id: string
  parent: string | null
  author: string
  priv: boolean
  deleted: boolean
  limits: Limit[]
}

export class World {
  part = new Map<string, 'owner' | 'admin' | 'member' | 'guest'>()
  has = new Map<string, Set<string>>()
  pages = new Map<string, P>()
  /** page → person → when */
  invited = new Map<string, Map<string, number>>()
  private clock = 0
  tick = () => ++this.clock

  path(id: string | null): P[] {
    const out: P[] = []
    for (let at = id; at; at = this.pages.get(at)!.parent) out.push(this.pages.get(at)!)
    return out
  }
  under(id: string): P[] {
    const out = [this.pages.get(id)!]
    for (let i = 0; i < out.length; i++) for (const p of this.pages.values()) if (p.parent === out[i].id) out.push(p)
    return out
  }
  private passes(person: string, page: P, l: Limit): boolean {
    for (const r of this.has.get(person) ?? []) if (l.roles.has(r)) return true
    const when = this.invited.get(page.id)?.get(person)
    return when !== undefined && (!l.kept || when > l.since)
  }
  sees(person: string, id: string): boolean {
    const page = this.pages.get(id)
    const part = this.part.get(person)
    if (!page || !part) return false
    const path = this.path(id)
    // an invitation to a page in the trash rests
    if (part === 'guest' && (page.priv || !path.some((p) => !p.deleted && this.invited.get(p.id)?.has(person)))) return false
    if (page.priv) return page.author === person
    if (part === 'owner' || part === 'admin') return true
    return path.every((p) => p.limits.every((l) => this.passes(person, p, l)))
  }

  move(id: string, to: string | null): void {
    const page = this.pages.get(id)!
    if (page.parent === to) return
    const there = new Set(this.path(to).flatMap((p) => p.limits))
    for (const l of this.path(page.parent).flatMap((p) => p.limits)) {
      if (there.has(l)) continue
      const alike = page.limits.filter((k) => k.kept && same(k.roles, l.roles)).sort((a, b) => a.since - b.since)[0]
      if (alike) alike.since = this.tick()
      else page.limits.push({ key: `kept${this.clock}`, kept: true, roles: new Set(l.roles), since: this.tick() })
    }
    page.parent = to
  }
  /** Into the trash with everything under it. */
  trash(id: string): void {
    for (const p of this.under(id)) p.deleted = true
  }
  restore(id: string): void {
    const walk = (p: P) => {
      p.deleted = false
      for (const c of this.pages.values()) if (c.parent === p.id && c.deleted) walk(c)
    }
    const page = this.pages.get(id)!
    walk(page)
    if (page.parent && this.pages.get(page.parent)!.deleted) this.move(id, null)
  }
  purge(id: string): void {
    const gone: P[] = []
    const walk = (p: P) => {
      gone.push(p)
      for (const c of this.pages.values()) if (c.parent === p.id && c.deleted) walk(c)
    }
    walk(this.pages.get(id)!)
    for (const p of [...this.pages.values()]) if (p.parent && !p.deleted && gone.some((g) => g.id === p.parent)) this.move(p.id, null)
    for (const g of gone) this.pages.delete(g.id)
  }
  dropRole(role: string): void {
    for (const s of this.has.values()) s.delete(role)
    for (const p of this.pages.values()) for (const l of p.limits) l.roles.delete(role)
  }
}

const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x))
