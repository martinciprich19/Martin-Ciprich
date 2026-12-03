import assert from 'node:assert/strict'
import test from 'node:test'
import { undoSavedPoint } from '../lib/live-match-scoring.ts'
import { awardLivePoint, removeLastTeamPoint, resetLiveGame, getPointAnnouncement, getMatchWinner, getWinnerAnnouncement, isPointAnnouncement, rotateServer, rotateServingPlayer, isTiebreak, tiebreakServer, parsePointHistory, parseTiebreakScore } from '../lib/live-match-scoring.ts'
import { orderMatchTeams } from '../lib/match-team-order.ts'

const initial = {
  team_a_game_score: 0, team_b_game_score: 0,
  team_a_games: 0, team_b_games: 0,
  team_a_sets: 0, team_b_sets: 0,
  serving_team: 'TEAM_A', serving_player: 1, initial_server_chosen: true,
  team_a_player1_serve_points_won: 0, team_a_player1_serve_points_lost: 0,
  team_a_player2_serve_points_won: 0, team_a_player2_serve_points_lost: 0,
  team_b_player1_serve_points_won: 0, team_b_player1_serve_points_lost: 0,
  team_b_player2_serve_points_won: 0, team_b_player2_serve_points_lost: 0,
  team_a_total_points_won: 0, team_b_total_points_won: 0,
  streak_team: null, current_point_streak: 0,
  team_a_longest_point_streak: 0, team_b_longest_point_streak: 0,
  team_a_break_points: 0, team_a_break_points_converted: 0, team_a_break_points_missed: 0,
  team_b_break_points: 0, team_b_break_points_converted: 0, team_b_break_points_missed: 0,
  started_at: null, finished_at: null,
  completed_sets: [],
}

test('per-game serving stays with one player through deuce and rotates for the next game', () => {
  for (const team of ['TEAM_A', 'TEAM_B']) {
    let score = { ...initial, serve_rotation: 'per_game', scoring_type: 'advantage', serving_team: team }
    for (const winner of ['TEAM_A', 'TEAM_A', 'TEAM_A', 'TEAM_B', 'TEAM_B', 'TEAM_B', 'TEAM_A', 'TEAM_B', 'TEAM_A']) {
      score = awardLivePoint(score, winner)
      assert.equal(score.serving_team, team)
      assert.equal(score.serving_player, 1)
    }
    const finished = awardLivePoint(score, 'TEAM_A')
    assert.deepEqual({ serving_team: finished.serving_team, serving_player: finished.serving_player },
      rotateServer({ serving_team: team, serving_player: 1 }))
    const statsKey = team === 'TEAM_A' ? 'team_a_player1_serve_points_won' : 'team_b_player1_serve_points_lost'
    assert.ok(finished[statsKey] > 0)
  }
})

test('per-game rotation survives saved undo and preserves tiebreak service order', () => {
  let score = { ...initial, serve_rotation: 'per_game', point_history: [], point_history_complete: true,
    set_statistics: [], advantage_team: null, tiebreak_score: null,
    service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 } }
  const states = [score]
  for (let point = 0; point < 4; point++) {
    score = awardLivePoint(score, 'TEAM_A', '2026-11-03T00:00:00.000Z')
    states.push(score)
  }
  assert.deepEqual(undoSavedPoint(JSON.parse(JSON.stringify(score))), states[3])
  let tie = { ...initial, serve_rotation: 'per_game', team_a_games: 6, team_b_games: 6,
    tiebreak_score: { a: 0, b: 0, first_team: 'TEAM_A', first_player: 1 } }
  const expected = [['TEAM_A', 1], ['TEAM_B', 1], ['TEAM_B', 1], ['TEAM_A', 2], ['TEAM_A', 2], ['TEAM_B', 2]]
  for (const server of expected) {
    assert.deepEqual([tie.serving_team, tie.serving_player], server)
    tie = awardLivePoint(tie, 'TEAM_A')
  }
})

test('per-game mode rotates all four servers by game and keeps legacy per-point behavior', () => {
  let score = { ...initial, serve_rotation: 'per_game' }
  for (const [team, player] of [['TEAM_A', 1], ['TEAM_B', 1], ['TEAM_A', 2], ['TEAM_B', 2]]) {
    for (let point = 0; point < 4; point++) {
      assert.deepEqual([score.serving_team, score.serving_player], [team, player])
      score = awardLivePoint(score, 'TEAM_A')
    }
  }
  assert.deepEqual([score.serving_team, score.serving_player], ['TEAM_A', 1])
  assert.equal(awardLivePoint({ ...initial, serve_rotation: 'per_point' }, 'TEAM_A').serving_player, 2)
})

test('first-listed player starts every ordinary service game and partners alternate per point', () => {
  for (const firstTeam of ['TEAM_A', 'TEAM_B']) {
    let score = { ...initial, serve_rotation: 'per_point_first', serving_team: firstTeam }
    for (let game = 0; game < 5; game++) {
      const expectedTeam = game % 2 === 0 ? firstTeam : firstTeam === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A'
      for (let point = 0; point < 4; point++) {
        assert.equal(score.serving_team, expectedTeam)
        assert.equal(score.serving_player, point % 2 + 1)
        score = awardLivePoint(score, 'TEAM_A')
      }
    }
    assert.equal(score.serving_player, 1)
  }
  const reset = resetLiveGame({ ...initial, serve_rotation: 'per_point_first', team_a_game_score: 15, serving_player: 2 })
  assert.equal(reset.serving_player, 1)
  assert.equal(awardLivePoint({ ...initial, serve_rotation: 'per_point', serving_team: 'TEAM_B', serving_player: 1, team_a_game_score: 40 }, 'TEAM_A').serving_player, 2)
  for (const servingTeam of ['TEAM_A', 'TEAM_B']) {
    let score = { ...initial, serve_rotation: 'per_point_first', serving_team: servingTeam }
    for (const [index, winner] of ['TEAM_A', 'TEAM_B', 'TEAM_A', 'TEAM_A', 'TEAM_A'].entries()) {
      assert.equal(score.serving_player, index % 2 + 1)
      score = awardLivePoint(score, winner)
    }
    assert.equal(score.serving_team, servingTeam === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A')
    assert.equal(score.serving_player, 1)
  }
})

test('first-player rotation preserves tiebreak service order and restarts the following game with player one', () => {
  const before = { ...initial, serve_rotation: 'per_point_first', team_a_games: 5, team_b_games: 6, team_a_game_score: 40, serving_player: 2 }
  let score = awardLivePoint(before, 'TEAM_A')
  assert.deepEqual([score.serving_team, score.serving_player], ['TEAM_B', 1])
  const first = score.tiebreak_score
  for (let point = 0; point < 6; point++) {
    assert.deepEqual({ serving_team: score.serving_team, serving_player: score.serving_player }, tiebreakServer(score.tiebreak_score))
    score = awardLivePoint(score, 'TEAM_A')
  }
  assert.deepEqual(first, { a: 0, b: 0, first_team: 'TEAM_B', first_player: 1 })
  score = awardLivePoint(score, 'TEAM_A')
  assert.deepEqual([score.serving_team, score.serving_player], ['TEAM_A', 1])
})

test('first-player rotation is preserved by persisted undo and point-removal replay', () => {
  let score = { ...initial, serve_rotation: 'per_point_first', point_history: [], point_history_complete: true, set_statistics: [],
    advantage_team: null, tiebreak_score: null,
    service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 } }
  for (const team of ['TEAM_A', 'TEAM_B', 'TEAM_A', 'TEAM_A', 'TEAM_A', 'TEAM_B']) {
    score = awardLivePoint(score, team, '2026-11-03T00:00:00.000Z')
  }
  const restored = undoSavedPoint(JSON.parse(JSON.stringify(score)))
  assert.deepEqual(awardLivePoint(restored, 'TEAM_B', '2026-11-03T00:00:00.000Z'), score)
  const corrected = removeLastTeamPoint(JSON.parse(JSON.stringify(score)), 'TEAM_A')
  assert.equal(corrected.serving_team, 'TEAM_A')
  assert.equal(corrected.serving_player, 2)
})

test('kiosk team order follows completed sets, reload and set-point correction', () => {
  let score = { ...initial, point_history: [], point_history_complete: true, set_statistics: [],
    advantage_team: null, tiebreak_score: null,
    service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 } }
  const teamA = { team: 'TEAM_A' }
  const teamB = { team: 'TEAM_B' }
  const order = (value, kiosk = true) => orderMatchTeams(teamA, teamB, kiosk, value)
  assert.deepEqual(order(score), [teamA, teamB])
  for (let point = 0; point < 23; point++) score = awardLivePoint(score, 'TEAM_A')
  assert.deepEqual(order(score), [teamA, teamB])
  score = awardLivePoint(score, 'TEAM_A')
  assert.deepEqual(order(score), [teamB, teamA])
  assert.deepEqual(order(JSON.parse(JSON.stringify(score))), [teamB, teamA])
  assert.deepEqual(order(score, false), [teamA, teamB])
  assert.deepEqual(order(undoSavedPoint(JSON.parse(JSON.stringify(score)))), [teamA, teamB])
  for (let point = 0; point < 24; point++) score = awardLivePoint(score, 'TEAM_B')
  assert.deepEqual(order(score), [teamA, teamB])
})

test('saved-point undo survives reload and repeated corrections across a game boundary', () => {
  const before = { ...initial, advantage_team: null, tiebreak_score: null,
    service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 },
    point_history_complete: true, point_history: [], set_statistics: [] }
  const states = [before]
  for (const team of ['TEAM_A', 'TEAM_A', 'TEAM_A', 'TEAM_A', 'TEAM_B']) {
    states.push(awardLivePoint(states.at(-1), team, '2026-11-03T00:00:00.000Z'))
  }
  let reloaded = JSON.parse(JSON.stringify(states.at(-1)))
  for (let i = states.length - 2; i >= 0; i--) {
    reloaded = undoSavedPoint(reloaded)
    assert.deepEqual(reloaded, states[i])
    reloaded = JSON.parse(JSON.stringify(reloaded))
  }
  assert.throws(() => undoSavedPoint(reloaded), /nemá uložený bod/)
  assert.throws(() => undoSavedPoint({ ...states[2], point_history_complete: false }), /úplná história/)
  assert.throws(() => undoSavedPoint(resetLiveGame(states[2])), /reset gemu/)
})

test('winning-point undo after reload reopens every supported format with exact prior statistics', () => {
  for (const format of ['standard', 'seven_games_no_tiebreak', 'pro_set']) {
    for (const team of ['TEAM_A', 'TEAM_B']) {
      let score = { ...initial, set_format: format, third_set_format: 'full_set',
        point_history: [], point_history_complete: true, set_statistics: [],
        advantage_team: null, tiebreak_score: null,
        service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 } }
      let previous
      while (!getMatchWinner(score)) {
        previous = score
        score = awardLivePoint(score, team, '2026-11-03T02:00:00.000Z')
      }
      assert.ok(score.finished_at)
      const corrected = undoSavedPoint(JSON.parse(JSON.stringify(score)))
      assert.deepEqual(corrected, previous, `${format}/${team}`)
      assert.equal(corrected.finished_at, null)
      assert.equal(getMatchWinner(corrected), null)
      assert.equal(getMatchWinner(awardLivePoint(corrected, team)), team)
    }
  }
  let score = { ...initial, set_format: 'standard', third_set_format: 'super_tiebreak',
    point_history: [], point_history_complete: true, set_statistics: [], advantage_team: null,
    tiebreak_score: null, service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 } }
  for (const team of ['TEAM_A', 'TEAM_B']) {
    for (let point = 0; point < 24; point++) score = awardLivePoint(score, team)
  }
  for (let point = 0; point < 9; point++) score = awardLivePoint(score, 'TEAM_A')
  const finished = awardLivePoint(score, 'TEAM_A')
  assert.deepEqual(undoSavedPoint(JSON.parse(JSON.stringify(finished))), score)
})

test('team correction removes its last point, keeps opponent points and rebuilds persisted history/statistics', () => {
  const at = '2026-10-24T12:00:00.000Z'
  const before = { ...initial, advantage_team: null, tiebreak_score: null, service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 }, point_history_complete: true }
  let score = { ...before, point_history: [] }
  score = awardLivePoint(score, 'TEAM_A', at)
  score = awardLivePoint(score, 'TEAM_B', at)
  score = awardLivePoint(score, 'TEAM_B', at)
  score = { ...score, point_history: parsePointHistory(JSON.parse(JSON.stringify(score.point_history))) }
  const corrected = removeLastTeamPoint(score, 'TEAM_A')
  const expected = awardLivePoint(awardLivePoint(before, 'TEAM_B', at), 'TEAM_B', at)
  assert.deepEqual(corrected, expected)
  assert.equal(score.team_a_game_score, 15, 'original state is immutable')
  assert.equal(corrected.point_history.length, 2)
  assert.throws(() => removeLastTeamPoint(corrected, 'TEAM_A'), /nemá v histórii bod/)
})

test('team correction unwinds games, sets, advantages and tiebreaks using the existing scoring rules', () => {
  const at = '2026-10-24T12:00:00.000Z'
  for (const baseline of [
    { ...initial, team_a_game_score: 40, team_a_games: 5 },
    { ...initial, scoring_type: 'advantage', team_a_game_score: 40, team_b_game_score: 40, advantage_team: 'TEAM_A' },
    { ...initial, team_a_games: 6, team_b_games: 6, tiebreak_score: { a: 6, b: 5, first_team: 'TEAM_A', first_player: 1 } },
    { ...initial, team_a_sets: 1, team_b_sets: 1, third_set_format: 'super_tiebreak', tiebreak_score: { a: 8, b: 8, first_team: 'TEAM_A', first_player: 1 } },
  ]) {
    const before = { ...baseline, point_history: [] }
    const first = awardLivePoint(before, 'TEAM_A', at)
    const current = awardLivePoint(first, 'TEAM_B', at)
    const expected = awardLivePoint(before, 'TEAM_B', at)
    assert.deepEqual(removeLastTeamPoint(current, 'TEAM_A', [before, first]), expected)
  }
})

test('corrections preserve manual serve selections and resets, including after reload', () => {
  const at = '2026-10-24T12:00:00.000Z'
  const before = { ...initial, advantage_team: null, tiebreak_score: null, service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 }, point_history_complete: true }
  const first = awardLivePoint(before, 'TEAM_A', at)
  const manual = { ...first, serving_team: 'TEAM_B', serving_player: 2 }
  const second = awardLivePoint(manual, 'TEAM_B', at)
  const reset = resetLiveGame(second)
  const current = awardLivePoint(reset, 'TEAM_B', at)
  const expected = awardLivePoint(resetLiveGame(awardLivePoint({ ...before, serving_team: 'TEAM_B', serving_player: 2 }, 'TEAM_B', at)), 'TEAM_B', at)
  assert.deepEqual(removeLastTeamPoint(current, 'TEAM_A'), expected)
  const selectedAfterPoint = { ...current, serving_team: 'TEAM_A', serving_player: 1 }
  assert.deepEqual(removeLastTeamPoint(selectedAfterPoint, 'TEAM_A'), { ...expected, serving_team: 'TEAM_A', serving_player: 1 })
})

test('correction refuses incomplete legacy or conflicting history rather than guessing a score', () => {
  const current = awardLivePoint(initial, 'TEAM_A')
  assert.throws(() => removeLastTeamPoint(current, 'TEAM_A'), /chýba úplná história/)
  assert.throws(() => removeLastTeamPoint({ ...current, point_history_complete: true, team_a_game_score: 30 }, 'TEAM_A'), /nesúhlasí/)
  const legacy = { ...current, point_history: current.point_history.map(({ server, played_at, ...entry }) => entry) }
  assert.deepEqual(removeLastTeamPoint(legacy, 'TEAM_A', [{ ...initial, point_history: [] }]), { ...initial, point_history: [] })
  assert.throws(() => parsePointHistory([{ ...current.point_history[0], server: { team: 'wrong', player: 1 } }]), /podanie/)
  assert.throws(() => parsePointHistory([{ ...current.point_history[0], played_at: 'invalid' }]), /čas bodu/)
})

test('Golden Point wins at deuce; advantage needs two consecutive points for either team', () => {
  for (const team of ['TEAM_A', 'TEAM_B']) {
    const opponent = team === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A'
    const gameKey = team === 'TEAM_A' ? 'team_a_games' : 'team_b_games'
    const deuce = {
      ...initial, scoring_type: 'advantage', advantage_team: null,
      team_a_game_score: 40, team_b_game_score: 40,
      service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 },
    }
    const golden = awardLivePoint({ ...deuce, scoring_type: 'golden_point' }, team)
    assert.equal(golden[gameKey], 1)
    assert.equal(golden.advantage_team, null)
    const advantage = awardLivePoint(deuce, team)
    assert.equal(advantage.advantage_team, team)
    assert.equal(advantage[gameKey], 0)
    assert.equal(advantage.team_a_game_score, 40)
    assert.equal(advantage.team_b_game_score, 40)
    assert.equal(advantage.team_b_break_points, 0)
    assert.deepEqual(advantage.service_game_statistics, deuce.service_game_statistics)
    assert.ok(!getPointAnnouncement(deuce, advantage).en.includes('game for'))
    assert.match(getPointAnnouncement(deuce, advantage).en, /advantage for/i)
    const equal = awardLivePoint(advantage, opponent)
    assert.equal(equal.advantage_team, null)
    assert.equal(equal.team_a_games + equal.team_b_games, 0)
    assert.match(getPointAnnouncement(advantage, equal).en, /deuce/i)
    assert.equal(deuce.advantage_team, null)
    const won = awardLivePoint(advantage, team)
    assert.equal(won[gameKey], 1)
    assert.equal(won.advantage_team, null)
    assert.equal(won.team_a_game_score + won.team_b_game_score, 0)
    assert.equal(won.service_game_statistics[team === 'TEAM_A' ? 'team_a_won' : 'team_a_lost'], 1)
    assert.match(getPointAnnouncement(advantage, won).en, /game for/i)
    if (team === 'TEAM_B') {
      assert.equal(equal.team_b_break_points_missed, 1)
      assert.equal(won.team_b_break_points_converted, 1)
    }
    let repeated = deuce
    for (let i = 0; i < 10; i++) {
      repeated = awardLivePoint(awardLivePoint(repeated, team), opponent)
      assert.equal(repeated.team_a_games + repeated.team_b_games, 0)
      assert.equal(repeated.advantage_team, null)
    }
  }
})

test('winner announcement identifies both players only when the match is finished', () => {
  const names = {
    team_a_player1_name: ' Martin ', team_a_player2_name: 'Peter',
    team_b_player1_name: 'Jana', team_b_player2_name: ' Eva ',
  }
  assert.equal(getWinnerAnnouncement({ ...initial, ...names }), null)
  for (const team of ['TEAM_A', 'TEAM_B']) {
    const before = {
      ...initial, ...names,
      team_a_sets: team === 'TEAM_A' ? 1 : 0,
      team_b_sets: team === 'TEAM_B' ? 1 : 0,
      team_a_games: team === 'TEAM_A' ? 5 : 0,
      team_b_games: team === 'TEAM_B' ? 5 : 0,
      team_a_game_score: team === 'TEAM_A' ? 40 : 0,
      team_b_game_score: team === 'TEAM_B' ? 40 : 0,
    }
    const updated = { ...before, ...awardLivePoint(before, team) }
    assert.deepEqual(getWinnerAnnouncement(updated), team === 'TEAM_A' ? {
      sk: 'Zápas vyhral tím jedna. Víťazná dvojica: Martin a Peter.',
      en: 'Team 1 won the match. The winning pair: Martin and Peter.',
    } : {
      sk: 'Zápas vyhral tím dva. Víťazná dvojica: Jana a Eva.',
      en: 'Team 2 won the match. The winning pair: Jana and Eva.',
    })
  }
})

test('points advance to a game without changing the original snapshot', () => {
  let score = { ...initial }
  for (const points of [15, 30, 40]) {
    score = awardLivePoint(score, 'TEAM_A')
    assert.equal(score.team_a_game_score, points)
    assert.equal(score.team_a_games, 0)
  }
  score = awardLivePoint(score, 'TEAM_A')
  assert.equal(score.team_a_game_score, 0)
  assert.equal(score.team_b_game_score, 0)
  assert.equal(score.team_a_games, 1)
  assert.equal(initial.team_a_game_score, 0)
})

test('point history records each score, game winner and set result in order', () => {
  let score = { ...initial }
  for (const team of ['TEAM_A', 'TEAM_A', 'TEAM_B', 'TEAM_B', 'TEAM_A', 'TEAM_A']) {
    score = awardLivePoint(score, team)
  }
  assert.equal(score.point_history.length, 6)
  assert.deepEqual(score.point_history.slice(0, 5).map(({ score_a, score_b }) => [score_a, score_b]), [
    ['15', '0'], ['30', '0'], ['30', '15'], ['30', '30'], ['40', '30'],
  ])
  assert.deepEqual(score.point_history.at(-1), {
    played_at: score.point_history.at(-1).played_at, server: { team: 'TEAM_A', player: 2 },
    type: 'point', set: 1, game: 1, team: 'TEAM_A', tiebreak: false,
    super_tiebreak: false, score_a: '40', score_b: '30', games_a: 1, games_b: 0,
    game_winner: 'TEAM_A', set_winner: null,
  })
  assert.equal(initial.point_history, undefined)
  assert.deepEqual(parsePointHistory(score.point_history), score.point_history)
})

test('point history records tiebreak progression and point reset markers', () => {
  let score = { ...initial, team_a_games: 6, team_b_games: 6 }
  score = awardLivePoint(score, 'TEAM_A')
  assert.deepEqual(score.point_history[0], {
    played_at: score.point_history[0].played_at, server: { team: 'TEAM_A', player: 1 },
    type: 'point', set: 1, game: 13, team: 'TEAM_A', tiebreak: true,
    super_tiebreak: false, score_a: '1', score_b: '0', games_a: 6, games_b: 6,
    game_winner: null, set_winner: null,
  })
  assert.throws(() => parsePointHistory([{ type: 'point', team: 'OTHER' }]), /Neplatn/)
})

test('each point alternates serving teammates regardless of who wins the point', () => {
  for (const serving_team of ['TEAM_A', 'TEAM_B']) {
    for (const serving_player of [1, 2]) {
      let score = { ...initial, serving_team, serving_player }
      for (const winner of ['TEAM_A', 'TEAM_B', 'TEAM_A', 'TEAM_B']) {
        const previous = score
        score = awardLivePoint(score, winner)
        assert.equal(score.serving_team, serving_team)
        assert.equal(score.serving_player, previous.serving_player === 1 ? 2 : 1)
      }
      assert.equal(score.serving_player, serving_player)
    }
  }
})

test('serve statistics belong to the player serving before the point, based on the winning team', () => {
  const servingTeamWins = awardLivePoint(initial, 'TEAM_A')
  assert.equal(servingTeamWins.team_a_player1_serve_points_won, 1)
  assert.equal(servingTeamWins.team_a_player1_serve_points_lost, 0)
  assert.equal(servingTeamWins.serving_player, 2)

  const receivingTeamWins = awardLivePoint(initial, 'TEAM_B')
  assert.equal(receivingTeamWins.team_a_player1_serve_points_won, 0)
  assert.equal(receivingTeamWins.team_a_player1_serve_points_lost, 1)
  assert.equal(receivingTeamWins.team_b_player1_serve_points_won, 0)

  const teammateServes = awardLivePoint({ ...initial, serving_player: 2 }, 'TEAM_B')
  assert.equal(teammateServes.team_a_player2_serve_points_lost, 1)
  assert.equal(teammateServes.team_a_player1_serve_points_lost, 0)
})

test('total points and longest team streaks include points from every set', () => {
  let score = { ...initial }
  for (const winner of ['TEAM_A', 'TEAM_A', 'TEAM_B', 'TEAM_B', 'TEAM_B', 'TEAM_A']) {
    score = awardLivePoint(score, winner, '2026-10-13T10:00:00.000Z')
  }
  assert.equal(score.team_a_total_points_won, 3)
  assert.equal(score.team_b_total_points_won, 3)
  assert.equal(score.team_a_longest_point_streak, 2)
  assert.equal(score.team_b_longest_point_streak, 3)
  assert.equal(score.current_point_streak, 1)
  assert.equal(score.streak_team, 'TEAM_A')
  assert.equal(score.started_at, '2026-10-13T10:00:00.000Z')
  assert.equal(score.finished_at, null)
})

test('break points are recorded for the receiving team as chances, conversions and misses', () => {
  const opportunity = { ...initial, team_a_game_score: 30, team_b_game_score: 40 }
  const converted = awardLivePoint(opportunity, 'TEAM_B')
  assert.equal(converted.team_b_break_points, 1)
  assert.equal(converted.team_b_break_points_converted, 1)
  assert.equal(converted.team_b_break_points_missed, 0)
  assert.equal(converted.team_b_games, 1)

  const missed = awardLivePoint(opportunity, 'TEAM_A')
  assert.equal(missed.team_b_break_points, 1)
  assert.equal(missed.team_b_break_points_converted, 0)
  assert.equal(missed.team_b_break_points_missed, 1)
})

test('manual player rotation stays in the serving team and undo restores the server', () => {
  const before = { ...initial }
  const next = { ...before, ...rotateServingPlayer(before) }
  assert.equal(next.serving_team, 'TEAM_A')
  assert.equal(next.serving_player, 2)
  assert.equal(before.serving_player, 1)
  assert.deepEqual({ ...next, ...before }, initial)
})

test('server cycles through all four players, starting from either team', () => {
  for (const serving_team of ['TEAM_A', 'TEAM_B']) {
    let score = { ...initial, serving_team }
    const seen = new Set()
    for (let game = 0; game < 4; game++) {
      seen.add(`${score.serving_team}:${score.serving_player}`)
      score = { ...score, ...rotateServer(score) }
    }
    assert.equal(seen.size, 4)
    assert.equal(score.serving_team, serving_team)
    assert.equal(score.serving_player, 1)
  }
})

test('6-4 wins a set, resets games and rotates the server', () => {
  const before = { ...initial, team_a_games: 5, team_b_games: 4, team_a_game_score: 40, team_b_game_score: 30 }
  const next = awardLivePoint(before, 'TEAM_A')
  assert.equal(next.team_a_sets, 1)
  assert.equal(next.team_a_games, 0)
  assert.equal(next.team_b_games, 0)
  assert.equal(next.serving_team, 'TEAM_B')
  assert.equal(before.team_a_games, 5)
})

test('6:6 enters a numerical tiebreak and 7:5 ends the set 7:6', () => {
  let score = awardLivePoint({ ...initial, team_a_games: 5, team_b_games: 5, team_a_game_score: 40 }, 'TEAM_A')
  assert.equal(score.team_a_sets, 0)
  score = awardLivePoint({ ...score, team_b_game_score: 40 }, 'TEAM_B')
  assert.equal(score.team_b_games, 6)
  assert.equal(isTiebreak(score), true)
  assert.equal(score.tiebreak_score.a, 0)
  score = awardLivePoint(score, 'TEAM_A')
  assert.equal(score.tiebreak_score.a, 1)
  assert.equal(score.team_a_game_score, 0)
  assert.equal(getPointAnnouncement({ ...score, tiebreak_score: { ...score.tiebreak_score, a: 0 } }, score).en,
    'Point for Team 1. One zero.')
  for (let i = 0; i < 5; i++) score = awardLivePoint(awardLivePoint(score, 'TEAM_B'), 'TEAM_A')
  assert.equal(score.team_a_sets, 0)
  const previous = score
  score = awardLivePoint(score, 'TEAM_A')
  assert.equal(score.team_a_sets, 1)
  assert.equal(score.team_a_games, 0)
  assert.deepEqual(score.completed_sets, [[7, 6]])
  assert.equal(score.tiebreak_score, null)
  assert.match(getPointAnnouncement(previous, score).en, /tiebreak and set/i)
})

test('sets to 7 games use a regular 13th game at 6:6 without starting a tiebreak', () => {
  let score = {
    ...initial,
    set_format: 'seven_games_no_tiebreak',
    team_a_games: 6,
    team_b_games: 6,
  }
  assert.equal(isTiebreak(score), false)
  assert.equal(score.team_a_sets, 0)
  score = awardLivePoint(score, 'TEAM_A')
  assert.equal(score.team_a_game_score, 15)
  assert.equal(score.tiebreak_score, undefined)
  for (let point = 0; point < 3; point++) score = awardLivePoint(score, 'TEAM_A')
  assert.equal(score.team_a_sets, 1)
  assert.equal(score.team_a_games, 0)
  assert.equal(score.team_b_games, 0)
  assert.deepEqual(score.completed_sets, [[7, 6]])
  assert.equal(getMatchWinner(score), null)
})

test('the no-tiebreak format also ends at 7:5', () => {
  let score = {
    ...initial,
    set_format: 'seven_games_no_tiebreak',
    team_a_games: 6,
    team_b_games: 5,
  }
  for (let point = 0; point < 4; point++) score = awardLivePoint(score, 'TEAM_A')
  assert.equal(score.team_a_sets, 1)
  assert.deepEqual(score.completed_sets, [[7, 5]])
})

test('legacy Pro-Set matches retain their 8:8 tiebreak behavior', () => {
  const base = {
    ...initial,
    set_format: 'pro_set',
    third_set_format: 'super_tiebreak',
    team_a_games: 8,
    team_b_games: 7,
    team_b_game_score: 40,
  }
  const tie = awardLivePoint(base, 'TEAM_B')
  assert.deepEqual(tie.tiebreak_score, { a: 0, b: 0, first_team: 'TEAM_B', first_player: 1 })
  let score = tie
  for (let point = 0; point < 7; point++) score = awardLivePoint(score, 'TEAM_A')
  assert.equal(score.team_a_sets, 1)
  assert.equal(score.finished_at !== null, true)
  assert.equal(getMatchWinner(score), 'TEAM_A')
  assert.deepEqual(score.completed_sets, [[9, 8]])
})

test('Super Tiebreak starts at 1:1 sets and wins the third set at 10 by two', () => {
  let score = {
    ...initial,
    third_set_format: 'super_tiebreak',
    team_a_sets: 1,
    team_b_sets: 0,
    completed_sets: [[6, 3]],
    team_a_games: 5,
    team_b_games: 6,
    team_b_game_score: 40,
  }
  score = awardLivePoint(score, 'TEAM_B')
  assert.equal(score.team_a_sets, 1)
  assert.equal(score.team_b_sets, 1)
  assert.equal(score.team_a_games + score.team_b_games, 0)
  assert.deepEqual(score.tiebreak_score, { a: 0, b: 0, first_team: 'TEAM_B', first_player: 1 })

  const decidingPoints = Array.from({ length: 8 }, () => ['TEAM_A', 'TEAM_B']).flat().concat(['TEAM_A', 'TEAM_A'])
  for (const team of decidingPoints) score = awardLivePoint(score, team)
  assert.equal(getMatchWinner(score), 'TEAM_A')
  assert.equal(score.finished_at !== null, true)
  assert.deepEqual(score.completed_sets, [[6, 3], [5, 7], [10, 8]])
})

test('tiebreak extended scores, both modes/teams, stats and server sequence survive snapshots', () => {
  for (const mode of ['golden_point', 'advantage']) {
    for (const team of ['TEAM_A', 'TEAM_B']) {
      const other = team === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A'
      let score = { ...initial, scoring_type: mode, team_a_games: 6, team_b_games: 6,
        service_game_statistics: { team_a_won: 0, team_a_lost: 0, team_b_won: 0, team_b_lost: 0 } }
      for (let i = 0; i < 6; i++) score = awardLivePoint(awardLivePoint(score, team), other)
      const snapshot = structuredClone(score)
      const eightSix = awardLivePoint(awardLivePoint(snapshot, team), team)
      assert.equal(eightSix[team === 'TEAM_A' ? 'team_a_sets' : 'team_b_sets'], 1)
      score = awardLivePoint(score, team)
      assert.equal(score.team_a_sets + score.team_b_sets, 0)
      score = awardLivePoint(score, other)
      assert.equal(score.team_a_sets + score.team_b_sets, 0)
      score = awardLivePoint(awardLivePoint(score, team), team)
      assert.equal(score[team === 'TEAM_A' ? 'team_a_sets' : 'team_b_sets'], 1)
      assert.deepEqual(score.completed_sets, [team === 'TEAM_A' ? [7,6] : [6,7]])
      assert.equal(score.team_a_total_points_won + score.team_b_total_points_won, 16)
      assert.equal(score.team_a_break_points + score.team_b_break_points, 0)
      assert.deepEqual(score.service_game_statistics, initial.service_game_statistics ?? { team_a_won:0, team_a_lost:0, team_b_won:0, team_b_lost:0 })
      assert.deepEqual(snapshot.tiebreak_score, parseTiebreakScore(JSON.parse(JSON.stringify(snapshot.tiebreak_score))))
      assert.equal(snapshot.tiebreak_score.a, 6)
      assert.equal(snapshot.tiebreak_score.b, 6)
      assert.deepEqual({ serving_team: score.serving_team, serving_player: score.serving_player }, rotateServer(initial))
      const finalMatch = awardLivePoint({ ...snapshot, team_a_sets: team === 'TEAM_A' ? 1 : 0,
        team_b_sets: team === 'TEAM_B' ? 1 : 0, tiebreak_score: { ...snapshot.tiebreak_score, a: team === 'TEAM_A' ? 6 : 0, b: team === 'TEAM_B' ? 6 : 0 } }, team, '2026-10-13T20:00:00Z')
      assert.equal(getMatchWinner(finalMatch), team)
      assert.equal(finalMatch.finished_at, '2026-10-13T20:00:00Z')
      assert.equal(score.advantage_team, null)
    }
  }
  const sequence = ['TEAM_A:1','TEAM_B:1','TEAM_B:1','TEAM_A:2','TEAM_A:2','TEAM_B:2','TEAM_B:2','TEAM_A:1','TEAM_A:1']
  for (let total = 0; total < sequence.length; total++) {
    const server = tiebreakServer({ a:total,b:0,first_team:'TEAM_A',first_player:1 })
    assert.equal(`${server.serving_team}:${server.serving_player}`, sequence[total])
  }
  for (const first_team of ['TEAM_A','TEAM_B']) for (const first_player of [1,2]) {
    const first = { serving_team:first_team, serving_player:first_player }
    assert.deepEqual(tiebreakServer({a:0,b:0,first_team,first_player}), first)
    assert.deepEqual(tiebreakServer({a:1,b:0,first_team,first_player}), rotateServer(first))
  }
  assert.throws(() => parseTiebreakScore({ a:-1,b:0,first_team:'TEAM_A',first_player:1 }))
})

test('team 2 sets accumulate and undo snapshot restores games, sets and server', () => {
  const before = { ...initial, team_b_games: 5, team_b_sets: 1, team_b_game_score: 40 }
  const history = [{ ...before }]
  const next = awardLivePoint(before, 'TEAM_B')
  assert.equal(next.team_b_sets, 2)
  assert.deepEqual(history.pop(), before)
  assert.throws(() => awardLivePoint({ ...initial, initial_server_chosen: false }, 'TEAM_A'))
})

test('ordinary points announce the current game score in Slovak and English', () => {
  for (const [team, number] of [['TEAM_A', 1], ['TEAM_B', 2]]) {
    let score = { ...initial }
    for (let point = 0; point < 3; point++) {
      const next = awardLivePoint(score, team)
      const pointScoreSk = ['Pätnásť', 'Tridsať', 'Štyridsať'][point]
      const pointScoreEn = ['Fifteen', 'Thirty', 'Forty'][point]
      assert.deepEqual(getPointAnnouncement(score, next), {
        sk: `Bod pre tím ${number === 1 ? 'jedna' : 'dva'}. ${number === 1 ? pointScoreSk : 'Nula'} ${number === 1 ? 'Nula' : pointScoreSk}.`,
        en: `Point for Team ${number}. ${number === 1 ? pointScoreEn : 'Love'} ${number === 1 ? 'Love' : pointScoreEn}.`,
      })
      score = next
    }
  }
})

test('game and set winners announce the completed game score', () => {
  for (const [team, number] of [['TEAM_A', 1], ['TEAM_B', 2]]) {
    for (const games of [0, 5]) {
      const before = {
        ...initial,
        [team === 'TEAM_A' ? 'team_a_game_score' : 'team_b_game_score']: 40,
        [team === 'TEAM_A' ? 'team_a_games' : 'team_b_games']: games,
      }
      const updated = awardLivePoint(before, team)
      const winner = number === 1 ? 'tím jedna' : 'tím dva'
      const gamesA = team === 'TEAM_A' ? games + 1 : 0
      const gamesB = team === 'TEAM_B' ? games + 1 : 0
      assert.deepEqual(getPointAnnouncement(before, updated), {
        sk: `Gem ${winner}. Stav gemov: ${gamesA === 1 ? 'jeden' : gamesA === 6 ? 'šesť' : 'nula'} ${gamesB === 1 ? 'jeden' : gamesB === 6 ? 'šesť' : 'nula'} pre ${winner}.`,
        en: `Game for Team ${number}. Game score: ${gamesA === 1 ? 'one' : gamesA === 6 ? 'six' : 'zero'} ${gamesB === 1 ? 'one' : gamesB === 6 ? 'six' : 'zero'} for Team ${number}.`,
      })
    }
  }
})

test('tied completed game scores are announced without assigning them to either team', () => {
  for (const winner of ['TEAM_A', 'TEAM_B']) {
    for (const games of [1, 2, 3, 4, 5]) {
      const before = {
        ...initial,
        team_a_games: winner === 'TEAM_A' ? games - 1 : games,
        team_b_games: winner === 'TEAM_B' ? games - 1 : games,
        [winner === 'TEAM_A' ? 'team_a_game_score' : 'team_b_game_score']: 40,
      }
      const updated = awardLivePoint(before, winner)
      const announcement = getPointAnnouncement(before, updated)
      const scoreSk = ['nula', 'jeden', 'dva', 'tri', 'štyri', 'päť'][games]
      const scoreEn = ['zero', 'one', 'two', 'three', 'four', 'five'][games]
      assert.deepEqual(announcement, {
        sk: `Gem ${winner === 'TEAM_A' ? 'tím jedna' : 'tím dva'}. Stav gemov: ${scoreSk} ${scoreSk}.`,
        en: `Game for Team ${winner === 'TEAM_A' ? 1 : 2}. Game score: ${scoreEn} ${scoreEn}.`,
      })
      assert.equal(isPointAnnouncement(announcement.sk), true)
      assert.equal(isPointAnnouncement(announcement.en), true)
    }
  }
})

test('deuce, golden point, advantage and tiebreak announcements include the score', () => {
  const evenScore = { ...initial, team_a_game_score: 30, team_b_game_score: 40 }
  const goldenDeuce = awardLivePoint({ ...evenScore, scoring_type: 'golden_point' }, 'TEAM_A')
  assert.equal(getPointAnnouncement(evenScore, goldenDeuce).sk, 'Bod pre tím jedna. Zlatá loptička.')
  const advantageDeuce = awardLivePoint({ ...evenScore, scoring_type: 'advantage' }, 'TEAM_A')
  assert.equal(getPointAnnouncement(evenScore, advantageDeuce).sk, 'Bod pre tím jedna. Zhoda.')
  const advantage = awardLivePoint({ ...initial, scoring_type: 'advantage', team_a_game_score: 40, team_b_game_score: 40 }, 'TEAM_A')
  assert.equal(getPointAnnouncement({ ...initial, scoring_type: 'advantage', team_a_game_score: 40, team_b_game_score: 40 }, advantage).sk,
    'Bod pre tím jedna. Výhoda pre tím jedna.')

  const tiebreak = {
    ...initial, team_a_games: 6, team_b_games: 6,
    tiebreak_score: { a: 3, b: 1, first_team: 'TEAM_A', first_player: 1 },
  }
  assert.equal(getPointAnnouncement(tiebreak, awardLivePoint(tiebreak, 'TEAM_A')).sk,
    'Bod pre tím jedna. Štyri jeden.')
  const tiebreakPoint = {
    ...tiebreak,
    tiebreak_score: { ...tiebreak.tiebreak_score, a: 6, b: 5 },
  }
  assert.equal(getPointAnnouncement(tiebreakPoint, awardLivePoint(tiebreakPoint, 'TEAM_A')).sk,
    'Tajbrejk a set pre tím jedna. Sedem päť.')
  for (const phrase of [
    'Bod pre tím jedna. Pätnásť nula.',
    'Gem tím jedna. Stav gemov: tri dva pre tím jedna.',
    'Gem tím jedna. Stav gemov: jeden jeden.',
    'Tajbrejk a set pre tím dva. Sedem päť.',
    'Point for Team 1. Fifteen love.',
    'Game for Team 1. Game score: three two for Team 1.',
    'Game for Team 1. Game score: one one.',
  ]) assert.equal(isPointAnnouncement(phrase), true, phrase)
  assert.equal(isPointAnnouncement('Bod pre tím jedna. Niečo iné.'), false)
})

test('Realtime echoes, undo and reset are not announced as awarded points', () => {
  const next = awardLivePoint(initial, 'TEAM_A')
  assert.equal(getPointAnnouncement(next, next), null)
  assert.equal(getPointAnnouncement(next, initial), null)
  assert.equal(getPointAnnouncement({ ...initial, team_a_game_score: 40 }, initial), null)
})

test('two sets end the match with exact serve-based player and set statistics', () => {
  for (const team of ['TEAM_A', 'TEAM_B']) {
    let score = { ...initial }
    for (let point = 0; point < 48; point++) {
      score = awardLivePoint(score, team, '2026-10-13T10:00:00.000Z')
      assert.equal(getMatchWinner(score), point < 47 ? null : team)
    }
    assert.deepEqual(score.completed_sets, team === 'TEAM_A' ? [[6, 0], [6, 0]] : [[0, 6], [0, 6]])
    assert.equal(score[team === 'TEAM_A' ? 'team_a_total_points_won' : 'team_b_total_points_won'], 48)
    assert.equal(score.finished_at, score.started_at)
    const servicePoints = [
      score.team_a_player1_serve_points_won, score.team_a_player1_serve_points_lost,
      score.team_a_player2_serve_points_won, score.team_a_player2_serve_points_lost,
      score.team_b_player1_serve_points_won, score.team_b_player1_serve_points_lost,
      score.team_b_player2_serve_points_won, score.team_b_player2_serve_points_lost,
    ].reduce((sum, count) => sum + count, 0)
    assert.equal(servicePoints, 48)
    const restored = JSON.parse(JSON.stringify(score))
    assert.equal(getMatchWinner(restored), team)
    assert.throws(() => awardLivePoint(restored, 'TEAM_A'), /finished/)
  }
})

test('a finished match stores elapsed time endpoints and undo can restore a prior snapshot', () => {
  let score = { ...initial }
  const start = '2026-10-13T10:00:00.000Z'
  const finish = '2026-10-13T11:30:45.000Z'
  for (let point = 0; point < 47; point++) score = awardLivePoint(score, 'TEAM_A', start)
  const history = [{ ...score }]
  assert.equal(score.finished_at, null)
  score = awardLivePoint(score, 'TEAM_A', finish)
  assert.equal(score.started_at, start)
  assert.equal(score.finished_at, finish)
  const seconds = (Date.parse(score.finished_at) - Date.parse(score.started_at)) / 1000
  assert.equal(seconds, 5445)
  const restored = history.pop()
  assert.ok(restored)
  assert.equal(restored.finished_at, null)
  assert.notEqual(restored.team_a_total_points_won, score.team_a_total_points_won)
})

test('a 2-1 match records three sets and player attribution is not guessed', () => {
  let score = { ...initial }
  for (const team of ['TEAM_A', 'TEAM_B', 'TEAM_A']) {
    for (let point = 0; point < 24; point++) score = awardLivePoint(score, team)
  }
  assert.equal(getMatchWinner(score), 'TEAM_A')
  assert.deepEqual(score.completed_sets, [[6, 0], [0, 6], [6, 0]])
  const servicePoints = [
    score.team_a_player1_serve_points_won, score.team_a_player1_serve_points_lost,
    score.team_a_player2_serve_points_won, score.team_a_player2_serve_points_lost,
    score.team_b_player1_serve_points_won, score.team_b_player1_serve_points_lost,
    score.team_b_player2_serve_points_won, score.team_b_player2_serve_points_lost,
  ].reduce((sum, count) => sum + count, 0)
  assert.equal(servicePoints, 72)
  assert.deepEqual(initial.completed_sets, [])
})
