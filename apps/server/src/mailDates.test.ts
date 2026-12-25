// Mails that name a date can be written at all: the formatter threw for every one of them, so no
// password reset code, expiring invitation or backup alert could be sent (until 0.28.2, docs/adr/2841-*).
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { fmtMailDateTime } from './i18n'
import { backupFailedMail, inviteMail, pageInviteMail, resetCodeMail } from './mail'

const at = new Date('2026-12-25T12:05:00Z')

it('a date in a mail has its day, its time and its time zone', () => {
  const zone = process.env.TZ
  process.env.TZ = 'UTC'
  try {
    assert.match(fmtMailDateTime(at, 'en'), /Dec 25, 2026.*12:05 UTC/)
    assert.match(fmtMailDateTime(at, 'ko'), /2026년 12월 25일.*12:05 UTC/)
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})

it('a TZ that is no zone name writes the time in UTC and says so', () => {
  const zone = process.env.TZ
  try {
    for (const tz of ['KST-9', ':Asia/Seoul', 'nowhere/at-all', '']) {
      process.env.TZ = tz
      assert.match(fmtMailDateTime(at, 'en'), /Dec 25, 2026.*12:05 UTC/, tz)
    }
    process.env.TZ = 'Asia/Seoul'
    assert.match(fmtMailDateTime(at, 'en'), /Dec 25, 2026.*21:05 GMT\+9/)
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})

it('every mail that names a date is written in both languages', () => {
  const origin = 'https://notes.example.com'
  for (const locale of ['en', 'ko'] as const) {
    const when = fmtMailDateTime(at, locale)
    const mails = [
      resetCodeMail({ name: 'A', email: 'a@test.dev', code: 'ABCD-EFGH-JKMN-PQRS', expiresAt: at, origin, locale }),
      inviteMail({ key: 'ABCD-EFGH-JKMN-PQRS', expiresAt: at, origin, locale }),
      pageInviteMail({ inviter: 'A', pageTitle: 'P', workspaceName: 'W', url: origin, expiresAt: at, locale }),
      backupFailedMail({ kind: 'k', at: at.toISOString(), details: 'd', origin, locale }),
    ]
    for (const m of mails) assert.ok(m.text.includes(when), m.text)
  }
})
