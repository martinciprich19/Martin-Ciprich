import assert from 'node:assert/strict'
import test from 'node:test'
import { addAmericanoPoint, getAmericanoState, getAmericanoStatistics, parseAmericanoScore, removeAmericanoPoint } from '../lib/americano-scoring.ts'

test('Americano plays exactly twelve points and supports a 6:6 draw', () => {
  for (let countA = 0; countA <= 12; countA++) {
    let score = { firstServer: { team: 'TEAM_A', player: 1 }, points: [] }
    for (let i = 0; i < 12; i++) {
      assert.equal(getAmericanoState(score).complete, false)
      score = addAmericanoPoint(score, i < countA ? 'TEAM_A' : 'TEAM_B')
    }
    const state = getAmericanoState(score)
    assert.equal(state.a, countA)
    assert.equal(state.b, 12 - countA)
    assert.equal(state.complete, true)
    assert.equal(state.winner, countA === 6 ? null : countA > 6 ? 'TEAM_A' : 'TEAM_B')
    assert.equal(state.server, null)
    assert.throws(() => addAmericanoPoint(score, 'TEAM_A'), /skončil/)
  }
})

test('new Americano games end at 13 points, including 13:12, and corrections reopen them', () => {
  for (const winner of ['TEAM_A', 'TEAM_B']) {
    const loser = winner === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A'
    for (const loserPoints of [0, 5, 12]) {
      let score = { rules: 'first_to_13', firstServer: { team: 'TEAM_A', player: 1 }, points: [] }
      for (let i = 0; i < loserPoints; i++) {
        score = addAmericanoPoint(score, winner)
        score = addAmericanoPoint(score, loser)
      }
      while (getAmericanoState(score)[winner === 'TEAM_A' ? 'a' : 'b'] < 13) {
        assert.equal(getAmericanoState(score).complete, false)
        score = addAmericanoPoint(score, winner)
      }
      assert.equal(getAmericanoState(score).winner, winner)
      assert.equal(getAmericanoState(score).complete, true)
      assert.equal(getAmericanoStatistics(score).timeline.length, 13 + loserPoints)
      assert.deepEqual(parseAmericanoScore(JSON.parse(JSON.stringify(score))), score)
      assert.throws(() => addAmericanoPoint(score, loser), /skončil/)
      assert.equal(getAmericanoState(removeAmericanoPoint(score, winner)).complete, false)
      assert.throws(() => parseAmericanoScore({ ...score, points: [...score.points, loser] }), /Neplatné/)
    }
  }
})

test('first-to-15 games finish at 15:14 without a two-point margin', () => {
  for (const winner of ['TEAM_A', 'TEAM_B']) {
    const loser = winner === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A'
    for (const loserPoints of [0, 7, 14]) {
      let score = { rules: 'first_to_15_tiebreak', firstServer: { team: 'TEAM_A', player: 1 }, points: [] }
      for (let i = 0; i < loserPoints; i++) {
        score = addAmericanoPoint(addAmericanoPoint(score, winner), loser)
      }
      while (getAmericanoState(score)[winner === 'TEAM_A' ? 'a' : 'b'] < 15) {
        assert.equal(getAmericanoState(score).complete, false)
        score = addAmericanoPoint(score, winner)
      }
      assert.equal(getAmericanoState(score).winner, winner)
      assert.equal(getAmericanoState(score).complete, true)
      assert.equal(getAmericanoStatistics(score).timeline.length, 15 + loserPoints)
      assert.deepEqual(parseAmericanoScore(JSON.parse(JSON.stringify(score))), score)
      assert.throws(() => addAmericanoPoint(score, loser), /skončil/)
      assert.equal(getAmericanoState(removeAmericanoPoint(score, winner)).complete, false)
      assert.throws(() => parseAmericanoScore({ ...score, points: [...score.points, loser] }), /Neplatné/)
    }
  }
})

test('first-to-15 serve rotation starts with one point then alternates every two points', () => {
  for (const team of ['TEAM_A', 'TEAM_B']) {
    for (const player of [1, 2]) {
      const opponent = team === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A'
      const other = player === 1 ? 2 : 1
      const order = [{ team, player }, { team: opponent, player }, { team, player: other }, { team: opponent, player: other }]
      let score = { rules: 'first_to_15_tiebreak', firstServer: { team, player }, points: [] }
      for (let i = 0; i < 29; i++) {
        assert.deepEqual(getAmericanoState(score).server, order[Math.floor((i + 1) / 2) % 4])
        score = addAmericanoPoint(score, i % 2 ? 'TEAM_B' : 'TEAM_A')
      }
      assert.equal(getAmericanoState(score).complete, true)
      const corrected = removeAmericanoPoint(score, 'TEAM_A')
      assert.deepEqual(getAmericanoState(corrected).server, order[Math.floor(29 / 2) % 4])
      for (const history of [score, corrected]) {
        const stats = getAmericanoStatistics(history)
        assert.equal(stats.timeline.length, history.points.length)
        stats.timeline.forEach((point, index) => {
          assert.deepEqual(point.server, order[Math.floor((index + 1) / 2) % 4])
        })
      }
    }
  }
})

test('serve rotates to the opposing team after every two points and alternates teammates', () => {
  for (const team of ['TEAM_A', 'TEAM_B']) {
    for (const player of [1, 2]) {
      let score = { firstServer: { team, player }, points: [] }
      const opponent = team === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A'
      const other = player === 1 ? 2 : 1
      const expected = [
        { team, player }, { team: opponent, player },
        { team, player: other }, { team: opponent, player: other },
      ]
      for (let i = 0; i < 12; i++) {
        assert.deepEqual(getAmericanoState(score).server, expected[Math.floor(i / 2) % 4])
        score = addAmericanoPoint(score, 'TEAM_A')
      }
    }
  }
})

test('removing a team point preserves other points and restores server and completion', () => {
  let score = { firstServer: { team: 'TEAM_A', player: 1 }, points: [] }
  for (let i = 0; i < 12; i++) score = addAmericanoPoint(score, i % 2 ? 'TEAM_B' : 'TEAM_A')
  const corrected = removeAmericanoPoint(score, 'TEAM_A')
  assert.equal(corrected.points.length, 11)
  assert.deepEqual(getAmericanoState(corrected), {
    a: 5, b: 6, complete: false, winner: null,
    server: { team: 'TEAM_B', player: 1 },
  })
  assert.equal(score.points.length, 12)
  assert.throws(() => removeAmericanoPoint({ ...score, points: [] }, 'TEAM_A'), /nemá bod/)
})

test('serialized scores restore the same state and can be corrected after reload', () => {
  let score = { firstServer: { team: 'TEAM_B', player: 2 }, points: [] }
  for (let i = 0; i < 12; i++) score = addAmericanoPoint(score, i % 2 ? 'TEAM_A' : 'TEAM_B')
  const restored = parseAmericanoScore(JSON.parse(JSON.stringify(score)))
  assert.deepEqual(getAmericanoState(restored), getAmericanoState(score))
  const corrected = removeAmericanoPoint(restored, 'TEAM_A')
  assert.deepEqual(getAmericanoState(corrected), {
    a: 5, b: 6, complete: false, winner: null,
    server: { team: 'TEAM_A', player: 2 },
  })
})

test('invalid saved scores are rejected rather than silently interpreted', () => {
  for (const value of [
    null, {},
    { firstServer: { team: 'TEAM_C', player: 1 }, points: [] },
    { firstServer: { team: 'TEAM_A', player: 3 }, points: [] },
    { firstServer: { team: 'TEAM_A', player: 1 }, points: ['TEAM_C'] },
    { firstServer: { team: 'TEAM_A', player: 1 }, points: Array(13).fill('TEAM_A') },
  ]) assert.throws(() => parseAmericanoScore(value), /Neplatné uložené skóre/)
})

test('statistics replay the exact service order and recalculate after correction', () => {
  const score = { firstServer: { team: 'TEAM_B', player: 1 }, points: ['TEAM_A', 'TEAM_A', 'TEAM_B', 'TEAM_B', 'TEAM_B', 'TEAM_A'] }
  const stats = getAmericanoStatistics(score)
  assert.equal(stats.teams.TEAM_A.points, 3)
  assert.equal(stats.teams.TEAM_B.points, 3)
  assert.equal(stats.teams.TEAM_A.longestStreak, 2)
  assert.equal(stats.teams.TEAM_B.longestStreak, 3)
  assert.deepEqual(stats.teams.TEAM_B.servers, [{ won: 0, lost: 2 }, { won: 1, lost: 1 }])
  assert.deepEqual(stats.teams.TEAM_A.servers, [{ won: 0, lost: 2 }, { won: 0, lost: 0 }])
  assert.deepEqual(stats.timeline.at(-1), { team: 'TEAM_A', server: { team: 'TEAM_B', player: 2 }, a: 3, b: 3 })
  const corrected = getAmericanoStatistics(removeAmericanoPoint(score, 'TEAM_B'))
  assert.equal(corrected.teams.TEAM_B.longestStreak, 2)
  assert.equal(corrected.timeline.at(-1).b, 2)
  assert.deepEqual(corrected.teams.TEAM_B.servers[1], { won: 0, lost: 1 })
})

test('new match cannot score before the opening serve is drawn', () => {
  const undrawn = parseAmericanoScore({ firstServer: null, points: [] })
  assert.equal(getAmericanoState(undrawn).server, null)
  assert.throws(() => addAmericanoPoint(undrawn, 'TEAM_A'), /vylosuj/)
  assert.throws(() => parseAmericanoScore({ firstServer: null, points: ['TEAM_A'] }), /Neplatné/)
})
