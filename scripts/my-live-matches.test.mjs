import assert from 'node:assert/strict'
import test from 'node:test'
import { myLiveMatchIds } from '../lib/my-live-matches.ts'

const emptyRoster = {
  team_a_player1_id: null, team_a_player2_id: null,
  team_b_player1_id: null, team_b_player2_id: null,
}
const emptyChallenge = {
  challenger_1_id: null, challenger_2_id: null,
  challenged_1_id: null, challenged_2_id: null,
}

test('identifies registered QR players in every position by ID', () => {
  const positions = Object.keys(emptyRoster)
  const matches = positions.map((position, index) => ({
    ...emptyRoster, id: `match-${index}`, challenge_id: null, [position]: index % 2 ? '42' : 42,
  }))
  matches.push({ ...emptyRoster, id: 'other', challenge_id: null, team_a_player1_id: 43 })
  assert.deepEqual(myLiveMatchIds(42, matches, []), positions.map((_, index) => `match-${index}`))
})

test('identifies challenge players in every position without relying on names', () => {
  const positions = Object.keys(emptyChallenge)
  const challenges = positions.map((position, index) => ({
    ...emptyChallenge, id: `challenge-${index}`, [position]: index % 2 ? '42' : 42,
  }))
  const matches = challenges.map((challenge) => ({
    ...emptyRoster, id: `match-${challenge.id}`, challenge_id: challenge.id,
  }))
  challenges.push({ ...emptyChallenge, id: 'other', challenged_1_id: 43 })
  matches.push({ ...emptyRoster, id: 'not-mine', challenge_id: 'other' })
  matches.push({ ...emptyRoster, id: 'anonymous', challenge_id: null })
  assert.deepEqual(myLiveMatchIds('42', matches, challenges), positions.map((_, index) => `match-challenge-${index}`))
})

test('does not duplicate a match when the player occurs in both rosters', () => {
  const match = { ...emptyRoster, id: 'both', challenge_id: '7', team_b_player2_id: 42 }
  const challenge = { ...emptyChallenge, id: 7, challenger_1_id: 42 }
  assert.deepEqual(myLiveMatchIds(42, [match], [challenge]), ['both'])
})
