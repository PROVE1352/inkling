import { useState, type ReactNode } from 'react'
import type { ServerSettingDTO, ServerSettingsDTO, SettingService } from '@inkling/shared'
import { useMe } from '../../../api'
import { fmtNumber, useT, type TKey } from '../../../i18n'
import { CheckIcon, LockIcon } from '../../Icons'
import { Group, Row, Toggle } from '../../SettingsRows'
import { Spinner } from '../../Spinner'
import { Button } from '../../ui/Button'
import { Field, Input, Segmented } from '../../ui/Field'
import { errMsg } from '../adminParts'
import { CHANGED, Num, OnOff, SettingRow, Text, Trouble, useValue } from './parts'
import { dropDraft, setDraft, useDrafts, useServerUsage, useTried, useTryOut } from './store'
import { settingLabel } from './words'

// What the server reaches out with (docs/adr/3214-*): the values, a test of exactly what stands there, and the switch that
// waits for it. Saving is the bar at the foot of the window, as everywhere.

type Data = ServerSettingsDTO
const find = (d: Data, name: string) => d.settings.find((s) => s.name === name)!

/** Notion has no switch: a token that worked, saved, is all. */
function ServiceSwitch({ d, id, desc }: { d: Data; id: Exclude<SettingService, 'notion'>; desc: string }) {
  const t = useT()
  const service = d.services.find((s) => s.id === id)!
  const s = find(d, `${id}.on`)
  const { value } = useValue(s)
  const { ready } = useTried(service, d.settings)
  if (s.lockedBy) return <SettingRow s={s}>{null}</SettingRow>
  const on = value === '1'
  return (
    <SettingRow s={s} sub={ready || service.on ? desc : t(`serverSettings.${id}.first`)} warn={on && !ready && t('serverSettings.testFirst')}>
      <Toggle checked={on} disabled={!on && !ready} label={settingLabel(s.name)} onChange={(v) => setDraft(s, v ? '1' : '0')} />
    </SettingRow>
  )
}

/** One value of the form, or its row with a lock when the file has the service. */
function Value({ s, hint, placeholder }: { s: ServerSettingDTO; hint?: string; placeholder?: string }) {
  const { bad } = useValue(s)
  return (
    <div className="min-w-0" data-row={settingLabel(s.name)} data-setting={s.name}>
      <Field label={settingLabel(s.name)} hint={hint}>
        <Text s={s} fill placeholder={placeholder} />
      </Field>
      <Trouble s={s} bad={bad} />
    </div>
  )
}

/** Goes in and never comes out: "stored", or a field to type a new one. Another address needs it typed again. */
function Secret({ d, s, optional }: { d: Data; s: ServerSettingDTO; optional?: boolean }) {
  const t = useT()
  const drafts = useDrafts()
  const draft = drafts[s.name]
  const [open, setOpen] = useState(false)
  const moved = (!!s.set || s.broken) && d.settings.some((o) => o.target && o.service === s.service && drafts[o.name])
  const label = settingLabel(s.name)
  /** There is one to take away, also when it cannot be opened: without its key that is the only way to another server. */
  const kept = s.set || s.broken
  const typing = !s.set || open || moved || draft?.value != null
  return (
    <div className="min-w-0" data-row={label} data-setting={s.name}>
      {draft && draft.value === null && kept ? (
        <Stored label={label} text={t('serverSettings.secretGone')}>
          <Button size="sm" onClick={() => dropDraft(s.name)}>{t('common.cancel')}</Button>
        </Stored>
      ) : typing ? (
        <Field label={label} hint={!d.canSeal ? t('serverSettings.needsKey') : moved && !draft ? t('serverSettings.secretAgain') : undefined}>
          <Input
            type="password"
            autoComplete="new-password"
            disabled={!d.canSeal}
            value={draft?.value ?? ''}
            style={draft ? CHANGED : undefined}
            onChange={(e) => (e.target.value ? setDraft(s, e.target.value) : dropDraft(s.name))}
          />
        </Field>
      ) : (
        <Stored label={label} text={t('serverSettings.secretStored')}>
          <Button size="sm" onClick={() => setOpen(true)}>{t('serverSettings.secretNew')}</Button>
          {optional && <Button size="sm" variant="quiet" onClick={() => setDraft(s, null)}>{t('serverSettings.secretRemove')}</Button>}
        </Stored>
      )}
      {s.broken && !draft && <p role="alert" className="mt-1.5 text-[0.8125rem] leading-normal text-red-600">{t('serverSettings.secretBroken')} {optional && <Button size="sm" onClick={() => setDraft(s, null)}>{t('serverSettings.secretRemove')}</Button>}</p>}
    </div>
  )
}
const Stored = ({ label, text, children }: { label: string; text: string; children: ReactNode }) => (
  <div className="flex min-w-0 flex-col gap-1.5">
    <span className="text-xs font-medium text-sub">{label}</span>
    <div className="flex min-h-[var(--nd-control-h)] flex-wrap items-center justify-between gap-2 text-sm text-ink">
      <span className="flex items-center gap-2"><LockIcon size={15} className="text-sub" />{text}</span>
      <span className="flex gap-1.5">{children}</span>
    </div>
  </div>
)

const Form = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-1 gap-4 px-4 py-2 sm:grid-cols-2">{children}</div>

/** The test: what it does, how the last one of these very values went, and its button. */
function TryOut({ d, id }: { d: Data; id: SettingService }) {
  const t = useT()
  const email = useMe().data?.email ?? ''
  const service = d.services.find((s) => s.id === id)!
  const { test } = useTried(service, d.settings)
  const tryOut = useTryOut(id, d.settings)
  const bad = useDrafts()
  const wrong = d.settings.some((s) => s.service === id && bad[s.name]?.bad)
  if (service.lockedBy === 'LOGIN_ID_MODE' || service.needs) return null

  const start = () => {
    // the provider's own page, in a tab of its own: what is typed here stays. Opened with the click, or it is blocked.
    const tab = id === 'oidc' ? window.open('about:blank', '_blank') : null
    tryOut.mutate(undefined, {
      onSuccess: ({ url }) => {
        if (tab && url) {
          tab.opener = null
          tab.location.href = url
        } else tab?.close()
      },
      onError: () => tab?.close(),
    })
  }
  const line = tryOut.error ? (
    <Bad>{errMsg(tryOut.error, t('serverSettings.testFailed'))}</Bad>
  ) : test?.state === 'failed' ? (
    <Bad>{t(`serverSettings.test.${test.detail}` as TKey)}</Bad>
  ) : test?.state === 'passed' ? (
    <span className="flex items-center gap-1.5">
      <CheckIcon size={14} className="shrink-0 text-emerald-600" />
      {test.detail === null ? t('serverSettings.passed') : t(`serverSettings.${id}.passed`, { detail: id === 'search' ? fmtNumber(Number(test.detail)) : test.detail })}
    </span>
  ) : test?.state === 'waiting' ? (
    <span className="flex items-center gap-1.5">
      <Spinner size={13} />
      {t(id === 'oidc' ? 'serverSettings.oidc.waiting' : 'serverSettings.mail.waiting', { detail: test.detail ?? '' })}
    </span>
  ) : (
    t(`serverSettings.${id}.test`, { email })
  )
  return (
    <div data-testid={`test-${id}`} data-state={tryOut.error ? 'error' : (test?.state ?? 'none')} aria-live="polite">
      <Row title={t(`serverSettings.${id}.testTitle`)} desc={line} stack>
        <Button size={test ? 'sm' : undefined} variant={test ? 'default' : 'primary'} className="max-sm:w-full" busy={tryOut.isPending} disabled={wrong} onClick={start}>
          {t(id === 'mail' ? (test ? 'serverSettings.mail.again' : 'serverSettings.mail.send') : test ? 'serverSettings.testAgain' : 'serverSettings.testRun')}
        </Button>
      </Row>
    </div>
  )
}
const Bad = ({ children }: { children: ReactNode }) => <span className="text-red-600">{children}</span>

const Needs = ({ d, id }: { d: Data; id: SettingService }) => {
  const t = useT()
  return d.services.find((s) => s.id === id)?.needs ? <p className="px-4 pb-2 text-[0.8125rem] leading-relaxed text-sub">{t('serverSettings.needsUrl')}</p> : null
}

/** The file has this service: its values with a lock, one under the other. */
function InFile({ d, id }: { d: Data; id: SettingService }) {
  if (d.services.find((s) => s.id === id)?.lockedBy === 'LOGIN_ID_MODE') return null
  return d.settings.filter((s) => s.service === id && !s.name.endsWith('.on')).map((s) => <SettingRow key={s.name} s={s}>{null}</SettingRow>)
}
const lockedOf = (d: Data, id: SettingService) => !!d.services.find((s) => s.id === id)?.lockedBy

function Port({ d }: { d: Data }) {
  const t = useT()
  const port = find(d, 'SMTP_PORT')
  const tls = find(d, 'SMTP_SECURE')
  const { value: n, bad } = useValue(port)
  const secure = useValue(tls).value === '1'
  const [own, setOwn] = useState(() => n !== null && n !== (secure ? '465' : '587'))
  const pick = (v: string) => {
    setOwn(v === 'own')
    if (v === 'own') return
    setDraft(tls, v === 'tls' ? '1' : '0')
    setDraft(port, null)
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-row={t('serverSettings.mail.port')} data-setting={port.name}>
      <span className="text-xs font-medium text-sub">{t('serverSettings.mail.port')}</span>
      <Segmented
        value={own ? 'own' : secure ? 'tls' : 'start'}
        label={t('serverSettings.mail.port')}
        onChange={pick}
        className="w-full [&>button]:flex-1"
        options={[{ value: 'start', label: 'STARTTLS 587' }, { value: 'tls', label: 'TLS 465' }, { value: 'own', label: t('serverSettings.mail.ownPort') }]}
      />
      {own && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-ink">
            <OnOff s={tls} />
            {settingLabel(tls.name)}
          </label>
          <Num s={port} />
        </div>
      )}
      <Trouble s={port} bad={bad} />
    </div>
  )
}

export function MailPart({ d }: { d: Data }) {
  const t = useT()
  const get = (name: string) => find(d, name)
  return (
    <>
      <Group>
        <ServiceSwitch d={d} id="mail" desc={t('serverSettings.mail.hint')} />
        <Needs d={d} id="mail" />
      </Group>
      {lockedOf(d, 'mail') ? (
        <Group title={t('serverSettings.mail.server')}>
          <InFile d={d} id="mail" />
        </Group>
      ) : (
        <Group title={t('serverSettings.mail.server')} note={d.canSeal ? t('serverSettings.secretNote') : undefined}>
          <Form>
            <Value s={get('SMTP_HOST')} placeholder="smtp.example.com" />
            <Port d={d} />
            <Value s={get('SMTP_USER')} />
            <Secret d={d} s={get('SMTP_PASS')} optional />
            <div className="sm:col-span-2">
              <Value s={get('MAIL_FROM')} placeholder="Inkling <no-reply@example.com>" />
            </div>
          </Form>
        </Group>
      )}
      <Group>
        <TryOut d={d} id="mail" />
      </Group>
    </>
  )
}

export function CompanySignIn({ d }: { d: Data }) {
  const t = useT()
  const get = (name: string) => find(d, name)
  const only = useServerUsage().data?.companyOnly ?? 0
  const off = useValue(get('oidc.on'))
  const locked = lockedOf(d, 'oidc')
  const auto = useValue(get('OIDC_AUTO_CREATE')).value === '1'
  const domains = useValue(get('OIDC_ALLOWED_DOMAINS')).value
  const name = useValue(get('OIDC_NAME')).value ?? 'SSO'
  return (
    <Group title={t('serverSettings.oidc.title')} desc={locked ? t('serverSettings.lockedHint') : undefined}>
      <ServiceSwitch d={d} id="oidc" desc={only > 0 ? t('serverSettings.oidc.only', { count: only }) : t('serverSettings.oidc.hint')} />
      {only > 0 && off.changed && off.value === '0' && <p role="alert" className="px-4 pb-2 text-[0.8125rem] leading-normal text-red-600">{t('serverSettings.oidc.offWarn', { count: only })}</p>}
      <Needs d={d} id="oidc" />
      {locked ? (
        <InFile d={d} id="oidc" />
      ) : (
        <Form>
          <div className="sm:col-span-2">
            <Value s={get('OIDC_ISSUER')} placeholder="https://accounts.google.com" hint={t('serverSettings.oidc.callback', { url: `${window.location.origin}/api/auth/oidc/callback` })} />
          </div>
          <Value s={get('OIDC_CLIENT_ID')} />
          <Secret d={d} s={get('OIDC_CLIENT_SECRET')} />
        </Form>
      )}
      <TryOut d={d} id="oidc" />
      <SettingRow s={get('OIDC_ALLOWED_DOMAINS')} sub={t('serverSettings.oidc.domainsHint')} wide warn={auto && !domains && t('serverSettings.oidc.anybody')}>
        <Text s={get('OIDC_ALLOWED_DOMAINS')} placeholder="example.com" />
      </SettingRow>
      <SettingRow s={get('OIDC_AUTO_CREATE')} sub={t('serverSettings.oidc.autoHint')}>
        <OnOff s={get('OIDC_AUTO_CREATE')} />
      </SettingRow>
      <SettingRow s={get('OIDC_LINK_EXISTING')} sub={t('serverSettings.oidc.linkHint')}>
        <OnOff s={get('OIDC_LINK_EXISTING')} />
      </SettingRow>
      <SettingRow s={get('OIDC_REQUIRE_MFA')} sub={t('serverSettings.oidc.mfaHint')}>
        <OnOff s={get('OIDC_REQUIRE_MFA')} />
      </SettingRow>
      <SettingRow s={get('OIDC_NAME')} sub={t('serverSettings.oidc.nameHint', { text: t('login.oidc', { name }) })} wide>
        <Text s={get('OIDC_NAME')} />
      </SettingRow>
    </Group>
  )
}

export function SearchAndNotion({ d }: { d: Data }) {
  const t = useT()
  const get = (name: string) => find(d, name)
  const notion = d.services.find((s) => s.id === 'notion')!
  return (
    <>
      <Group title={t('serverSettings.search.title')} desc={t('serverSettings.search.what')}>
        <ServiceSwitch d={d} id="search" desc={t('serverSettings.search.hint')} />
        {lockedOf(d, 'search') ? (
          <InFile d={d} id="search" />
        ) : (
          <Form>
            <div className="sm:col-span-2">
              <Value s={get('EMBEDDING_URL')} placeholder="http://host.docker.internal:11434/v1" hint={t('serverSettings.search.urlHint')} />
            </div>
            <Value s={get('EMBEDDING_MODEL')} placeholder="bge-m3" />
            <Secret d={d} s={get('EMBEDDING_API_KEY')} optional />
            <Value s={get('EMBEDDING_DIMENSIONS')} placeholder={t('serverSettings.byItself')} hint={t('serverSettings.search.dimsHint')} />
          </Form>
        )}
        <TryOut d={d} id="search" />
      </Group>
      <Group title={t('serverSettings.notion.title')} desc={t(notion.on ? 'serverSettings.notion.on' : 'serverSettings.notion.hint')}>
        {notion.lockedBy ? (
          <InFile d={d} id="notion" />
        ) : (
          <Form>
            <Secret d={d} s={get('NOTION_TOKEN')} optional />
          </Form>
        )}
        <TryOut d={d} id="notion" />
      </Group>
    </>
  )
}
