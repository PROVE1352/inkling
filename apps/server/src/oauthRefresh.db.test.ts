// Refresh token rotation (docs/adr/2790-*): a renewal whose answer was lost can be asked for again, and every
// other use of a spent token still ends the connection, including the ones the exception could have opened.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/oauthRefresh.db.test.ts
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] OAuth refresh: lost answers and theft', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const Fastify = (await import('fastify')).default
  const { registerOAuthRoutes } = await import('./routes/oauth')
  const { getBearerUser, sha256 } = await import('./oauth')

  const app = Fastify()
  await registerOAuthRoutes(app)
  after(async () => {
    await app.close()
    await closeDb()
  })

  type Pair = { access_token: string; refresh_token: string; expires_in: number }
  const post = (form: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() })

  const u = await h.makeUser('Refresher')
  /** A connection as the code exchange makes it, with its grant row. */
  async function connect() {
    const clientId = `ink_c_${randomUUID()}`
    const cb = 'http://127.0.0.1:9/cb'
    await db.insert(schema.oauthClients).values({ id: clientId, name: 'Refresh test', redirectUris: [cb] })
    const code = `ink_code_${randomBytes(32).toString('base64url')}`
    const verifier = randomBytes(32).toString('base64url')
    await db.insert(schema.oauthCodes).values({
      codeHash: sha256(code),
      clientId,
      userId: u.id,
      redirectUri: cb,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      expiresAt: new Date(Date.now() + 60_000),
    })
    const r = await post({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: cb, client_id: clientId })
    assert.equal(r.statusCode, 200, r.body)
    const row = async () => (await db.select().from(schema.oauthGrants).where(eq(schema.oauthGrants.clientId, clientId)))[0]
    const refresh = (token: string, client: string | null = clientId) => post({ grant_type: 'refresh_token', refresh_token: token, ...(client ? { client_id: client } : {}) })
    const ok = async (token: string): Promise<Pair> => {
      const a = await refresh(token)
      assert.equal(a.statusCode, 200, a.body)
      return a.json() as Pair
    }
    const refused = async (token: string, client: string | null = clientId) => {
      const a = await refresh(token, client)
      assert.equal(a.statusCode, 400, a.body)
      assert.equal((a.json() as { error: string }).error, 'invalid_grant')
    }
    /** Everything about the grant happened `s` seconds earlier. */
    const wait = async (s: number) => {
      await db.execute(sql`UPDATE oauth_grants SET access_expires_at = access_expires_at - ${s} * interval '1 second',
        last_used_at = last_used_at - ${s} * interval '1 second' WHERE client_id = ${clientId}`)
    }
    return { first: r.json() as Pair, clientId, row, refresh, ok, refused, wait }
  }
  const works = async (p: Pair) => (await getBearerUser(p.access_token)) !== null

  it('the answer was lost: the same token a moment later gets a pair that works, as often as it takes', async () => {
    const c = await connect()
    assert.ok(await works(c.first))
    await c.wait(3600)
    const lost1 = await c.ok(c.first.refresh_token)
    await c.wait(20)
    const lost2 = await c.ok(c.first.refresh_token)
    await c.wait(20)
    const got = await c.ok(c.first.refresh_token)
    assert.ok(got.expires_in <= 3561 && got.expires_in > 3500, `the expiry stays that of the first exchange: ${got.expires_in}`)
    assert.ok(await works(got))
    assert.ok(!(await works(lost1)) && !(await works(lost2)), 'the pairs nobody saw are dead')
    await c.wait(3600)
    const next = await c.ok(got.refresh_token)
    assert.ok(await works(next), 'and the connection goes on')
  })

  it('a second lost answer later in the same connection is served too', async () => {
    const c = await connect()
    await c.ok(c.first.refresh_token)
    const p1 = await c.ok(c.first.refresh_token)
    assert.ok(await works(p1))
    await c.wait(3600)
    await c.ok(p1.refresh_token)
    const p2 = await c.ok(p1.refresh_token)
    assert.ok(await works(p2))
  })

  it('theft: the new access token was used, so the old refresh token ends the connection, even at once', async () => {
    const c = await connect()
    const p = await c.ok(c.first.refresh_token)
    assert.ok(await works(p))
    await c.refused(c.first.refresh_token)
    assert.equal(await c.row(), undefined)
    assert.ok(!(await works(p)))
  })

  it('theft: a first use right after a use of the token before is recorded (the once-a-minute throttle)', async () => {
    const c = await connect()
    assert.ok(await works(c.first))
    const p = await c.ok(c.first.refresh_token)
    assert.ok(await works(p))
    const row = await c.row()
    assert.ok(row.lastUsedAt!.getTime() >= row.accessExpiresAt.getTime() - 3_600_000)
    await c.refused(c.first.refresh_token)
    assert.equal(await c.row(), undefined)
  })

  it('theft: more than a minute after the exchange, used or not; a re-issue does not move the minute', async () => {
    const c = await connect()
    await c.ok(c.first.refresh_token)
    await c.wait(61)
    await c.refused(c.first.refresh_token)
    assert.equal(await c.row(), undefined)

    const d = await connect()
    await d.ok(d.first.refresh_token)
    await d.wait(40)
    await d.ok(d.first.refresh_token)
    await d.wait(40)
    await d.refused(d.first.refresh_token)
    assert.equal(await d.row(), undefined)
  })

  it('theft inside the exception: whoever holds the replaced pair ends the connection when they renew', async () => {
    const c = await connect()
    const owner = await c.ok(c.first.refresh_token)
    const thief = await c.ok(c.first.refresh_token)
    assert.ok(!(await works(owner)))
    assert.ok(await works(thief))
    await c.refused(owner.refresh_token)
    assert.equal(await c.row(), undefined)
    assert.ok(!(await works(thief)))
  })

  it('… also when the thief renews many times first, and causes more re-issues', async () => {
    const c = await connect()
    const owner = await c.ok(c.first.refresh_token)
    let thief = await c.ok(c.first.refresh_token)
    for (let i = 0; i < 3; i++) {
      await c.ok(thief.refresh_token)
      thief = await c.ok(thief.refresh_token)
    }
    await c.wait(3600)
    await c.refused(owner.refresh_token)
    assert.equal(await c.row(), undefined)
  })

  it('a spent token from another client is no retry', async () => {
    const c = await connect()
    await c.ok(c.first.refresh_token)
    await c.refused(c.first.refresh_token, 'ink_c_other')
    assert.equal(await c.row(), undefined)
  })

  it('theft: a token from many renewals ago ends the connection, with or without a re-issue', async () => {
    const c = await connect()
    const p1 = await c.ok(c.first.refresh_token)
    const p2 = await c.ok(p1.refresh_token)
    const p3 = await c.ok(p2.refresh_token)
    await c.refused(c.first.refresh_token)
    assert.equal(await c.row(), undefined)
    assert.ok(!(await works(p3)))
  })

  it('nobody ends a connection without a whole token of it: not with its id, a piece of a token, or a token of another', async () => {
    const [c, other] = [await connect(), await connect()]
    const p = await c.ok((await c.ok(c.first.refresh_token)).refresh_token)
    const [head, random, signature] = c.first.refresh_token.split('.')
    const junk = () => randomBytes(32).toString('base64url')
    const [, otherRandom, otherSignature] = other.first.refresh_token.split('.')
    for (const forged of [
      `${head}.${junk()}.${junk()}`,
      `${head}.${random}.${junk()}`,
      `${head}.${junk()}.${signature}`,
      `${head}.${random}`,
      `${head}.${random}.${signature.slice(0, 40)}`,
      `${head}.${random}.${signature}x`,
      `${head}.${otherRandom}.${otherSignature}`, // the signature names the connection it is for
      c.first.refresh_token.replace('ink_rt_', 'ink_rt_0').slice(0, -1),
    ]) await c.refused(forged)
    assert.ok(await works(p))
    assert.ok(await other.row())
  })

  it('a token from before 0.29: a lost first answer is served, a spent one ends the connection', async () => {
    const old = async () => {
      const c = await connect()
      const legacy = `ink_rt_${randomBytes(32).toString('base64url')}`
      await db.update(schema.oauthGrants).set({ refreshHash: sha256(legacy), tokenPrefix: null }).where(eq(schema.oauthGrants.clientId, c.clientId))
      return { ...c, legacy }
    }
    const c = await old()
    const unseen = await c.ok(c.legacy)
    const p = await c.ok(c.legacy)
    assert.ok(await works(p))
    await c.refused(unseen.refresh_token)
    assert.equal(await c.row(), undefined, 'and the replaced pair still gives theft away')
    const d = await old()
    assert.ok(await works(await d.ok(d.legacy)))
    await d.refused(d.legacy)
    assert.equal(await d.row(), undefined)
  })

  it('back to 0.28 and forward again: 0.28 finds the row as it wrote it, and old tokens still count afterwards', async () => {
    const c = await connect()
    const p1 = await c.ok(c.first.refresh_token)
    // what 0.28 compares a spent token with
    assert.equal((await c.row()).prevRefreshHash, sha256(c.first.refresh_token))
    const lostHere = await c.ok(c.first.refresh_token)
    assert.equal((await c.row()).prevRefreshHash, sha256(c.first.refresh_token), 'also after a re-issue')
    void p1
    // 0.28 renews: it knows nothing of the key
    const by028 = `ink_rt_${randomBytes(32).toString('base64url')}`
    await db.update(schema.oauthGrants).set({ refreshHash: sha256(by028), prevRefreshHash: sha256(lostHere.refresh_token) }).where(eq(schema.oauthGrants.clientId, c.clientId))
    const p2 = await c.ok(by028)
    assert.ok(await works(p2))
    await c.refused(c.first.refresh_token)
    assert.equal(await c.row(), undefined)
  })

  it('the server clock set back after a renewal: the use of the new token still counts as one', async () => {
    const c = await connect()
    await works(c.first)
    const p = await c.ok(c.first.refresh_token)
    await c.wait(-600) // the renewal now lies ten minutes ahead
    assert.ok(await works(p))
    const row = await c.row()
    assert.equal(row.lastUsedAt!.getTime(), row.accessExpiresAt.getTime() - 3_600_000)
    await c.wait(630) // and the clock is right again, 30 seconds after the renewal
    await c.refused(c.first.refresh_token)
    assert.equal(await c.row(), undefined)
  })

  it('two requests at the same moment: one wins, and the connection is not deleted', async () => {
    const c = await connect()
    const all = await Promise.all([c.refresh(c.first.refresh_token), c.refresh(c.first.refresh_token), c.refresh(c.first.refresh_token)])
    const won = all.filter((r) => r.statusCode === 200)
    assert.ok(won.length >= 1)
    assert.ok(await c.row())
  })

  it('a late request with the old access token does not count as a use of the new one', async () => {
    const c = await connect()
    // the lookup has passed, the renewal commits, then the use is written
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const isLocked = new Promise<void>((r) => (locked = r))
    const holder = db.transaction(async (tx) => {
      await tx.select().from(schema.oauthGrants).where(eq(schema.oauthGrants.clientId, c.clientId)).for('update')
      locked()
      await gate
      await tx.execute(sql`UPDATE oauth_grants SET access_hash = ${sha256(`x${c.clientId}`)} WHERE client_id = ${c.clientId}`)
    })
    await isLocked
    const late = getBearerUser(c.first.access_token)
    await new Promise((r) => setTimeout(r, 200))
    release()
    await holder
    await late
    assert.equal((await c.row()).lastUsedAt, null)
  })
})
