import { config } from 'dotenv'

// In dev the cwd is apps/server, so also look for the root .env
config({ path: ['.env', '../../.env'] })

function posNum(v: string | undefined, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** DEFAULT_LOCALE → 'en' | 'ko' | null (unset or unknown). Mirrors normalizeLocale in i18n.ts. */
function localeEnv(v: string | undefined): 'en' | 'ko' | null {
  const s = v?.trim().toLowerCase() ?? ''
  if (s === 'ko' || s.startsWith('ko-') || s.startsWith('ko_')) return 'ko'
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en'
  return null
}

export const AUTH_GUARD_DEFAULTS = { windowMinutes: 15, maxFailures: 10, banMinutes: 15, banMaxHours: 24, accountFailures: 5 } as const

/** Comma/space separated list, trimmed, lower-cased, empty entries dropped. */
function listEnv(v: string | undefined): string[] {
  return (v ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean)
}

export interface OidcEnv {
  issuer: string | null
  clientId: string | null
  /** Never logged, never returned by any route (docs/adr/1160-*). */
  clientSecret: string | null
  /** Button label: "Sign in with <name>" */
  name: string
  /** Email domains allowed to sign in (empty = any account the provider issues). */
  allowedDomains: string[]
  /** Create an Inkling account on the first sign-in of an unknown identity. */
  autoCreate: boolean
  /** Link to an existing local account with the same, provider-verified email (docs/adr/1161-*). */
  linkExisting: boolean
  /** Treat the provider's email as verified even without `email_verified` (single-tenant providers only). */
  trustEmail: boolean
  /** Refuse sign-ins whose id_token shows no second factor (amr/acr, docs/adr/1162-*). */
  requireMfa: boolean
  /** acr values to request; a returned acr in this list counts as a second factor. */
  acrValues: string[]
  scopes: string
  /** The one signature algorithm accepted for id_tokens. */
  alg: 'RS256' | 'PS256' | 'ES256'
}

function readOidcEnv(e: Env): OidcEnv {
  const algRaw = (e.OIDC_ID_TOKEN_ALG?.trim().toUpperCase() || 'RS256') as OidcEnv['alg']
  return {
    issuer: e.OIDC_ISSUER?.trim() || null,
    clientId: e.OIDC_CLIENT_ID?.trim() || null,
    clientSecret: e.OIDC_CLIENT_SECRET?.trim() || null,
    name: e.OIDC_NAME?.trim() || 'SSO',
    allowedDomains: listEnv(e.OIDC_ALLOWED_DOMAINS),
    autoCreate: e.OIDC_AUTO_CREATE?.trim() === '1',
    linkExisting: e.OIDC_LINK_EXISTING?.trim() === '1',
    trustEmail: e.OIDC_TRUST_EMAIL?.trim() === '1',
    requireMfa: e.OIDC_REQUIRE_MFA?.trim() === '1',
    acrValues: (e.OIDC_ACR_VALUES ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
    scopes: e.OIDC_SCOPES?.trim() || 'openid email profile',
    alg: algRaw,
  }
}

type Env = Record<string, string | undefined>

/**
 * The variables the admin screen may set (settings/registry.ts, docs/adr/3210-*), read here at import and again whenever
 * one is saved: `env` is changed in place, so its fields are read where they are used and never copied into a constant.
 */
export function readScreenEnv(e: Env) {
  return {
    /**
     * DEFAULT_LOCALE: language for emails/templates of users without a saved locale, and the web
     * UI default before the browser language (docs/adr/0901-*). Default 'en'.
     */
    defaultLocale: localeEnv(e.DEFAULT_LOCALE) ?? ('en' as const),
    /** Whether DEFAULT_LOCALE was set explicitly (only then does /auth/mode override the browser). */
    defaultLocaleConfigured: localeEnv(e.DEFAULT_LOCALE) !== null,
    /**
     * Whether signup requires an Inkling signup key. Always required in delegated mode (the site
     * is public); in local development (no delegation) turn it on with SIGNUP_REQUIRE_KEY=1.
     */
    signupRequireKey:
      e.SIGNUP_REQUIRE_KEY === '1' ||
      !!process.env.DELEGATED_AUTH_URL?.trim() ||
      // Production default (C-M10): a public instance must not let the first stranger who signs up
      // become admin. Only an explicit SIGNUP_REQUIRE_KEY=0 opens public signup.
      (process.env.NODE_ENV === 'production' && e.SIGNUP_REQUIRE_KEY?.trim() !== '0'),
    /**
     * With 1, accounts created after email verification was introduced cannot sign in until
     * verified. Ignored when mail is disabled, since there is no way to verify (default 0 = warning
     * banner only).
     */
    requireEmailVerification: e.REQUIRE_EMAIL_VERIFICATION === '1',
    /** Brute-force protection policy (guard.ts) */
    authGuard: {
      windowMinutes: posNum(e.AUTH_GUARD_WINDOW_MINUTES, AUTH_GUARD_DEFAULTS.windowMinutes),
      maxFailures: posNum(e.AUTH_GUARD_MAX_FAILURES, AUTH_GUARD_DEFAULTS.maxFailures),
      banMinutes: posNum(e.AUTH_GUARD_BAN_MINUTES, AUTH_GUARD_DEFAULTS.banMinutes),
      banMaxHours: posNum(e.AUTH_GUARD_BAN_MAX_HOURS, AUTH_GUARD_DEFAULTS.banMaxHours),
      accountFailures: posNum(e.AUTH_GUARD_ACCOUNT_FAILURES, AUTH_GUARD_DEFAULTS.accountFailures),
    },
  }
}

/**
 * What the server reaches out with, which the admin screen may set too (settings/services.ts, docs/adr/3214-*): read at
 * import, and again whenever something is saved there.
 */
export function readServiceEnv(e: Env) {
  const secure = e.SMTP_SECURE === '1' || e.SMTP_SECURE === 'true'
  return {
    /**
     * Outgoing mail (SMTP). On only when both SMTP_HOST and MAIL_FROM are set; otherwise every
     * mail feature (admin "Send by email", email verification, automatic reset mail) is disabled.
     */
    smtp: {
      host: e.SMTP_HOST?.trim() || null,
      secure,
      port: Number(e.SMTP_PORT || (secure ? 465 : 587)),
      user: e.SMTP_USER || null,
      pass: e.SMTP_PASS || null,
    },
    mailFrom: e.MAIL_FROM?.trim() || null,
    /**
     * Sign-in with an OpenID Connect provider (docs/adr/1160-*, 1161-*, 1162-*). On when OIDC_ISSUER,
     * OIDC_CLIENT_ID and OIDC_CLIENT_SECRET are all set (the boot check refuses a half-filled set and
     * requires PUBLIC_URL). The client secret is only ever sent to the token endpoint.
     */
    oidc: readOidcEnv(e),
    /** Notion internal integration token; without it Notion upload is disabled (501) */
    notionToken: e.NOTION_TOKEN || null,
  }
}

export const env = {
  ...readScreenEnv(process.env),
  ...readServiceEnv(process.env),
  port: Number(process.env.PORT ?? 3001),
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgres://inkling:inkling@localhost:55432/inkling',
  dataDir: process.env.DATA_DIR ?? './data',
  /** When set, serve this directory as the SPA's static files (production Docker) */
  webDist: process.env.WEB_DIST,
  drizzleDir: process.env.DRIZZLE_DIR ?? './drizzle',
  /** Secure cookies: COOKIE_SECURE=1, or automatically when PUBLIC_URL is https (C-M9). */
  cookieSecure:
    process.env.COOKIE_SECURE === '1' || /^https:\/\//i.test(process.env.PUBLIC_URL?.trim() || ''),
  isProd: process.env.NODE_ENV === 'production',
  /**
   * When set, "delegated login" is on: signing in with an ID Inkling does not know delegates the
   * check to the external auth server at this URL (contract in deploy/DEPLOY.md). Coexists with
   * Inkling's own accounts (origin='local'); delegation is login-only and one-way (passwords of
   * Inkling accounts are never sent out).
   * e.g. https://auth.example.com
   */
  delegatedAuthUrl: process.env.DELEGATED_AUTH_URL?.trim() || null,
  /**
   * Name of the delegated account shown on the login and admin screens (e.g. "Company account").
   * The web client shows its own translation when it sees the default 'External account'.
   */
  delegatedAuthName: process.env.DELEGATED_AUTH_NAME?.trim() || 'External account',
  /**
   * Email domain used when mirroring delegated accounts into Inkling's users (<id>@<domain>).
   * A fake domain that never receives mail; self-signup cannot use it. Changing it on a running
   * instance breaks matching with existing mirror accounts, so keep the value you started with.
   */
  delegatedEmailDomain: (process.env.DELEGATED_EMAIL_DOMAIN?.trim() || 'delegated.local')
    .replace(/^@/, '')
    .toLowerCase(),
  /**
   * Public site origin (e.g. https://notes.example.com). Used for the issuer and endpoint URLs of
   * the MCP OAuth metadata, resource_metadata in WWW-Authenticate, and og:url.
   * The Host header is never trusted for these (origin.ts): unset (and no APP_URL) is only
   * accepted without mail, where the request host is used with a warning (dev).
   */
  publicUrl: (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || null,
  /**
   * APP_SECRET_KEY: server key material for secrets stored encrypted (TOTP secrets, docs/adr/1061-*).
   * At least 32 characters, e.g. `openssl rand -base64 32`. Unset = two-step verification cannot be
   * turned on (501). Changing it makes stored TOTP secrets unreadable: affected users sign in with a
   * recovery code and set 2FA up again. Keep it out of database backups.
   */
  appSecretKey: process.env.APP_SECRET_KEY?.trim() || null,
  /** Origin of links in emails (e.g. https://notes.example.com). Falls back to PUBLIC_URL. */
  appUrl:
    (process.env.APP_URL || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || null,
  /**
   * Front proxies whose X-Forwarded-For is trusted (comma-separated CIDR/IP, or the loopback /
   * linklocal / uniquelocal presets). Default 'loopback,uniquelocal' covers both Caddy on the same
   * host (127.0.0.1) and the Docker bridge (172.16/12 etc.). Connections straight from the
   * internet do not match, so a forged XFF is ignored. 'false' never trusts XFF.
   * Exception: a connection Docker's userland proxy forwards arrives from the bridge gateway, which
   * this default trusts. That is the usual path of an IPv6 client when the host has IPv6 and the
   * container network does not: with the app port published, its own XFF is believed; behind the
   * Caddy overlay, every IPv6 client counts as the gateway's one address (bans and limits shared).
   * There, set TRUST_PROXY to the proxy's own address and give the network IPv6 or keep the
   * published ports IPv4-only (0.25.4 review F-2; operator steps in docs/OPERATIONS.md).
   */
  trustProxy: ((): string[] | false => {
    const raw = (process.env.TRUST_PROXY?.trim() || 'loopback,uniquelocal').trim()
    if (raw === 'false' || raw === '0') return false
    return raw.split(',').map((s) => s.trim()).filter(Boolean)
  })(),
  /** IPs/CIDRs exempt from banning (comma-separated), e.g. 203.0.113.7,10.0.0.0/8 */
  allowlistIps: (process.env.ALLOWLIST_IPS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  /**
   * Days the change feed (changes_since, docs/adr/0932-*) keeps its log. Older rows are deleted by
   * housekeeping; an agent whose cursor is older gets resync_required. Default 30.
   */
  changeFeedRetentionDays: posNum(process.env.CHANGE_FEED_RETENTION_DAYS, 30),
  /** Old and new values of database cells, for the history and undo of rows (docs/adr/2820-*). */
  rowHistoryRetentionDays: posNum(process.env.ROW_HISTORY_RETENTION_DAYS, 90),
}

/** Whether mail can be sent. A live binding: importers see it change when the admin screen sets mail up. */
export let mailEnabled = !!(env.smtp.host && env.mailFrom)

/** Puts the services of the admin screen into use (settings/store.ts). */
export function useServiceEnv(e: Env): void {
  Object.assign(env, readServiceEnv(e))
  mailEnabled = !!(env.smtp.host && env.mailFrom)
}

/** UPDATE_MODE and UPDATE_CHECK, which the admin screen may set too (readScreenEnv). */
export function readUpdateEnv(e: Env) {
  return {
    mode: (e.UPDATE_MODE?.trim().toLowerCase() === 'force' ? 'force' : 'prompt') as 'prompt' | 'force',
    check: e.UPDATE_CHECK?.trim().toLowerCase() === 'github' ? ('github' as const) : null,
  }
}

/**
 * Client update policy and optional release check (docs/adr/0991-*, 0994-*).
 * - UPDATE_MODE: 'prompt' (default) shows a "new version" banner when a tab runs an older build;
 *   'force' reloads the tab by itself once its collaborative edits are synced.
 * - UPDATE_CHECK: 'github' lets the server compare its version with the latest GitHub release
 *   (shown to admins only). Off by default; nothing about the instance is sent.
 * - UPDATE_CHECK_REPO: owner/name of the repository to compare against.
 * - INKLING_BUILD: build id fallback when WEB_DIST has no build.json (web served elsewhere).
 */
export const updateEnv = {
  ...readUpdateEnv(process.env),
  checkRepo: process.env.UPDATE_CHECK_REPO?.trim() || 'PROVE1352/inkling',
  buildOverride: process.env.INKLING_BUILD?.trim() || null,
}
