import { z } from 'zod'
import type { PageTargetDTO } from './embeds'

/** Incoming webhooks (docs/adr/2603-*) and Discord channel → page links (docs/adr/2604-*). Owners only, browser only. */

/** `via` of what a Discord channel wrote. Reserved for OAuth clients, not an agent (agentVia.ts). */
export const DISCORD_VIA = 'Discord'
/** `via` prefix of what an incoming webhook wrote: "webhook: <name>". Reserved the same way. */
export const INCOMING_VIA_PREFIX = 'webhook: '
export function isIncomingVia(via: string | null | undefined): boolean {
  return via === DISCORD_VIA || !!via?.startsWith(INCOMING_VIA_PREFIX)
}

export const INCOMING_HOOKS_MAX_PER_WORKSPACE = 20
export const DISCORD_LINKS_MAX_PER_WORKSPACE = 20
/** Markdown accepted per incoming request. */
export const INCOMING_MAX_CHARS = 20_000

const target = { pageId: z.uuid(), blockId: z.string().min(1).max(64).nullable().default(null) }
const placement = { position: z.enum(['bottom', 'top']).default('bottom'), showMeta: z.boolean().default(true) }

/** POST /api/workspaces/:id/incoming-hooks */
export const incomingHookCreateSchema = z.object({ name: z.string().trim().min(1).max(60), ...target, ...placement })
/** PATCH /api/incoming-hooks/:id */
export const incomingHookPatchSchema = z
  .object({ name: z.string().trim().min(1).max(60), pageId: z.uuid(), blockId: z.string().min(1).max(64).nullable(), position: z.enum(['bottom', 'top']), showMeta: z.boolean(), enabled: z.boolean() })
  .partial()

export interface IncomingHookDTO {
  id: string
  name: string
  tokenHint: string
  target: PageTargetDTO
  position: 'bottom' | 'top'
  showMeta: boolean
  enabled: boolean
  lastUsedAt: string | null
  lastError: string | null
  createdAt: string
}
/** Create and POST /api/incoming-hooks/:id/token (rotation): the full URL, returned once. */
export interface IncomingHookSecretDTO {
  hook: IncomingHookDTO
  url: string
}

/** PUT /api/workspaces/:id/discord. The token is required the first time; afterwards an absent one is kept. */
export const discordSettingsSchema = z.object({ botToken: z.string().trim().min(50).max(120).regex(/^[A-Za-z0-9._-]+$/).optional(), enabled: z.boolean().default(true) })

export interface DiscordIntegrationDTO {
  botName: string | null
  botTokenHint: string
  enabled: boolean
  blockedReason: string | null
  lastError: string | null
  /** Link that adds the bot to a Discord server with read access. */
  inviteUrl: string
}
/** GET /api/workspaces/:id/discord/channels: text channels the bot can see. */
export interface DiscordChannelDTO {
  id: string
  name: string
  guildId: string
  guildName: string
}
/** POST /api/workspaces/:id/discord/links */
export const discordLinkCreateSchema = z.object({ channelId: z.string().regex(/^\d{15,25}$/), ...target, ...placement })
/** PATCH /api/discord/links/:id */
export const discordLinkPatchSchema = z
  .object({ pageId: z.uuid(), blockId: z.string().min(1).max(64).nullable(), position: z.enum(['bottom', 'top']), showMeta: z.boolean(), enabled: z.boolean() })
  .partial()

export interface DiscordLinkDTO {
  id: string
  channelId: string
  channelName: string | null
  target: PageTargetDTO
  position: 'bottom' | 'top'
  showMeta: boolean
  enabled: boolean
  lastSyncedAt: string | null
  lastError: string | null
  createdAt: string
}
/** GET /api/workspaces/:id/discord */
export interface DiscordSettingsResponse {
  integration: DiscordIntegrationDTO | null
  links: DiscordLinkDTO[]
}
