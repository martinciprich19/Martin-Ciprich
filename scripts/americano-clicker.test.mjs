import assert from 'node:assert/strict'
import test from 'node:test'
import { createMatchClickerHandler } from '../lib/match-clicker.ts'
import { addAmericanoPoint, getAmericanoState, removeAmericanoPoint } from '../lib/americano-scoring.ts'

test('native clicker actions score both teams, queue during saves and correct a team point', async () => {
  const previousDocument = globalThis.document
  const previousElement = globalThis.HTMLElement
  globalThis.document = { visibilityState: 'visible' }
  globalThis.HTMLElement = class HTMLElement {}
  let score = { firstServer: { team: 'TEAM_A', player: 1 }, points: [] }
  let busy = false
  let enabled = true
  const errors = []
  const save = next => {
    busy = true
    setTimeout(() => { score = next; busy = false }, 25)
  }
  const handler = createMatchClickerHandler({
    isEnabled: () => enabled,
    isHelperMode: () => true,
    isBusy: () => busy,
    onTeamAPoint: () => { if (!getAmericanoState(score).complete) save(addAmericanoPoint(score, 'TEAM_A')) },
    onTeamBPoint: () => { if (!getAmericanoState(score).complete) save(addAmericanoPoint(score, 'TEAM_B')) },
    onTeamUndo: team => { if (score.points.includes(team)) save(removeAmericanoPoint(score, team)) },
    onUndo: () => {},
    onReset: () => {},
    onError: error => errors.push(error),
  })
  const press = key => handler({
    key, code: key, target: {}, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
  })
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  try {
    press('F15')
    press('F16')
    press('F17')
    await wait(200)
    assert.deepEqual(score.points, ['TEAM_B'])
    press('F15')
    await wait(60)
    assert.deepEqual(score.points, ['TEAM_B', 'TEAM_A'])
    enabled = false
    press('F18')
    await wait(60)
    assert.deepEqual(score.points, ['TEAM_B', 'TEAM_A'])
    assert.deepEqual(errors, [])
  } finally {
    handler.cancelPending()
    globalThis.document = previousDocument
    globalThis.HTMLElement = previousElement
  }
})
