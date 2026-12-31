import { useId } from 'react'
import { useT } from '../../i18n'
import { AUTH_LINK } from '../auth/AuthScreen'
import { Notice } from '../ui/Notice'
import { Markdown } from './LegalMarkdown'
import { DOC_PATH, type Legal } from './legalApi'

/**
 * The notice and the tick boxes of LEGAL_DIR's signup.json, shared by the sign-up form and the
 * consent screen (docs/adr/2519-*). Nothing is ticked in advance and there is no "agree to all":
 * each item is agreed to on its own. Every box has its own label; required ones say so in words, and
 * a missing required item is named in text (not only by colour). With no items (signup.json
 * `items: []`, docs/adr/2553-*) only the notice is drawn, and nothing at all without one.
 */
export function ConsentItems({
  legal,
  checked,
  onToggle,
  missingText,
}: {
  legal: Legal
  checked: ReadonlySet<string>
  onToggle: (id: string, on: boolean) => void
  /** Shown under the list while a required item is not ticked. */
  missingText: string
}) {
  const t = useT()
  const base = useId()
  const missing = legal.items.filter((i) => i.required && !checked.has(i.id))
  if (legal.items.length === 0 && !legal.notice) return null
  return (
    <div className="flex flex-col gap-3 break-keep" data-testid="legal-consent">
      {legal.notice && (
        <Notice tone="warn">
          <span className="font-medium">{legal.notice}</span>
        </Notice>
      )}
      {legal.items.length > 0 && (
        <fieldset className="flex min-w-0 flex-col gap-1.5">
          <legend className="mb-1 text-xs font-medium text-sub">{t('legal.itemsLegend')}</legend>
          {legal.items.map((item) => {
            const id = `${base}-${item.id}`
            const descId = item.details ? `${id}-details` : undefined
            return (
              <div key={item.id} className="flex min-w-0 flex-col gap-1">
                {/* the box is inside the label, so the whole line is pressed */}
                <label className="flex cursor-pointer items-start gap-2 pointer-coarse:min-h-11">
                  <input
                    id={id}
                    type="checkbox"
                    checked={checked.has(item.id)}
                    onChange={(e) => onToggle(item.id, e.target.checked)}
                    aria-required={item.required || undefined}
                    aria-describedby={descId}
                    className="mt-0.5 size-4! shrink-0 pointer-coarse:mt-3.5"
                    data-consent-item={item.id}
                  />
                  <span className="min-w-0 flex-1 text-sm leading-5 text-ink pointer-coarse:py-3">
                    <span className={`mr-1.5 rounded-sm bg-hover px-1.5 py-0.5 text-xs font-medium ${item.required ? 'text-ink' : 'text-sub'}`}>
                      {item.required ? t('legal.required') : t('legal.optional')}
                    </span>
                    {item.label}
                  </span>
                </label>
                {(item.doc || item.details) && (
                  <div className="ml-6 flex min-w-0 flex-col gap-1">
                    {item.doc && (
                      <a href={DOC_PATH[item.doc]} target="_blank" rel="noopener" className={`self-start text-xs ${AUTH_LINK}`}>
                        {t('legal.readFull', { doc: t(item.doc === 'terms' ? 'legal.terms' : 'legal.privacy') })}
                      </a>
                    )}
                    {item.details && (
                      <details id={descId} className="min-w-0 text-xs">
                        <summary className="cursor-pointer select-none text-sub hover:text-ink pointer-coarse:py-3.5">{t('legal.details')}</summary>
                        <div className="mt-2">
                          <Markdown source={item.details} compact />
                        </div>
                      </details>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </fieldset>
      )}
      {missing.length > 0 && (
        <p className="text-xs text-sub" aria-live="polite" data-testid="legal-missing">
          {missingText}
        </p>
      )}
    </div>
  )
}
