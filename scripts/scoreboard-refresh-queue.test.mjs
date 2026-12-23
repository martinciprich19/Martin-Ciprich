import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createScoreboardRefreshQueue } from '../lib/scoreboard-refresh-queue.ts'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

test('scoreboard refreshes every 500 ms without overlapping or reordering requests', async () => {
  const view = await readFile(new URL('../components/scoreboard-view.tsx', import.meta.url), 'utf8')
  assert.match(view, /setInterval\(\(\) => queue\.request\(\), 500\)/)
  const calls = []
  const queue = createScoreboardRefreshQueue(() => new Promise(resolve => calls.push(resolve)))
  queue.request()
  queue.request()
  queue.request()
  assert.equal(calls.length, 1)
  calls[0]()
  await tick()
  assert.equal(calls.length, 2)
  calls[1]()
  await tick()
  assert.equal(calls.length, 2)
  queue.request()
  queue.request()
  assert.equal(calls.length, 3)
  queue.stop()
  calls[2]()
  await tick()
  queue.request()
  assert.equal(calls.length, 3)
})
