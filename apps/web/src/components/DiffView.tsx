import { Fragment, useMemo, useState } from 'react'
import type { DiffOpDTO } from '@inkling/shared'
import { changeBlocks, countChanges, diffBlocks, foldBlocks, textBlocks, type Block, type CellDiff, type LineBlock, type Piece, type State, type TableBlock } from '../lib/diff'
import { useT } from '../i18n'
import { CheckIcon } from './Icons'
import { openImageViewer } from './imageViewer/openImageViewer'

// What changed between two texts, as a person reads them (docs/adr/2955-*); shared by the version history, the
// activity screen and suggestions. Only the words, cells and pictures that changed are coloured, and long
// unchanged stretches are folded. With no edit script (too large) both texts stand side by side.
export function DiffView({
  ops,
  large,
  before,
  after,
}: {
  ops: DiffOpDTO[] | null
  large?: boolean
  before?: string | null
  after?: string | null
}) {
  const t = useT()
  const blocks = useMemo(() => (ops ? diffBlocks(ops) : null), [ops])

  if (!blocks) {
    const hasTexts = (before ?? null) !== null || (after ?? null) !== null
    return (
      <div className="flex flex-col gap-3">
        {large !== false && <p className="text-xs text-sub">{t('diff.large')}</p>}
        {hasTexts && (
          <div className="grid gap-3 md:grid-cols-2">
            <SideText label={t('diff.before')} text={before ?? null} tone="del" />
            <SideText label={t('diff.after')} text={after ?? null} tone="add" />
          </div>
        )}
      </div>
    )
  }

  if (blocks.every((b) => b.t === '=')) return <p className="text-xs text-sub">{t(ops!.every((o) => o.t === '=') ? 'diff.same' : 'diff.onlySpace')}</p>
  return <Changes blocks={blocks} />
}

function Changes({ blocks }: { blocks: Block[] }) {
  const t = useT()
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set())
  const n = countChanges(blocks)
  return (
    <div data-testid="diff-view">
      <p className="mb-3 flex flex-wrap gap-1.5 text-xs font-medium" data-testid="diff-summary">
        {n.changed > 0 && <span className="rounded-full bg-active px-2 py-0.5 text-ink">{t('diff.nChanged', { n: n.changed })}</span>}
        {n.added > 0 && <span className={`rounded-full px-2 py-0.5 ${ADD}`}>{t('diff.nAdded', { n: n.added })}</span>}
        {n.removed > 0 && <span className={`rounded-full px-2 py-0.5 ${DEL}`}>{t('diff.nRemoved', { n: n.removed })}</span>}
      </p>
      <div className="flex flex-col gap-1.5 text-sm leading-relaxed text-ink">
        {foldBlocks(blocks).map((v, i) =>
          v.b !== 'skip' ? (
            <BlockView key={i} block={v} />
          ) : open.has(i) ? (
            <Fragment key={i}>
              {v.blocks.map((b, k) => (
                <BlockView key={k} block={b} />
              ))}
            </Fragment>
          ) : (
            <button
              key={i}
              type="button"
              onClick={() => setOpen((s) => new Set(s).add(i))}
              className="nd-tap w-fit rounded-md px-2 py-0.5 text-xs text-sub hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
              data-testid="diff-fold"
            >
              {t('diff.unchanged', { n: v.blocks.length })}
            </button>
          ),
        )}
      </div>
    </div>
  )
}

/** One change by its two texts, as it reads on the page. What changes nothing that is seen (a list written with other signs) is shown as it is written. */
export function ChangeView({ before, after }: { before: string; after: string }) {
  const blocks = useMemo(() => changeBlocks(before, after), [before, after])
  if (!blocks)
    return (
      <div className="font-mono text-xs leading-relaxed" data-testid="change-raw">
        {[before, after].map((s, i) => s && <div key={i} className={`whitespace-pre-wrap rounded-md px-2 py-0.5 [overflow-wrap:anywhere] ${i ? LINE['+'] : LINE['-']}`}>{s}</div>)}
      </div>
    )
  return (
    <div className="flex flex-col gap-1.5 text-sm leading-relaxed text-ink" data-testid="change-view">
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} />
      ))}
    </div>
  )
}

/** One text as it reads on the page, without colours. */
export function MarkdownText({ text, className = '' }: { text: string; className?: string }) {
  const blocks = useMemo(() => textBlocks(text), [text])
  return (
    <div className={`flex flex-col gap-1.5 text-sm leading-relaxed text-ink ${className}`} data-testid="markdown-text">
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} still />
      ))}
    </div>
  )
}

const ADD = 'bg-emerald-500/20 text-emerald-900 dark:text-emerald-200'
const DEL = 'bg-red-500/15 text-red-800 dark:text-red-300'
const LINE: Record<State, string> = { '=': '', '~': '', '+': 'bg-emerald-500/12', '-': 'bg-red-500/10' }

function BlockView({ block, still }: { block: Block; still?: boolean }) {
  const t = useT()
  if (block.b === 'table') return <TableView table={block} still={still} />
  if (block.b === 'layout')
    return (
      <p className={`w-fit rounded-md px-2 py-0.5 text-xs ${block.t === '+' ? ADD : block.t === '-' ? DEL : 'bg-hover text-sub'}`}>
        {t(block.t === '+' ? 'diff.columnsAdded' : block.t === '-' ? 'diff.columnsRemoved' : 'diff.columnsResized')}
      </p>
    )
  return <LineView line={block} still={still} />
}

function LineView({ line, still }: { line: LineBlock; still?: boolean }) {
  const t = useT()
  const { kind, level = 0, t: state } = line
  const text =
    kind === 'h' ? `font-semibold ${level === 1 ? 'text-lg' : level === 2 ? 'text-base' : ''}` : kind === 'code' ? 'font-mono text-xs whitespace-pre-wrap' : kind === 'quote' ? 'pl-3 text-sub' : ''
  return (
    <div
      className={`flex min-w-0 gap-2 rounded-md px-2 py-0.5 ${LINE[state]} ${state === '=' && !still ? 'opacity-60' : ''} ${text}`}
      style={kind === 'li' && level ? { paddingLeft: `${0.5 + level * 1.25}rem` } : undefined}
      data-diff={state}
    >
      {(state === '+' || state === '-') && <span className="sr-only">{t(state === '-' ? 'diff.removedLine' : 'diff.addedLine')}</span>}
      {kind === 'hr' ? (
        <hr className="my-2 w-full border-line" />
      ) : (
        <>
          {kind === 'li' && <span className="shrink-0 text-sub">{line.checked === undefined ? line.marker : <Box checked={line.checked} />}</span>}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <Pieces pieces={line.pieces} whole={state !== '~'} />
          </span>
        </>
      )}
    </div>
  )
}

function Box({ checked }: { checked: boolean }) {
  return <span className="mt-1 flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-current">{checked && <CheckIcon size={11} />}</span>
}

function TableView({ table, still }: { table: TableBlock; still?: boolean }) {
  const t = useT()
  const cell = (c: CellDiff, row: State, i: number, head?: boolean) => {
    const Tag = head ? 'th' : 'td'
    const quiet = !still && c.t === '=' && (row === '~' || head)
    return (
      <Tag
        key={i}
        className={`min-w-20 max-w-80 border border-line px-2 py-1.5 text-left align-top [overflow-wrap:anywhere] ${head ? 'bg-hover font-medium' : ''} ${
          c.t === '~' ? 'bg-amber-500/10' : LINE[c.t]
        } ${quiet ? 'text-sub' : ''}`}
        data-diff={c.t}
      >
        {/* what did not change is there to find the row by */}
        <span className={quiet && !head ? 'line-clamp-2' : undefined}>
          <Pieces pieces={c.pieces} whole={c.t !== '~'} />
        </span>
      </Tag>
    )
  }
  return (
    <div className="nd-scroll max-w-full overflow-x-auto">
      <table className="w-max min-w-full max-w-none border-collapse text-[0.8125rem] leading-normal" data-testid="diff-table">
        <thead>
          <tr>{table.head.map((c, i) => cell(c, table.t, i, true))}</tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) =>
            r.t === 'skip' ? (
              <tr key={i}>
                <td colSpan={table.head.length} className="border border-line px-2 py-1 text-xs text-sub">
                  {t('diff.sameRows', { n: r.count })}
                </td>
              </tr>
            ) : (
              <tr key={i} data-diff={r.t}>
                {r.cells.map((c, k) => cell(c, r.t, k))}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  )
}

/** `whole`: the line or cell carries the colour itself, its words need none. */
function Pieces({ pieces, whole }: { pieces: Piece[]; whole: boolean }) {
  if (!pieces.length) return <>{' '}</>
  return (
    <>
      {pieces.map((p, i) => {
        if (p.k === 'br') return <br key={i} />
        if (p.k === 'img') return <Picture key={i} piece={p} />
        // an address says something only where it is new, gone, or another one than before
        if (p.k === 'url') return p.t === '=' ? null : <Marked key={i} piece={{ ...p, s: ` (${p.s})` }} whole={whole} small />
        return <Marked key={i} piece={p} whole={whole} />
      })}
    </>
  )
}

const STYLE = { b: 'font-semibold', i: 'italic', s: 'line-through', code: 'rounded bg-hover px-1 font-mono text-[0.9em]' }

function Marked({ piece, whole, small }: { piece: Piece; whole: boolean; small?: boolean }) {
  const look = `${piece.style ? STYLE[piece.style] : ''} ${small ? 'text-xs' : ''}`
  if (whole || piece.t === '=') return <span className={look}>{piece.s}</span>
  return piece.t === '-' ? <del className={`rounded-sm px-0.5 ${DEL} ${look}`}>{piece.s}</del> : <ins className={`rounded-sm px-0.5 no-underline ${ADD} ${look}`}>{piece.s}</ins>
}

const OWN_FILE = /^\/files\/[0-9a-f-]{36}$/i
function ownFile(url: string): string | null {
  const path = url.startsWith(`${location.origin}/`) ? url.slice(location.origin.length) : url
  return OWN_FILE.test(path) ? path : null
}

/** A small picture. One from another site is only named: a suggestion must not load anything before it is accepted. */
function Picture({ piece }: { piece: Piece }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const src = ownFile(piece.url ?? '')
  const name = piece.s || t('diff.picture')
  const frame = piece.t === '+' ? 'ring-2 ring-emerald-500/70' : piece.t === '-' ? 'opacity-60 ring-2 ring-red-500/70' : ''
  const said = piece.t === '-' ? `${t('diff.removedLine')}: ${name}` : piece.t === '+' ? `${t('diff.addedLine')}: ${name}` : name
  if (!src || failed)
    return (
      <span className={`inline-block max-w-full truncate rounded bg-hover px-1.5 align-bottom text-xs ${frame}`} title={said}>
        {t('diff.picture')}: {src ? name : piece.url}
      </span>
    )
  return (
    <button
      type="button"
      onClick={() => openImageViewer([{ src, title: name }], 0)}
      title={said}
      aria-label={said}
      className={`m-0.5 inline-block overflow-hidden rounded-md align-top ${frame}`}
      data-testid="diff-picture"
      data-diff={piece.t}
    >
      <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="h-20 max-w-40 bg-hover object-cover" />
    </button>
  )
}

function SideText({ label, text, tone }: { label: string; text: string | null; tone: 'del' | 'add' }) {
  const t = useT()
  return (
    <div className="min-w-0">
      <div className="mb-1 text-xs font-medium text-sub">{label}</div>
      <div className={`max-h-80 overflow-auto rounded-md px-1 py-2 ${tone === 'del' ? 'bg-red-500/5' : 'bg-emerald-500/5'}`}>
        {text ? <MarkdownText text={text} /> : <p className="px-2 text-xs text-sub">{t('diff.empty')}</p>}
      </div>
    </div>
  )
}
