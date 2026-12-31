import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateCommentResult, QuestionSettingsDTO } from '@inkling/shared'
import { api, qk } from './api'

// Questions of agents (docs/adr/3070-* .. 3074-*).

const qkQuestions = { settings: ['connections', 'questions'] as const }

/** Picks an option: the server posts it as a reply in the thread. */
export function usePickAnswer(pageId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ threadId, blockId, option, text }: { threadId: string; blockId: string; option: number; text: string }) =>
      api<CreateCommentResult>(`/api/pages/${pageId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ threadId, blockId, choice: option, body: text }),
      }).then((r) => r.comment),
    // also after a refusal: someone else answered, and the thread says what
    onSettled: () => {
      for (const queryKey of [qk.comments(pageId), qk.notifications, ['threads']]) qc.invalidateQueries({ queryKey })
    },
  })
}

/** Which of my connections may not ask me. */
export function useQuestionSettings() {
  return useQuery({ queryKey: qkQuestions.settings, queryFn: () => api<QuestionSettingsDTO>('/api/connections/questions') })
}

export function useSetQuestions() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { connection: string; on: boolean }) => api<QuestionSettingsDTO>('/api/connections/questions', { method: 'PUT', body: JSON.stringify(v) }),
    onSuccess: (r) => qc.setQueryData(qkQuestions.settings, r),
  })
}
