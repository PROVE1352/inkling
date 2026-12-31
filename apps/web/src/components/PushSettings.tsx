import { useCallback, useEffect, useState } from 'react'
import { PUSH_KIND_GROUPS, type PushDeviceDTO, type PushKindGroup } from '@inkling/shared'
import { ApiError, OfflineError, useMe } from '../api'
import { fmtRelative, useT } from '../i18n'
import { deviceState, disablePush, enablePush, type PushDeviceState } from '../lib/push'
import { useQueryClient } from '@tanstack/react-query'
import { qkPush, usePushSettings, useRemovePushDevice, useTestPush, useUpdatePushSettings } from '../pushApi'
import { MonitorIcon } from './Icons'
import { Group, Row, SettingsFlat, Toggle, useSettingsFlat } from './SettingsRows'
import { Spinner } from './Spinner'
import { Button } from './ui/Button'
import { RowText } from './ui/Group'

// Settings → Notifications → Push notifications (docs/adr/2220-* .. 2223-*). Permission is asked only
// when the person clicks "Turn on" here; nothing on the first screen asks for it.

const STATE_KEY: Record<PushDeviceState, Parameters<ReturnType<typeof useT>>[0]> = {
  unsupported: 'push.state.unsupported',
  'ios-home': 'push.state.iosHome',
  'no-worker': 'push.state.noWorker',
  'server-off': 'push.state.serverOff',
  denied: 'push.state.denied',
  offline: 'offline.noConnection',
  off: 'push.state.off',
  on: 'push.state.on',
}

const KIND_KEY: Record<PushKindGroup, Parameters<ReturnType<typeof useT>>[0]> = {
  mention: 'push.kind.mention',
  assigned: 'push.kind.assigned',
  reply: 'push.kind.reply',
  comment: 'push.kind.comment',
  approval: 'push.kind.approval',
  reminder: 'push.kind.reminder',
  updates: 'push.kind.updates',
}

export function PushSettings() {
  // On the Notifications page the section titles are left out (the page has one); this section is
  // the second one there, so it keeps its own.
  const flat = useSettingsFlat()
  return flat ? (
    <SettingsFlat omitTitle="">
      <PushSection />
    </SettingsFlat>
  ) : (
    <PushSection />
  )
}

function PushSection() {
  const t = useT()
  const me = useMe()
  const qc = useQueryClient()
  const settings = usePushSettings()
  const update = useUpdatePushSettings()
  const test = useTestPush()
  const [state, setState] = useState<PushDeviceState | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null)

  const refresh = useCallback(async () => {
    const s = await deviceState().catch(() => ({ state: 'unsupported' as const, endpoint: null }))
    // "on" in the browser but the server does not list this session's row: it still needs registering
    setState(s.state)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const onError = (err: unknown, fallback: Parameters<typeof t>[0]) =>
    setMsg({ text: err instanceof ApiError ? err.message : t(fallback), error: true })

  const turnOn = async () => {
    if (!me.data) return
    setBusy(true)
    setMsg(null)
    try {
      setState(await enablePush(me.data.id))
    } catch (err) {
      onError(err, 'push.enableFailed')
      await refresh()
    } finally {
      setBusy(false)
      void qc.invalidateQueries({ queryKey: qkPush.settings })
    }
  }

  const turnOff = async () => {
    setBusy(true)
    setMsg(null)
    try {
      await disablePush()
    } finally {
      setBusy(false)
      await refresh()
      void qc.invalidateQueries({ queryKey: qkPush.settings })
    }
  }

  const sendTest = (deviceId?: string) => {
    setMsg(null)
    test.mutate(deviceId, {
      onSuccess: () => setMsg({ text: t('push.testSent'), error: false }),
      onError: (err) => onError(err, 'push.testFailed'),
    })
  }

  const data = settings.data
  const kinds = new Set(data?.kinds ?? [])
  const toggleKind = (k: PushKindGroup, on: boolean) => {
    const next = PUSH_KIND_GROUPS.filter((x) => (x === k ? on : kinds.has(x)))
    update.mutate({ kinds: next })
  }
  const current = data?.devices.find((d) => d.current)
  const deviceOn = state === 'on' && !!current

  return (
    <Group title={t('push.title')} help={t('push.desc')}>
      <Row
        id="pushDevice"
        title={t('push.thisDevice')}
        desc={
          <span data-testid="push-state" data-state={state ?? 'loading'}>
            {state ? t(STATE_KEY[state === 'on' && data && !current ? 'off' : state]) : '…'}
          </span>
        }
      >
        {busy || state === null ? (
          <Spinner size={16} />
        ) : deviceOn ? (
          <Button size="sm" data-testid="push-disable" onClick={() => void turnOff()}>
            {t('push.disable')}
          </Button>
        ) : state === 'off' || state === 'on' ? (
          <Button size="sm" variant="primary" data-testid="push-enable" onClick={() => void turnOn()} disabled={!me.data}>
            {t('push.enable')}
          </Button>
        ) : null}
      </Row>

      {settings.isLoading ? (
        <div className="flex justify-center py-4">
          <Spinner size={16} />
        </div>
      ) : !data ? (
        <p className="px-4 py-3 text-xs text-red-600">{settings.error instanceof OfflineError ? settings.error.message : t('push.loadFailed')}</p>
      ) : data.available ? (
        <>
          <Row id="pushEnabled" title={t('push.enabled')} help={t('push.enabledDesc')}>
            <Toggle label={t('push.enabled')} checked={data.enabled} onChange={(v) => update.mutate({ enabled: v })} />
          </Row>
          <fieldset className="px-4 py-3" data-pref="pushKinds" data-row={t('push.kinds')}>
            <legend className="float-left mb-1 w-full">
              <span className="block text-[length:var(--nd-row-text)] font-medium leading-6 text-ink">{t('push.kinds')}</span>
              {me.data?.isAdmin && <span className="block text-[0.8125rem] leading-normal text-sub">{t('push.backupAlways')}</span>}
            </legend>
            <div className="grid clear-both grid-cols-2 gap-x-4">
              {PUSH_KIND_GROUPS.map((k) => (
                <label key={k} className="flex min-h-9 items-center gap-2.5 text-[length:var(--nd-row-text)] text-ink pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    checked={kinds.has(k)}
                    disabled={!data.enabled}
                    onChange={(e) => toggleKind(k, e.target.checked)}
                  />
                  {t(KIND_KEY[k])}
                </label>
              ))}
            </div>
          </fieldset>
          <Row id="pushHideContent" title={t('push.hideContent')} help={t('push.hideContentDesc')}>
            <Toggle label={t('push.hideContent')} checked={data.hideContent} onChange={(v) => update.mutate({ hideContent: v })} />
          </Row>
          <Row title={t('push.devices')} desc={data.devices.length === 0 ? t('push.noDevices') : undefined}>
            {data.devices.length > 0 && (
              <Button size="sm" data-testid="push-test" onClick={() => sendTest()} busy={test.isPending}>
                {t('push.test')}
              </Button>
            )}
          </Row>
          {data.devices.length > 0 && (
            <ul className="px-2 pb-1" data-testid="push-devices">
              {data.devices.map((d) => (
                <DeviceRow
                  key={d.id}
                  device={d}
                  // removing this browser's own row also drops its subscription, so the app does not re-register it
                  onRemoved={() => void (d.current ? disablePush() : Promise.resolve()).finally(() => void refresh())}
                />
              ))}
            </ul>
          )}
        </>
      ) : null}
      {msg && <p role="status" className={`px-4 py-2 text-xs ${msg.error ? 'text-red-600' : 'text-sub'}`}>{msg.text}</p>}
    </Group>
  )
}

function DeviceRow({ device, onRemoved }: { device: PushDeviceDTO; onRemoved: () => void }) {
  const t = useT()
  const remove = useRemovePushDevice()
  const details = [
    device.current ? t('push.current') : null,
    device.stale ? t('push.stale') : null,
    device.failureCount > 0 ? t('push.failing', { count: device.failureCount }) : null,
    device.lastSuccessAt ? t('push.lastSent', { when: fmtRelative(device.lastSuccessAt) }) : null,
  ].filter(Boolean)
  return (
    <li className="nd-row py-1.5!">
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-hover text-sub">
        <MonitorIcon size={15} />
      </span>
      <RowText title={device.label || t('push.unknownDevice')} sub={details.length > 0 && <span className="truncate">{details.join(' · ')}</span>} />
      <Button size="sm" variant="quiet" busy={remove.isPending} onClick={() => remove.mutate(device.id, { onSuccess: onRemoved })}>
        {t('push.remove')}
      </Button>
    </li>
  )
}
