import assert from 'node:assert/strict'
import { it } from 'node:test'
import { lowerIds } from './idCase'

it('ids in an address of the app are written in lower case, and nothing else of it (docs/adr/3150-*)', () => {
  const ws = '0B9E5A52-7D3C-4C0E-9A7B-2F6C1D8E4A10', page = 'AE50529B-788F-4833-A324-B2C4AB745A5F'
  assert.equal(lowerIds(`/w/${ws}/p/${page}`), `/w/${ws}/p/${page}`.toLowerCase())
  assert.equal(lowerIds(`/W/${ws}/P/${page}`), `/w/${ws}/p/${page}`.toLowerCase())
  assert.equal(lowerIds(`/w/${ws}/tags/Big`), `/w/${ws.toLowerCase()}/tags/Big`)
  for (const same of ['/', '/join/AbC', '/s/ToKeN/p/Ref', `/w/${ws.toLowerCase()}/p/${page.toLowerCase()}`]) assert.equal(lowerIds(same), same)
})
