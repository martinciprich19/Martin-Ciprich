export type AmericanoTeam = 'TEAM_A' | 'TEAM_B'
export type AmericanoServer = { team: AmericanoTeam; player: 1 | 2 }
export type AmericanoScore = {
  firstServer: AmericanoServer | null
  points: AmericanoTeam[]
  rules?: 'first_to_13' | 'first_to_15_tiebreak'
}

export function parseAmericanoScore(value: unknown): AmericanoScore {
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || !('firstServer' in value) || !('points' in value)
    || ('rules' in value && value.rules !== 'first_to_13' && value.rules !== 'first_to_15_tiebreak')
    || !Array.isArray(value.points) || value.points.length > ('rules' in value && value.rules === 'first_to_15_tiebreak' ? 29 : 'rules' in value && value.rules === 'first_to_13' ? 25 : 12)
    || value.points.some((team: unknown) => team !== 'TEAM_A' && team !== 'TEAM_B')
    || (value.firstServer === null && value.points.length !== 0)) {
    throw new Error('Neplatné uložené skóre Americano zápasu.')
  }
  const first = value.firstServer
  const rules: Pick<AmericanoScore, 'rules'> = 'rules' in value && (value.rules === 'first_to_13' || value.rules === 'first_to_15_tiebreak') ? { rules: value.rules } : {}
  if (first === null) return { ...rules, firstServer: null, points: [...value.points] }
  if (typeof first !== 'object' || Array.isArray(first) || !('team' in first) || !('player' in first)
    || (first.team !== 'TEAM_A' && first.team !== 'TEAM_B') || (first.player !== 1 && first.player !== 2)) {
    throw new Error('Neplatné uložené skóre Americano zápasu.')
  }
  const score: AmericanoScore = { ...rules, firstServer: { team: first.team, player: first.player }, points: [...value.points] }
  try { getAmericanoState(score) } catch { throw new Error('Neplatné uložené skóre Americano zápasu.') }
  return score
}

export function getAmericanoState(score: AmericanoScore) {
  if ((score.rules !== undefined && score.rules !== 'first_to_13' && score.rules !== 'first_to_15_tiebreak')
    || score.points.length > (score.rules === 'first_to_15_tiebreak' ? 29 : score.rules === 'first_to_13' ? 25 : 12)
    || score.points.some((team) => team !== 'TEAM_A' && team !== 'TEAM_B')) {
    throw new Error('Neplatná história bodov Americano zápasu.')
  }
  const first = score.firstServer
  if (first === null) {
    if (score.points.length) throw new Error('Najprv vylosuj úvodné podanie.')
    return { a: 0, b: 0, complete: false, server: null, winner: null }
  }
  if ((first.team !== 'TEAM_A' && first.team !== 'TEAM_B') || (first.player !== 1 && first.player !== 2)) {
    throw new Error('Neplatné úvodné podanie Americano zápasu.')
  }
  const a = score.points.filter((team) => team === 'TEAM_A').length
  const b = score.points.length - a
  const target = score.rules === 'first_to_15_tiebreak' ? 15 : score.rules === 'first_to_13' ? 13 : null
  const complete = target === null ? score.points.length === 12 : a === target || b === target
  if (target !== null
    && (a > target || b > target || (complete && score.points.at(-1) !== (a === target ? 'TEAM_A' : 'TEAM_B')))) {
    throw new Error('Neplatná história bodov Americano zápasu.')
  }
  const rotations = (score.rules === 'first_to_15_tiebreak'
    ? Math.floor((score.points.length + 1) / 2)
    : Math.floor(score.points.length / 2)) % 4
  const server: AmericanoServer = {
    team: rotations % 2 === 0 ? first.team : first.team === 'TEAM_A' ? 'TEAM_B' : 'TEAM_A',
    player: rotations < 2 ? first.player : first.player === 1 ? 2 : 1,
  }
  return {
    a, b, complete,
    server: complete ? null : server,
    winner: !complete || a === b ? null : a > b ? 'TEAM_A' as const : 'TEAM_B' as const,
  }
}

export function addAmericanoPoint(score: AmericanoScore, team: AmericanoTeam): AmericanoScore {
  if (team !== 'TEAM_A' && team !== 'TEAM_B') throw new Error('Neplatný tím.')
  const state = getAmericanoState(score)
  if (state.complete) throw new Error('Americano zápas sa už skončil.')
  if (!state.server) throw new Error('Najprv vylosuj úvodné podanie.')
  return { ...score, points: [...score.points, team] }
}

export function removeAmericanoPoint(score: AmericanoScore, team: AmericanoTeam): AmericanoScore {
  getAmericanoState(score)
  const index = score.points.lastIndexOf(team)
  if (index < 0) throw new Error('Tento tím nemá bod na odobratie.')
  return { ...score, points: score.points.filter((_, position) => position !== index) }
}

export function getAmericanoStatistics(score: AmericanoScore) {
  getAmericanoState(score)
  const teams = {
    TEAM_A: { points: 0, longestStreak: 0, servers: [{ won: 0, lost: 0 }, { won: 0, lost: 0 }] },
    TEAM_B: { points: 0, longestStreak: 0, servers: [{ won: 0, lost: 0 }, { won: 0, lost: 0 }] },
  }
  let previous: AmericanoTeam | null = null
  let streak = 0
  const timeline = score.points.map((team, index) => {
    const server = getAmericanoState({ ...score, points: score.points.slice(0, index) }).server
    if (!server) throw new Error('V histórii zápasu chýba podávajúci hráč.')
    teams[team].points++
    streak = previous === team ? streak + 1 : 1
    previous = team
    teams[team].longestStreak = Math.max(teams[team].longestStreak, streak)
    const serverStats = teams[server.team].servers[server.player - 1]
    if (server.team === team) serverStats.won++
    else serverStats.lost++
    return { team, server, a: teams.TEAM_A.points, b: teams.TEAM_B.points }
  })
  return { teams, timeline }
}
