import assert from 'node:assert/strict'
import { it } from 'node:test'
import { hashedPrecacheUrls, inParallel } from './precacheWarm'

it('takes the content-hashed files of a generated worker and leaves what it must refetch', () => {
  const sw = 'x.precacheAndRoute([{url:"assets/a-1.js",revision:null},{revision:null,url:"assets/b-2.css"},{url:"index.html",revision:"815"},{url:"assets/a-1.js",revision:null},{"revision": null, "url": "assets/c-3.js"},{url:"assets/d.js",revision:"1"}],{})'
  assert.deepEqual(hashedPrecacheUrls(sw), ['/assets/a-1.js', '/assets/b-2.css', '/assets/c-3.js'])
  assert.deepEqual(hashedPrecacheUrls('<!doctype html>'), [])
})

it('runs at most `limit` at once, all of them, failures included', async () => {
  let now = 0
  let most = 0
  const done: number[] = []
  await inParallel([...Array(20).keys()], 8, async (i) => {
    most = Math.max(most, ++now)
    await new Promise((r) => setTimeout(r, 2))
    now--
    done.push(i)
    if (i % 5 === 0) throw new Error('lost')
  })
  assert.deepEqual([most, done.length], [8, 20])
})
