import * as Y from 'yjs'
import { hocuspocus } from '../collab'
import type { DocGate } from '../docWriteGate'
import { wholeWordPattern } from '../routes/agentSearchText'
import { gatedTransact } from './docWrite'

/**
 * Turns the first place where a document writes another page's title into a wiki link (docs/adr/2633-*).
 * Only the link mark of the characters that are already there is set (Y.XmlText.format): no text is
 * replaced, so the words keep their other marks, and someone typing in the same paragraph is not
 * disturbed. Text inside code and text that is already a link are passed over.
 */

interface Place {
  text: Y.XmlText
  index: number
  length: number
}

type Op = { insert: unknown; attributes?: Record<string, unknown> }

/** Text of a node with everything that cannot become a link (links, code, embeds) as breaks, same offsets. */
function linkableText(t: Y.XmlText): string {
  return (t.toDelta() as Op[])
    .map((op) => {
      if (typeof op.insert !== 'string') return '\n'
      return op.attributes?.link || op.attributes?.code ? '\n'.repeat(op.insert.length) : op.insert
    })
    .join('')
}

function* textNodes(node: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlText> {
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) yield child
    else if (child instanceof Y.XmlElement && child.nodeName !== 'codeBlock') yield* textNodes(child)
  }
}

/** The first place one of `names` stands: as a whole word (a Korean particle may follow), else anywhere. */
export function findMention(fragment: Y.XmlFragment, names: string[]): Place | null {
  const texts = [...textNodes(fragment)].map((text) => ({ text, plain: linkableText(text) }))
  for (const whole of [true, false]) {
    for (const name of names) {
      const re = whole ? new RegExp(wholeWordPattern(name), 'iu') : null
      for (const { text, plain } of texts) {
        // lower case of the same length only (İ grows), so that the offset stays an offset into the text
        const lower = plain.toLowerCase()
        const index = re ? (re.exec(plain)?.index ?? -1) : lower.length === plain.length ? lower.indexOf(name.toLowerCase()) : plain.indexOf(name)
        if (index >= 0) return { text, index, length: name.length }
      }
    }
  }
  return null
}

/** Returns false (and changes nothing) when no name stands in linkable text. */
export async function linkMentionInDoc(pageId: string, names: string[], href: string, gate: DocGate): Promise<boolean> {
  const conn = await hocuspocus.openDirectConnection(pageId)
  let done = false
  try {
    if (!conn.document) throw new Error('Could not open the document')
    await gatedTransact(
      conn,
      (doc) => {
        const place = findMention(doc.getXmlFragment('document'), names)
        if (!place) return
        place.text.format(place.index, place.length, { link: { href } })
        done = true
      },
      gate,
    )
  } finally {
    await conn.disconnect()
  }
  return done
}
