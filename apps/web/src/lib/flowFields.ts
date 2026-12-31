import type { CollectionField } from '@inkling/shared'
import { comesAfterField, doneSelect } from '@inkling/shared'
import type { t as translate } from '../i18n'

const newId = () => crypto.randomUUID().slice(0, 8)

/** The properties of a database with what a flow needs added (docs/adr/3172-*): the order, and a status that says when a row is done. */
export function flowFields(fields: CollectionField[], collectionId: string, t: typeof translate): CollectionField[] {
  const out = [...fields]
  const free = (name: string) => {
    let n = name
    for (let i = 2; out.some((f) => f.name === n); i++) n = `${name} ${i}`
    return n
  }
  if (!doneSelect(out))
    out.push({
      id: newId(),
      name: free(t('flow.statusName')),
      type: 'select',
      // these ids say what the options mean, whatever they are called later (agentBoard.ts)
      options: [
        { id: 'todo', name: t('teamRuns.todo'), color: 'gray' },
        { id: 'doing', name: t('teamRuns.doing'), color: 'blue' },
        { id: 'blocked', name: t('teamRuns.blocked'), color: 'red' },
        { id: 'review', name: t('teamRuns.review'), color: 'yellow' },
        { id: 'done', name: t('teamRuns.done'), color: 'green' },
      ],
    })
  if (!comesAfterField(out, collectionId)) out.push({ id: newId(), name: free(t('flow.fieldName')), type: 'relation', relation: { targetPageId: collectionId, comesAfter: true } })
  return out
}
