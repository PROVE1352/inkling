import type { AiAccessRequestDTO } from '@inkling/shared'

/** Who cannot answer a request gets no notice, no mark and no number for it. */
export function toAnswer(requests: AiAccessRequestDTO[] | undefined, pageId?: string): AiAccessRequestDTO[] {
  return (requests ?? []).filter((r) => r.canDecide && (pageId === undefined || r.pageId === pageId))
}
