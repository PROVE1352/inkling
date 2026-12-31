import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { FileSettingDTO, ServerSettingDTO, ServerSettingsDTO, SettingSection } from '@inkling/shared'
import { DISABLED_FEATURE_NAMES, envLine } from '@inkling/shared'
import { api } from '../../../api'
import { fmtRelative, getLocale, useT, type TKey } from '../../../i18n'
import { Notice } from '../../ui/Notice'
import { Spinner } from '../../Spinner'
import { Group, Row, Select, Toggle } from '../../SettingsRows'
import { Choice } from '../../ui/Field'
import { Group as ListGroup } from '../../ui/Group'
import { errMsg } from '../adminParts'
import { Code, Env, Fold, Meter, Num, OnOff, Pick, SettingRow, Text, Trouble, useValue } from './parts'
import { openServerSetup } from '../../../onboarding/serverSetupEvent'
import { ExternalLinkIcon, RefreshIcon } from '../../Icons'
import { Button, buttonClass } from '../../ui/Button'
import { CompanySignIn, MailPart, SearchAndNotion } from './services'
import { SaveBar, useGoes } from './SaveBar'
import { setDraft, useServerSettings, useServerUsage, useSettingEffect } from './store'
import { bytes, choiceLabel, featureLabel, settingLabel } from './words'

// The parts of "Server settings" (docs/adr/3210-*). Nothing here counts until "Save" at the foot of the window.

type Get = (name: string) => ServerSettingDTO
const MB = 1048576

function General({ get }: { get: Get }) {
  const t = useT()
  const notice = get('INSTANCE_NOTICE')
  const { bad } = useValue(notice)
  return (
    <>
      <Group title={t('serverSettings.group.server')}>
        <SettingRow s={get('INSTANCE_LABEL')} sub={t('serverSettings.labelHint')} wide>
          <Text s={get('INSTANCE_LABEL')} />
        </SettingRow>
        <SettingRow s={get('INSTANCE_CONTACT')} sub={t('serverSettings.contactHint')} wide>
          <Text s={get('INSTANCE_CONTACT')} placeholder="help@example.com" />
        </SettingRow>
        <SettingRow s={get('DEFAULT_LOCALE')} sub={t('serverSettings.localeHint')} wide>
          <Pick s={get('DEFAULT_LOCALE')} none={t('serverSettings.locale.browser')} />
        </SettingRow>
      </Group>
      {notice.lockedBy ? (
        <Group>
          <SettingRow s={notice}>{null}</SettingRow>
        </Group>
      ) : (
        <Group title={settingLabel('INSTANCE_NOTICE')} note={t('serverSettings.noticeHint')}>
          <div className="px-4 pb-1 pt-1" data-setting={notice.name}>
            <Text s={notice} long />
            <Trouble s={notice} bad={bad} />
          </div>
        </Group>
      )}
      <Group>
        <Row title={t('serverSetup.title')} desc={t('serverSetup.hint')}>
          <Button size="sm" onClick={openServerSetup}>{t('serverSetup.again')}</Button>
        </Row>
      </Group>
      <p className="px-4 pt-6 text-[0.8125rem] leading-relaxed text-sub">{t('serverSettings.noAgents')}</p>
    </>
  )
}

function Signup({ get, d }: PartProps) {
  const t = useT()
  // mail that is turned on in the same save counts
  const mail = useValue(get('mail.on')).value === '1' || d.mailEnabled
  const usage = useServerUsage().data
  const how = get('SIGNUP_REQUIRE_KEY')
  const max = get('SIGNUP_MAX_USERS')
  const { value } = useValue(how)
  const cap = useValue(max)
  const users = usage?.users ?? null
  return (
    <>
      <Group title={settingLabel('SIGNUP_REQUIRE_KEY')}>
        {how.lockedBy ? (
          <SettingRow s={how}>{null}</SettingRow>
        ) : (
          <fieldset className="flex flex-col gap-0.5 px-2 pb-1" data-setting={how.name}>
            <legend className="sr-only">{settingLabel(how.name)}</legend>
            {(['1', '0'] as const).map((v) => (
              <Choice key={v} name="signup" value={v} checked={value === v} onChange={() => setDraft(how, v)} title={choiceLabel(how.name, v)} hint={t(v === '1' ? 'serverSettings.signup.keyHint' : 'serverSettings.signup.openHint')} />
            ))}
            <div className="px-2">
              <Trouble s={how} />
            </div>
          </fieldset>
        )}
        <SettingRow s={get('REQUIRE_EMAIL_VERIFICATION')} sub={t(mail ? 'serverSettings.verifyHint' : 'serverSettings.verifyNoMail')}>
          <OnOff s={get('REQUIRE_EMAIL_VERIFICATION')} disabled={!mail} />
        </SettingRow>
      </Group>
      <Group title={t('serverSettings.group.pace')}>
        <SettingRow
          s={max}
          sub={users !== null && t('serverSettings.usersNow', { count: users })}
          under={users !== null && cap.value && !cap.bad && <Meter ratio={users / Number(cap.value)} />}
          warn={cap.changed && users !== null && cap.value && Number(cap.value) <= users && t('serverSettings.usersFull')}
        >
          <Num s={max} />
        </SettingRow>
        <SettingRow s={get('SIGNUP_PER_HOUR')}>
          <Num s={get('SIGNUP_PER_HOUR')} />
        </SettingRow>
        <SettingRow s={get('SIGNUP_PER_IP_PER_DAY')} sub={t('serverSettings.perIpHint')}>
          <Num s={get('SIGNUP_PER_IP_PER_DAY')} />
        </SettingRow>
      </Group>
    </>
  )
}

function Login({ get, d }: PartProps) {
  const t = useT()
  const minutes = useValue(get('AUTH_GUARD_WINDOW_MINUTES')).value ?? ''
  const hours = useValue(get('AUTH_GUARD_BAN_MAX_HOURS')).value ?? ''
  return (
    <>
    <CompanySignIn d={d} />
    <Group title={t('serverSettings.group.guard')}>
      <SettingRow s={get('AUTH_GUARD_MAX_FAILURES')} sub={t('serverSettings.failuresHint', { minutes })}>
        <Num s={get('AUTH_GUARD_MAX_FAILURES')} />
      </SettingRow>
      <SettingRow s={get('AUTH_GUARD_WINDOW_MINUTES')} sub={t('serverSettings.windowHint')}>
        <Num s={get('AUTH_GUARD_WINDOW_MINUTES')} />
      </SettingRow>
      <SettingRow s={get('AUTH_GUARD_BAN_MINUTES')} sub={t('serverSettings.banHint', { hours })}>
        <Num s={get('AUTH_GUARD_BAN_MINUTES')} />
      </SettingRow>
      <SettingRow s={get('AUTH_GUARD_BAN_MAX_HOURS')}>
        <Num s={get('AUTH_GUARD_BAN_MAX_HOURS')} />
      </SettingRow>
      <SettingRow s={get('AUTH_GUARD_ACCOUNT_FAILURES')} sub={t('serverSettings.accountHint')}>
        <Num s={get('AUTH_GUARD_ACCOUNT_FAILURES')} />
      </SettingRow>
    </Group>
    </>
  )
}

/** A limit beside what is used of it. `used` is in the unit of the setting. */
function Limit({ s, now, used, over }: { s: ServerSettingDTO; now?: string | false | null; used?: number | null; over?: string }) {
  const { value, changed, bad } = useValue(s)
  const max = value === null || bad ? null : Number(value)
  return (
    <SettingRow s={s} sub={now} under={max !== null && used != null && <Meter ratio={used / max} />} warn={changed && over && max !== null && used != null && used >= max && over}>
      <Num s={s} />
    </SettingRow>
  )
}

function Limits({ get }: { get: Get }) {
  const t = useT()
  const u = useServerUsage().data
  const effect = useSettingEffect()
  const gone = useGoes()
  const trash = get('LIMIT_TRASH_DAYS')
  const restore = get('WORKSPACE_RESTORE_DAYS')
  const most = (top: { name: string } | null | undefined, amount: string) => !!top && t('serverSettings.mostUsed', { name: top.name, amount })
  return (
    <>
      <Group title={t('serverSettings.group.whole')}>
        <Limit s={get('LIMIT_INSTANCE_STORAGE_MB')} used={u?.storageBytes != null ? u.storageBytes / MB : null} now={u?.storageBytes != null && t('serverSettings.nowUsed', { amount: bytes(u.storageBytes) })} over={t('serverSettings.storageFull')} />
        <Limit s={get('LIMIT_FILE_MB')} now={u?.biggestFileBytes != null && t('serverSettings.biggestFile', { amount: bytes(u.biggestFileBytes) })} />
        <Limit s={get('LIMIT_WORKSPACES_TOTAL')} used={u?.workspaces} now={u?.workspaces != null && t('serverSettings.nowCount', { count: u.workspaces })} />
        <Limit s={get('LIMIT_WORKSPACES_PER_USER')} />
      </Group>
      <Group title={t('serverSettings.group.each')}>
        <Limit s={get('LIMIT_WORKSPACE_STORAGE_MB')} used={u?.topStorage ? u.topStorage.bytes / MB : null} now={u?.topStorage && most(u.topStorage, bytes(u.topStorage.bytes))} over={t('serverSettings.workspaceFull', { name: u?.topStorage?.name ?? '' })} />
        <Limit s={get('LIMIT_PAGES_PER_WORKSPACE')} used={u?.topPages?.count} now={u?.topPages && most(u.topPages, t('serverSettings.pages', { count: u.topPages.count }))} />
        <Limit s={get('LIMIT_MEMBERS_PER_WORKSPACE')} used={u?.topMembers?.count} now={u?.topMembers && most(u.topMembers, t('serverSettings.people', { count: u.topMembers.count }))} />
        <SettingRow s={get('LIMIT_VERSIONS_PER_PAGE')} sub={t('serverSettings.versionsHint')} warn={gone({ versions: effect?.versions })}>
          <Num s={get('LIMIT_VERSIONS_PER_PAGE')} />
        </SettingRow>
      </Group>
      <Group title={t('serverSettings.group.keep')}>
        <SettingRow s={trash} sub={<>{t('serverSettings.trashHint')} {u?.trash && t('serverSettings.trashNow', { count: u.trash.pages, amount: bytes(u.trash.bytes) })}</>} warn={gone({ trashPages: effect?.trashPages })}>
          <Num s={trash} />
        </SettingRow>
        <SettingRow s={restore} sub={<>{t('serverSettings.restoreHint')} {u?.deletedWorkspaces != null && t('serverSettings.nowCount', { count: u.deletedWorkspaces })}</>} warn={gone({ workspaces: effect?.workspaces })}>
          <Num s={restore} />
        </SettingRow>
      </Group>
    </>
  )
}

function Features({ get }: { get: Get }) {
  const t = useT()
  const s = get('DISABLED_FEATURES')
  const { value } = useValue(s)
  const off = new Set(value?.split(',').filter(Boolean))
  const turn = (name: string, on: boolean) => {
    const next = new Set(off)
    if (on) next.delete(name)
    else next.add(name)
    setDraft(s, [...next].sort().join(',') || null)
  }
  return (
    <>
      <Group title={settingLabel('DISABLED_FEATURES')} desc={s.lockedBy ? <Env>{s.lockedBy}</Env> : t('serverSettings.featuresHint')}>
        <div className="px-4">
          <Trouble s={s} />
        </div>
        {DISABLED_FEATURE_NAMES.map((name) => (
          <Row key={name} title={featureLabel(name)} desc={t(`serverSettings.feature.${name}.hint` as TKey)}>
            <Toggle checked={!off.has(name)} disabled={!!s.lockedBy} label={featureLabel(name)} onChange={(on) => turn(name, on)} />
          </Row>
        ))}
      </Group>
      <Group title={t('serverSettings.group.newcomers')}>
        <SettingRow s={get('ONBOARDING')} sub={t('serverSettings.onboardingHint')}>
          <OnOff s={get('ONBOARDING')} />
        </SettingRow>
      </Group>
    </>
  )
}

/** AGENT_UPLOAD_DAILY_MB: 0 is no budget, which a number alone would not say. */
function DailyBudget({ s }: { s: ServerSettingDTO }) {
  const t = useT()
  const { value } = useValue(s)
  const none = value === '0'
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      <Select value={none ? 'none' : 'some'} label={settingLabel(s.name)} onChange={(v) => setDraft(s, v === 'none' ? '0' : null)} options={[{ value: 'some', label: t('serverSettings.budget') }, { value: 'none', label: t('serverSettings.noLimit') }]} />
      {!none && <Num s={s} />}
    </span>
  )
}

function Links({ get, d }: PartProps) {
  const t = useT()
  return (
    <>
      <SearchAndNotion d={d} />
      <Group title={t('serverSettings.group.uploads')}>
        <SettingRow s={get('AGENT_UPLOADS')} sub={t('serverSettings.uploadsHint')} wide>
          <Pick s={get('AGENT_UPLOADS')} />
        </SettingRow>
        <SettingRow s={get('AGENT_UPLOAD_MAX_MB')} sub={t('serverSettings.uploadMaxHint')}>
          <Num s={get('AGENT_UPLOAD_MAX_MB')} />
        </SettingRow>
        <SettingRow s={get('AGENT_UPLOAD_DAILY_MB')} sub={t('serverSettings.uploadDailyHint')} wide>
          <DailyBudget s={get('AGENT_UPLOAD_DAILY_MB')} />
        </SettingRow>
      </Group>
      <Group title={t('serverSettings.group.unused')} desc={t('serverSettings.unusedHint')}>
        <SettingRow s={get('OAUTH_UNUSED_CLIENT_HOURS')}>
          <Num s={get('OAUTH_UNUSED_CLIENT_HOURS')} />
        </SettingRow>
        <SettingRow s={get('OAUTH_UNUSED_CLIENT_MAX')}>
          <Num s={get('OAUTH_UNUSED_CLIENT_MAX')} />
        </SettingRow>
      </Group>
    </>
  )
}

type Latest = { enabled: boolean; current: string; latest: { version: string; url: string } | null; updateAvailable: boolean; securityFix: boolean | null; notes: string[]; checkedAt: string | null }
const LATEST = ['admin', 'latest'] as const
export const useLatest = (enabled: boolean) => useQuery({ queryKey: LATEST, queryFn: () => api<Latest>('/api/version/latest'), enabled, staleTime: 10 * 60_000, retry: false })

/** What is new, what is in it, and the command. The app cannot update itself: it runs inside what is replaced. */
function NewVersion({ on }: { on: boolean }) {
  const t = useT()
  const qc = useQueryClient()
  const q = useLatest(on)
  const [busy, setBusy] = useState(false)
  if (!on) return null
  const v = q.data?.enabled ? q.data : undefined
  const again = async () => {
    setBusy(true)
    await api<Latest>('/api/version/latest?refresh=1').then((d) => qc.setQueryData(LATEST, d)).catch(() => {})
    setBusy(false)
  }
  const title = !v ? t('serverSettings.update.looking') : v.updateAvailable && v.latest ? t('serverSettings.update.out', { version: v.latest.version }) : v.latest ? t('serverSettings.update.newest') : t('serverSettings.update.noAnswer')
  const desc = v && [
    t('serverSettings.update.current', { version: v.current }),
    v.updateAvailable && v.securityFix !== null && t(v.securityFix ? 'serverSettings.update.security' : 'serverSettings.update.noSecurity'),
    v.checkedAt && t('adminStatus.checkedAt', { time: fmtRelative(Date.parse(v.checkedAt)) }),
  ].filter(Boolean).join('. ')
  return (
    <>
      <Group>
        <Row title={title} desc={desc}>
          <Button size="sm" variant="quiet" icon={<RefreshIcon size={13} />} busy={busy || q.isLoading} onClick={() => void again()}>{t('adminStatus.recheck')}</Button>
        </Row>
      </Group>
      {v?.updateAvailable && (
        <>
          <Group title={t('serverSettings.update.changes')}>
            {v.notes.length > 0 && (
              // release notes are written in English
              <ul lang="en" className="flex list-disc flex-col gap-1.5 py-1 pl-9 pr-4 text-sm leading-6 text-ink marker:text-sub">
                {v.notes.map((n) => <li key={n}>{n}</li>)}
              </ul>
            )}
            {v.latest?.url && (
              <div className="px-1.5 pb-1 pt-1">
                <a href={v.latest.url} target="_blank" rel="noopener noreferrer" className={buttonClass('quiet', 'sm')}>
                  <ExternalLinkIcon size={13} />
                  {t('serverSettings.update.all')}
                </a>
              </div>
            )}
          </Group>
          <Group title={t('serverSettings.update.how')}>
            <div className="flex flex-col gap-2 px-4 pb-3">
              <p className="text-[0.8125rem] leading-normal text-sub">{t('serverSettings.update.howHint')}</p>
              <Code>inkling update</Code>
              <p className="pt-1 text-[0.8125rem] leading-normal text-sub">
                {t('serverSettings.update.byHand')}{' '}
                <a href={`https://github.com/PROVE1352/inkling/blob/main/docs/OPERATIONS${getLocale() === 'ko' ? '.ko' : ''}.md`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{t('serverSettings.update.guide')}</a>
              </p>
            </div>
          </Group>
        </>
      )}
    </>
  )
}

function Update({ get }: PartProps) {
  const t = useT()
  return (
    <>
      <NewVersion on={get('UPDATE_CHECK').value === 'github'} />
      <Group title={t('serverSettings.update.notice')}>
        <SettingRow s={get('UPDATE_CHECK')} sub={t('serverSettings.checkHint')}>
          <OnOff s={get('UPDATE_CHECK')} />
        </SettingRow>
        <SettingRow s={get('UPDATE_MODE')} sub={t('serverSettings.modeHint')} wide>
          <Pick s={get('UPDATE_MODE')} />
        </SettingRow>
      </Group>
    </>
  )
}

type PartProps = { get: Get; d: ServerSettingsDTO }
const PARTS: Record<SettingSection, (p: PartProps) => ReactNode> = { general: General, signup: Signup, login: Login, mail: MailPart, limits: Limits, features: Features, links: Links, update: Update }

function Loaded({ children }: { children: (d: ServerSettingsDTO) => ReactNode }) {
  const t = useT()
  const q = useServerSettings()
  if (q.data) return children(q.data)
  if (q.error) return <Notice tone="danger">{errMsg(q.error, t('serverSettings.loadFailed'))}</Notice>
  return (
    <div className="flex justify-center py-10">
      <Spinner size={20} />
    </div>
  )
}

export function SettingsPart({ id }: { id: SettingSection }) {
  const Part = PARTS[id]
  return (
    <Loaded>
      {(d) => (
        <>
          <Part get={(name) => d.settings.find((s) => s.name === name)!} d={d} />
          <SaveBar settings={d.settings} />
        </>
      )}
    </Loaded>
  )
}

const FILE_GROUPS = ['address', 'secret', 'storage'] as const satisfies readonly FileSettingDTO['group'][]
const RESTART = 'docker compose up -d'

/**
 * What was set on the screen, as lines for the file (docs/adr/3215-*): a release before 0.47 does not read the database's
 * settings, so whoever goes back to one copies these first. Of a secret only the name. A service that is off is left out:
 * its lines would turn it on.
 */
export function envLines(d: ServerSettingsDTO): string {
  const off = new Set(d.services.filter((s) => !s.on).map((s) => s.id))
  return d.settings
    .filter((s) => s.stored && !s.lockedBy && !s.name.endsWith('.on') && !(s.service && off.has(s.service)))
    .flatMap((s) => (s.kind === 'secret' ? [`${s.name}=`] : s.value === null ? [] : [envLine(s.name, s.value) ?? `# ${s.name}=`]))
    .join('\n')
}

function FromScreen({ d }: { d: ServerSettingsDTO }) {
  const t = useT()
  const lines = envLines(d)
  if (!lines) return null
  return (
    <ListGroup title={t('serverSettings.lines.title')} testId="env-lines">
      <div className="flex flex-col gap-3 px-2 pb-3 pt-1">
        <p className="text-[0.8125rem] leading-relaxed text-sub">{t('serverSettings.lines.hint')}</p>
        <Code block>{lines}</Code>
        {/=$/m.test(lines) && <p className="text-[0.8125rem] leading-relaxed text-sub">{t('serverSettings.lines.secrets')}{lines.includes('OIDC_CLIENT_SECRET=') && ` ${t('serverSettings.lines.noStart')}`}</p>}
      </div>
    </ListGroup>
  )
}

/** What only the file has: whether it is set, and how to change it. Never the value. */
export function FileSettings() {
  const t = useT()
  return (
    <Loaded>
      {(d) => (
        <>
          <p className="px-4 pb-4 text-[0.8125rem] leading-relaxed text-sub">{t('serverSettings.fileIntro')}</p>
          {FILE_GROUPS.map((g) => (
            <ListGroup key={g} title={t(`serverSettings.fileGroup.${g}`)}>
              {d.file.filter((f) => f.group === g).map((f) => (
                <Fold key={f.name} title={settingLabel(f.name)} end={<span className={f.state === 'missing' ? 'text-amber-700 dark:text-amber-400' : ''}>{t(`serverSettings.fileState.${f.state}`)}</span>}>
                  <p className="text-[0.8125rem] leading-5 text-ink">{t(`serverSettings.file.${f.name}` as TKey)}</p>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs text-sub">{t('serverSettings.fileStep1')}</span>
                    <Code>{`${f.name}=`}</Code>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs text-sub">{t('serverSettings.fileStep2')}</span>
                    <Code>{RESTART}</Code>
                  </div>
                </Fold>
              ))}
            </ListGroup>
          ))}
          <FromScreen d={d} />
        </>
      )}
    </Loaded>
  )
}
