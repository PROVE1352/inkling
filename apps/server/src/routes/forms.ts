/**
 * Form views (docs/adr/1820-*, 1821-*, 1822-*).
 *
 * Members (session or token):
 *   GET    /collection-views/:id/form-link   link status (the token is shown to members, like a page share)
 *   POST   /collection-views/:id/form-link   turn the public link on (owners and admins; idempotent)
 *   DELETE /collection-views/:id/form-link   turn it off (owners, admins and anyone who can edit the collection)
 * Members fill a form in the app through POST /pages/:id/collection/rows (rowTemplates.ts createRow).
 *
 * Anyone with the link (no session):
 *   GET  /public/forms/:token   the questions: title, help texts, the asked properties' names, types
 *                               and options. Never a row, a count, a person or a linked row.
 *   POST /public/forms/:token   one answer → one row through createRow (the same path as "New row":
 *                               change feed, catch_up, webhooks, assignments), made as the member who
 *                               published the link, via "public form". The answer is { ok: true }.
 *                               Values by property id, or by name for a program (docs/adr/3165-*). The one
 *                               route pages of other sites may call (CORS; csrf.ts FROM_ANY_SITE).
 *
 * Abuse limits on POST: a per-IP route limit, a per-form hourly cap, a body size cap, the strict
 * schema (only `values` or `byName`, and the honeypot), and a honeypot field whose filled-in submissions are
 * answered like a success and dropped. No external CAPTCHA (self-hosted, no third party).
 *
 * A link answers 404 (as a token that never existed) when the view is gone or no longer a form, the
 * collection is trashed or private, the workspace is deleted or has public links turned off, or the
 * publishing member left or can no longer edit the collection. Nothing in that answer says which.
 */
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  FORM_HONEYPOT_FIELD,
  FORM_LIMITS,
  FORM_TITLE_FIELD,
  formFields,
  formDeadlineLater,
  formPastDeadline,
  formQuestionName,
  formSettingsSchema,
  formSubmissionProps,
  formValuesByName,
  publicFormSubmitSchema,
} from '@inkling/shared'
import type { CollectionField, FormLinkDTO, FormSettings, PublicFormDTO, PublicFormFieldDTO, WorkspaceRole } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { db, writeTx } from '../db/index'
import { collectionFormLinks, collections, collectionViews, pages, users, workspaceMembers, workspaces } from '../db/schema'
import { readableFromAnySite } from '../csrf'
import { AppError, badRequest, forbidden, notFound } from '../errors'
import { recordFailure } from '../guard'
import { idParam, requireMembership } from '../helpers'
import { assertPageEditable } from '../editLock'
import { findVisiblePage } from '../pageDto'
import { createRow } from '../rowTemplates'
import { hashShareToken, protectSecret, tryRevealSecret } from '../secretsAtRest'
import { lockSharePolicy } from '../shareSettings'
import { isManagerRole, recordAudit } from '../workspaceAdmin'
import { liveWorkspace } from '../workspaceLive'
import { requestLocale } from '../i18n'
import { PUBLIC_FORM_VIA } from '../agentVia'
import { addressKey } from '../rateLimitKey'
import { isPrivate, openToAll } from '../sight'

/** Visitors' reads: as gentle as the other public routes; per address (rateLimitKey.ts addressKey). */
const FORM_READ_LIMIT = { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: addressKey('form') } }
/** Visitors' answers per IP. */
export const FORM_SUBMIT_PER_MINUTE = FORM_LIMITS.perAddressMinute
/** Answers one form takes per hour, whatever their source (a distributed flood fills nothing more). */
export const FORM_SUBMIT_PER_FORM_HOUR = FORM_LIMITS.perFormHour
/** `via` of rows made through a public form (change feed, catch_up: "Alice via public form"); a person's input, not an agent's (docs/adr/1870-*). */
export { PUBLIC_FORM_VIA }

const tokenParam = z.object({ token: z.string().min(1).max(128) })

const formClosed = () => notFound()

/**
 * Pages of any site may send an answer and read what came of it (docs/adr/3165-*). Whoever is signed in to Inkling in that
 * browser is nobody here: no credentials are allowed for, and what comes along anyway (a site next door, the app itself) is
 * dropped before anything can read it. Runs before the route's rate limit, so its 429 can be read too.
 */
async function anySite(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  delete req.headers.cookie
  delete req.headers.authorization
  req.cookies = {}
  readableFromAnySite(reply)
}

/** The server's own words for a body that is too large are about files. */
function answerTooLarge(err: Error & { statusCode?: number }): never {
  throw err.statusCode === 413 ? new AppError(413, 'PAYLOAD_TOO_LARGE', `An answer may have at most ${FORM_LIMITS.bodyBytes / 1024} KB`) : err
}

function tokenAad(viewId: string): string {
  return `form:${viewId}`
}

// ---------------------------------------------------------------------------
// per-form hourly cap (in memory, per process)
// ---------------------------------------------------------------------------

const perForm = new Map<string, number[]>()

/** Record one answer for a form; false when the form took its hourly share already. */
export function takeFormSlot(viewId: string, now = Date.now()): boolean {
  const since = now - 3_600_000
  const list = (perForm.get(viewId) ?? []).filter((t) => t > since)
  if (list.length >= FORM_SUBMIT_PER_FORM_HOUR) {
    perForm.set(viewId, list)
    return false
  }
  list.push(now)
  perForm.delete(viewId)
  perForm.set(viewId, list)
  // bounded: the oldest forms are forgotten first
  while (perForm.size > 5000) {
    const k = perForm.keys().next().value
    if (k === undefined) break
    perForm.delete(k)
  }
  return true
}

/** Tests: forget the per-form counters. */
export function resetFormSlots(): void {
  perForm.clear()
}

// ---------------------------------------------------------------------------
// lookups
// ---------------------------------------------------------------------------

interface OpenForm {
  viewId: string
  viewName: string
  settings: FormSettings | undefined
  collection: Awaited<ReturnType<typeof findVisiblePage>> & object
  fields: CollectionField[]
  publisher: { id: string; name: string; role: WorkspaceRole }
}

/**
 * The form behind a public token, when it still takes answers (see the header for every case that
 * closes it). Throws the 404 every closed or unknown link gets.
 */
async function openFormByToken(req: FastifyRequest, token: string): Promise<OpenForm> {
  const [link] = await db
    .select({
      viewId: collectionFormLinks.viewId,
      publishedBy: collectionFormLinks.publishedBy,
      type: collectionViews.type,
      name: collectionViews.name,
      config: collectionViews.config,
      pageId: collectionViews.pageId,
    })
    .from(collectionFormLinks)
    .innerJoin(collectionViews, eq(collectionViews.id, collectionFormLinks.viewId))
    .where(eq(collectionFormLinks.tokenHash, hashShareToken(token)))
    .limit(1)
  if (!link) {
    // token guesses count as failures (repeated ones ban the IP for a while), as for page links; the same one again is no new guess
    await recordFailure(req, 'form-token', null, hashShareToken(token))
    throw formClosed()
  }
  if (link.type !== 'form' || !link.publishedBy) throw formClosed()
  const [ws] = await db
    .select({ workspaceId: pages.workspaceId })
    .from(pages)
    .where(and(eq(pages.id, link.pageId), liveWorkspace(pages.workspaceId)))
    .limit(1)
  if (!ws) throw formClosed()
  // the publisher still a member who sees the (live, shared) collection
  const [member] = await db
    .select({ role: workspaceMembers.role, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, ws.workspaceId), eq(workspaceMembers.userId, link.publishedBy)))
    .limit(1)
  if (!member) throw formClosed()
  const collection = await findVisiblePage(link.pageId, link.publishedBy)
  if (!collection || collection.kind !== 'collection' || !openToAll(collection)) throw formClosed()
  // public links turned off in the workspace close every form too
  const [wsRow] = await db.select({ off: workspaces.publicSharingDisabled }).from(workspaces).where(eq(workspaces.id, ws.workspaceId)).limit(1)
  if (!wsRow || wsRow.off) throw formClosed()
  const [def] = await db.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, link.pageId)).limit(1)
  const parsed = formSettingsSchema.safeParse((link.config as { form?: unknown } | null)?.form)
  return {
    viewId: link.viewId,
    viewName: link.name,
    settings: parsed.success ? parsed.data : undefined,
    collection,
    fields: (def?.fields ?? []) as CollectionField[],
    publisher: { id: link.publishedBy, name: member.name, role: member.role as WorkspaceRole },
  }
}

/**
 * Past its date (docs/adr/2811-*): said after every other check of openFormByToken, so only a link that
 * would work otherwise says so; a deleted workspace or a link turned off stays a 404.
 */
function assertBeforeDeadline(form: OpenForm): void {
  if (!formPastDeadline(form.settings)) return
  throw new AppError(410, 'FORM_CLOSED', 'This form no longer takes answers', undefined, { closedAt: form.settings?.closesAt })
}

/**
 * A change of a form view's settings (PATCH /collection-views/:id, inside its transaction, the view row
 * locked): while the public link is on, keeping it open longer is publishing it for that time, so it
 * takes what publishing takes: an owner or admin, in the browser. Closing earlier is for every editor.
 */
export async function assertFormDeadlineChange(
  tx: Pick<typeof db, 'select'>,
  view: { id: string; type: string; config: unknown },
  next: { form?: FormSettings },
  who: { role: WorkspaceRole; browser: boolean },
): Promise<void> {
  if (view.type !== 'form' || (who.browser && isManagerRole(who.role))) return
  const cur = formIn(view.config)
  if (!cur || !formDeadlineLater(cur.closesAt, next.form?.closesAt)) return
  const [link] = await tx.select({ v: collectionFormLinks.viewId }).from(collectionFormLinks).where(eq(collectionFormLinks.viewId, view.id)).limit(1)
  if (link) throw new AppError(403, 'FORM_DEADLINE', 'Only owners and admins can move the closing date of a public form later or remove it')
}

const formIn = (config: unknown): FormSettings | undefined => {
  const f = formSettingsSchema.safeParse((config as { form?: unknown } | null)?.form)
  return f.success ? f.data : undefined
}

/** A connection asks for properties there are (docs/adr/2910-*): a question for an id without one would wait for whatever gets that id. */
export function assertFormAsksKnown(next: { form?: FormSettings } | undefined, fields: CollectionField[], stored?: unknown): void {
  const known = new Set([FORM_TITLE_FIELD, ...fields.map((f) => f.id), ...(formIn(stored)?.fields ?? []).map((q) => q.fieldId)])
  const unknown = next?.form?.fields.find((q) => !known.has(q.fieldId))
  if (unknown) throw badRequest(`No property has the id ${unknown.fieldId}`)
}

/**
 * A connection's change of a form view (docs/adr/2910-*, same place): while the public link is on, a question
 * for another property shows its name, help text and options to anyone with the link. A person adds it; a
 * connection may reword, reorder and take questions out. Every stored question counts, also one the public
 * form leaves out for now because of its property's type.
 */
export async function assertFormAsksNoMore(
  tx: Pick<typeof db, 'select'>,
  view: { id: string; type: string; config: unknown },
  next: { form?: FormSettings },
  who: { browser: boolean },
): Promise<void> {
  if (view.type !== 'form' || who.browser) return
  const [at] = await tx
    .select({ fields: collections.fields, link: collectionFormLinks.viewId })
    .from(collectionViews)
    .innerJoin(collections, eq(collections.pageId, collectionViews.pageId))
    .leftJoin(collectionFormLinks, eq(collectionFormLinks.viewId, collectionViews.id))
    .where(eq(collectionViews.id, view.id))
    .limit(1)
  if (!at) return
  assertFormAsksKnown(next, at.fields as CollectionField[], view.config)
  if (!at.link) return
  const now = new Set((formIn(view.config)?.fields ?? []).map((q) => q.fieldId))
  if (next.form?.fields.some((q) => !now.has(q.fieldId))) {
    throw new AppError(403, 'FORM_PUBLIC', 'This form has a public link: a question for another property is added by a person, in the web app')
  }
}

/**
 * A connection's change of a database's properties (PUT /pages/:id/collection/fields, the collection row
 * locked): a stored question may wait for its property (another type, or none with that id), so a property can
 * make a public form ask more without the form being touched. A person does that too.
 */
export async function assertPropertiesAskNoMore(
  tx: Pick<typeof db, 'select'>,
  collectionId: string,
  before: CollectionField[],
  after: CollectionField[],
): Promise<void> {
  const open = await tx
    .select({ config: collectionViews.config })
    .from(collectionViews)
    .innerJoin(collectionFormLinks, eq(collectionFormLinks.viewId, collectionViews.id))
    .where(eq(collectionViews.pageId, collectionId))
  for (const { config } of open) {
    const asked = (fields: CollectionField[]) => formFields(formIn(config), fields, { public: true }).map((q) => q.fieldId)
    const now = new Set(asked(before))
    if (asked(after).some((id) => !now.has(id))) {
      throw new AppError(403, 'FORM_PUBLIC', 'A form with a public link would start to ask for this property: a person makes that change, in the web app')
    }
  }
}

/** A form view the member can see (404 otherwise), with its collection. */
async function requireFormView(viewId: string, userId: string) {
  const [view] = await db
    .select({ id: collectionViews.id, pageId: collectionViews.pageId, type: collectionViews.type, name: collectionViews.name })
    .from(collectionViews)
    .where(eq(collectionViews.id, viewId))
    .limit(1)
  if (!view) throw notFound()
  const page = await findVisiblePage(view.pageId, userId)
  if (!page) throw notFound()
  const role = await requireMembership(page.workspaceId, userId)
  if (view.type !== 'form') throw badRequest('Only a form view has a public link')
  return { view, page, role }
}

async function generateFormToken(tx: Pick<typeof db, 'select'>): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const token = randomBytes(16).toString('base64url')
    const [clash] = await tx
      .select({ v: collectionFormLinks.viewId })
      .from(collectionFormLinks)
      .where(eq(collectionFormLinks.tokenHash, hashShareToken(token)))
      .limit(1)
    if (!clash) return token
  }
  return randomBytes(16).toString('base64url')
}

/** The public form's questions (no row data of any kind). */
export function publicFormDTO(form: Pick<OpenForm, 'viewName' | 'settings' | 'fields'>): PublicFormDTO {
  const fields: PublicFormFieldDTO[] = formFields(form.settings, form.fields, { public: true }).map((q) => ({
    key: q.fieldId,
    name: q.field ? q.field.name : 'Title',
    type: q.field ? q.field.type : 'title',
    required: q.required,
    description: q.description,
    ...(q.field && (q.field.type === 'select' || q.field.type === 'multiSelect')
      ? { options: (q.field.options ?? []).map((o) => ({ id: o.id, name: o.name, color: o.color })) }
      : {}),
  }))
  return {
    title: form.settings?.title?.trim() || form.viewName,
    description: form.settings?.description ?? '',
    submitLabel: form.settings?.submitLabel?.trim() || null,
    successMessage: form.settings?.successMessage?.trim() || null,
    closesAt: form.settings?.closesAt ?? null,
    fields,
    honeypot: FORM_HONEYPOT_FIELD,
  }
}

export async function registerFormRoutes(app: FastifyInstance): Promise<void> {
  // ---- members: the public link ------------------------------------------------
  app.get('/collection-views/:id/form-link', { preHandler: requireUser }, async (req): Promise<FormLinkDTO> => {
    const user = getUser(req)
    const { view, role } = await requireFormView(idParam(req.params), user.id)
    const [link] = await db.select().from(collectionFormLinks).where(eq(collectionFormLinks.viewId, view.id)).limit(1)
    const token = link ? tryRevealSecret('share-token', link.tokenEnc, tokenAad(view.id)) : null
    return { shared: !!token, token, canPublish: isManagerRole(role) }
  })

  app.post('/collection-views/:id/form-link', { preHandler: requireUser }, async (req): Promise<FormLinkDTO> => {
    const user = getUser(req)
    const { view, page, role } = await requireFormView(idParam(req.params), user.id)
    if (!isManagerRole(role)) throw forbidden('Only owners and admins can publish a form')
    if (isPrivate(page)) throw badRequest("A private collection's form can't be public")
    // its link would answer 404 to everybody (openFormByToken)
    if (!openToAll(page)) throw badRequest("The form of a collection only some roles see can't be public")
    // the publisher's rights decide what the form may do (submissions are made as them)
    await assertPageEditable(page.id, user.id)
    const token = await writeTx(async (tx) => {
      const policy = await lockSharePolicy(tx, page.workspaceId)
      const [cur] = await tx
        .select()
        .from(collectionFormLinks)
        .where(eq(collectionFormLinks.viewId, view.id))
        .for('update')
        .limit(1)
      const existing = cur ? tryRevealSecret('share-token', cur.tokenEnc, tokenAad(view.id)) : null
      if (existing) return existing
      if (policy.publicSharingDisabled) {
        throw new AppError(403, 'PUBLIC_SHARING_DISABLED', 'Public web links are turned off in this workspace')
      }
      const fresh = await generateFormToken(tx)
      const values = {
        tokenHash: hashShareToken(fresh),
        tokenEnc: protectSecret('share-token', fresh, tokenAad(view.id)),
        publishedBy: user.id,
        createdAt: new Date(),
      }
      if (cur) await tx.update(collectionFormLinks).set(values).where(eq(collectionFormLinks.viewId, view.id))
      else await tx.insert(collectionFormLinks).values({ viewId: view.id, ...values })
      await recordAudit(tx, {
        workspaceId: page.workspaceId,
        actor: user,
        action: 'form.published',
        target: { type: 'page', id: page.id, label: `${page.title} / ${view.name}` },
      })
      return fresh
    })
    return { shared: true, token, canPublish: true }
  })

  app.delete('/collection-views/:id/form-link', { preHandler: requireUser }, async (req): Promise<FormLinkDTO> => {
    const user = getUser(req)
    const { view, page, role } = await requireFormView(idParam(req.params), user.id)
    // turning a link off is always safe: managers, and anyone who can edit the collection
    if (!isManagerRole(role)) await assertPageEditable(page.id, user.id)
    await writeTx(async (tx) => {
      const gone = await tx.delete(collectionFormLinks).where(eq(collectionFormLinks.viewId, view.id)).returning({ v: collectionFormLinks.viewId })
      if (gone.length) {
        await recordAudit(tx, {
          workspaceId: page.workspaceId,
          actor: user,
          action: 'form.unpublished',
          target: { type: 'page', id: page.id, label: `${page.title} / ${view.name}` },
        })
      }
    })
    return { shared: false, token: null, canPublish: isManagerRole(role) }
  })

  // ---- visitors ------------------------------------------------------------------
  app.get('/public/forms/:token', { config: FORM_READ_LIMIT }, async (req, reply): Promise<PublicFormDTO> => {
    const { token } = tokenParam.parse(req.params)
    reply.header('Cache-Control', 'no-store')
    reply.header('X-Robots-Tag', 'noindex, nofollow')
    reply.header('Referrer-Policy', 'no-referrer')
    const form = await openFormByToken(req, token)
    assertBeforeDeadline(form)
    return publicFormDTO(form)
  })

  // a browser asks before it sends JSON to another site; the answer is the same for every token
  app.options('/public/forms/:token', { onRequest: anySite }, async (_req, reply) =>
    reply
      .header('Access-Control-Allow-Methods', 'POST')
      .header('Access-Control-Allow-Headers', 'content-type')
      .header('Access-Control-Max-Age', '7200')
      .code(204)
      .send(),
  )

  app.post(
    '/public/forms/:token',
    {
      onRequest: anySite,
      config: { rateLimit: { max: FORM_SUBMIT_PER_MINUTE, timeWindow: '1 minute', keyGenerator: addressKey('form-submit') } },
      bodyLimit: FORM_LIMITS.bodyBytes,
      errorHandler: answerTooLarge,
    },
    async (req, reply) => {
      const { token } = tokenParam.parse(req.params)
      reply.header('Cache-Control', 'no-store')
      reply.header('X-Robots-Tag', 'noindex, nofollow')
      const parsed = publicFormSubmitSchema.safeParse(req.body ?? {})
      if (!parsed.success) throw new AppError(400, 'FORM_INVALID', 'The answer could not be read')
      const form = await openFormByToken(req, token)
      assertBeforeDeadline(form)
      // honeypot: answered like a success, nothing is written (a bot learns nothing)
      if ((parsed.data[FORM_HONEYPOT_FIELD] ?? '').trim() !== '') return { ok: true }
      const named = parsed.data.byName ? formValuesByName(form.settings, form.fields, parsed.data.byName, { public: true }) : null
      if (named && Object.keys(named.problems).length) {
        throw new AppError(400, 'FORM_INVALID', 'Some names are no question of this form, or fit more than one', undefined, { fields: named.problems })
      }
      const conv = formSubmissionProps(form.settings, form.fields, named?.values ?? parsed.data.values ?? {}, { public: true })
      if (Object.keys(conv.problems).length) {
        // told in the words the answer came in
        const nameOf = new Map(formFields(form.settings, form.fields, { public: true }).map((q) => [q.fieldId, formQuestionName(q)]))
        const problems = named ? Object.fromEntries(Object.entries(conv.problems).map(([id, p]) => [nameOf.get(id) ?? id, p])) : conv.problems
        throw new AppError(400, 'FORM_INVALID', 'Some answers are missing or not valid', undefined, { fields: problems })
      }
      if (!takeFormSlot(form.viewId)) {
        throw new AppError(429, 'RATE_LIMITED', 'This form has received too many answers; try again later', undefined, undefined)
      }
      try {
        await createRow({
          collection: form.collection,
          user: { id: form.publisher.id, name: form.publisher.name, via: PUBLIC_FORM_VIA },
          role: form.publisher.role,
          // a public answer is exactly what the visitor typed: no row template
          template: null,
          title: conv.title,
          props: conv.props,
          locale: await requestLocale(req, null),
        })
      } catch (err) {
        // the publisher lost the right to add rows (lock, role): the form is closed, nothing more
        if (err instanceof AppError && (err.status === 403 || err.status === 404)) throw formClosed()
        throw err
      }
      return { ok: true }
    },
  )
}
