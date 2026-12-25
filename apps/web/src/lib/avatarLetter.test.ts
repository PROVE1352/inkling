import assert from 'node:assert/strict'
import { it } from 'node:test'
import { avatarLetter } from './avatarLetter'

it('the avatar letter is one that can be seen', () => {
  assert.equal(avatarLetter('김민수의 워크스페이스'), '김')
  assert.equal(avatarLetter('김민수의 워크스페이스'.normalize('NFD')), '김')
  assert.equal(avatarLetter('\u200b\u2060 dataen'), 'D')
  assert.equal(avatarLetter('[2026] 공모전'), '2')
  assert.equal(avatarLetter('🎮 게임잼'), '게')
  assert.equal(avatarLetter('🎮'), '🎮')
  assert.equal(avatarLetter(' \u200b'), '?')
})
