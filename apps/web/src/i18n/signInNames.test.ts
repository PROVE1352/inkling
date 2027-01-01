// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The name of a sign-in service is the server's own: what stands next to it must be right however the name ends or begins.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import en from './en/auth-admin'
import ko from './ko/auth-admin'

const KEYS = ['login.oidc', 'login.delegatedHint', 'reset.delegatedHint', 'settings.delegatedAccount', 'settings.loginConnectHint', 'admin.introDelegated', 'auth.emailOrId', 'login.emailOrIdRequired']

test('ko: no particle stands right after the name', () => {
  for (const k of KEYS) if (ko[k]?.includes('{name}')) assert.doesNotMatch(ko[k], /\{name\}[가-힣]/, k)
  assert.equal(ko['login.oidc'].replace('{name}', 'Keycloak'), 'Keycloak 로그인')
})
test('en: no "a" stands before the name', () => {
  for (const k of KEYS) if (en[k]?.includes('{name}')) assert.doesNotMatch(en[k], /\ban? \{name\}/i, k)
})
