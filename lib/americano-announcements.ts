import { getAmericanoState, type AmericanoScore } from './americano-scoring'

export type AmericanoNames = [[string, string], [string, string]]

export function getAmericanoAnnouncements(score: AmericanoScore, names: AmericanoNames) {
  const state = getAmericanoState(score)
  const skScore = `Skóre ${state.a} ku ${state.b}.`
  const enScore = `Score ${state.a} to ${state.b}.`
  const serverName = state.server
    ? names[state.server.team === 'TEAM_A' ? 0 : 1][state.server.player - 1]
    : null
  const serveSk = serverName ? ` Podáva ${serverName}.` : ''
  const serveEn = serverName ? ` ${serverName} serves.` : ''
  const winners = state.winner ? names[state.winner === 'TEAM_A' ? 0 : 1] : null
  return {
    point: { sk: skScore, en: enScore },
    pointWithServe: { sk: skScore + serveSk, en: enScore + serveEn },
    removed: { sk: `Bod bol odobratý. ${skScore}`, en: `Point removed. ${enScore}` },
    removedWithServe: { sk: `Bod bol odobratý. ${skScore}${serveSk}`, en: `Point removed. ${enScore}${serveEn}` },
    result: !state.complete ? null : winners
      ? { sk: `Víťazmi sú ${winners[0]} a ${winners[1]}. ${skScore}`, en: `The winners are ${winners[0]} and ${winners[1]}. ${enScore}` }
      : { sk: `Zápas sa skončil remízou. ${skScore}`, en: `The match is a draw. ${enScore}` },
  }
}
