import { useState } from 'react'
import { useIcalStatus, useIssueIcal, useRevokeIcal } from '../lib/collectionApi'
import { askConfirm } from '../lib/confirm'
import { fmtDate, fmtDateTime, t } from '../i18n'
import { Group, Row } from './SettingsRows'
import { Button } from './ui/Button'
import { Input } from './ui/Field'

// UI strings — getters so each read follows the current language.
const T = {
  get title() { return t('ical.title') },
  get desc() { return t('ical.desc') },
  get create() { return t('ical.create') },
  get regenerate() { return t('ical.regenerate') },
  get revoke() { return t('ical.revoke') },
  get copy() { return t('common.copy') },
  get copied() { return t('common.copied') },
  get shownOnce() { return t('ical.shownOnce') },
  active: (d: string) => t('ical.active', { date: d }),
  lastUsed: (d: string) => t('ical.lastUsed', { date: d }),
  get inactive() { return t('ical.inactive') },
  get confirmRegenerate() { return t('ical.confirmRegenerate') },
}

/** Settings › Connections: issue / regenerate / revoke the personal iCal feed URL. */
export function IcalSettings() {
  const status = useIcalStatus()
  const issue = useIssueIcal()
  const revoke = useRevokeIcal()
  const [url, setUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const s = status.data

  const doIssue = async () => {
    if (s?.active && !(await askConfirm(T.confirmRegenerate, T.regenerate))) return
    issue.mutate(undefined, { onSuccess: (r) => setUrl(r.url) })
  }
  const copy = async () => {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // clipboard blocked — the input is selectable
    }
  }

  return (
    <Group title={T.title}>
      <Row
        title={s?.active && s.createdAt ? T.active(fmtDate(s.createdAt)) + (s.lastUsedAt ? T.lastUsed(fmtDateTime(s.lastUsedAt)) : '') : T.inactive}
        desc={t('ical.shortDesc')}
        help={T.desc}
        stack={!!s?.active}
      >
        {s?.active && (
          <Button size="sm" variant="danger" busy={revoke.isPending} onClick={() => revoke.mutate(undefined, { onSuccess: () => setUrl(null) })}>
            {T.revoke}
          </Button>
        )}
        <Button size="sm" busy={issue.isPending} onClick={() => void doIssue()}>
          {s?.active ? T.regenerate : T.create}
        </Button>
      </Row>
      {url && (
        <div className="flex flex-col gap-1.5 px-4 pb-3 pt-1">
          <div className="flex items-center gap-2">
            <Input readOnly value={url} aria-label={T.title} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
            <Button variant="primary" onClick={() => void copy()}>
              {copied ? T.copied : T.copy}
            </Button>
          </div>
          <p className="text-xs text-sub">{T.shownOnce}</p>
        </div>
      )}
    </Group>
  )
}
