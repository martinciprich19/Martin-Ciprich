'use client'

import { useLanguage } from '@/components/language-provider'
import { getAmericanoStatistics, type AmericanoScore } from '@/lib/americano-scoring'

export function AmericanoMatchStatistics({ score, names }: {
  score: AmericanoScore
  names: [[string, string], [string, string]]
}) {
  const { t } = useLanguage()
  const { teams, timeline } = getAmericanoStatistics(score)
  return <section className="match-statistics" aria-label={t('Štatistiky zápasu', 'Match statistics')}>
    <h2 className="text-center text-xl font-black">{t('Štatistiky zápasu', 'Match statistics')}</h2>
    <div className="result-comparison mt-4">
      <div role="table" aria-label={t('Štatistiky zápasu', 'Match statistics')}>
        {[
          { label: t('Získané body', 'Points won'), a: teams.TEAM_A.points, b: teams.TEAM_B.points },
          { label: t('Najdlhšia séria bodov', 'Longest point streak'), a: teams.TEAM_A.longestStreak, b: teams.TEAM_B.longestStreak },
        ].map((row) => <div key={row.label} className="result-stat-row" role="row">
          <span role="cell" className="result-stat-value">{row.a}</span>
          <span role="rowheader" className="result-stat-label">{row.label}</span>
          <span role="cell" className="result-stat-value result-stat-value-b">{row.b}</span>
        </div>)}
      </div>
    </div>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      {(['TEAM_A', 'TEAM_B'] as const).map((team, teamIndex) => <section key={team} className="result-comparison">
        <h3 className="font-bold">{t('Tím', 'Team')} {teamIndex + 1} · {t('Body pri podaní', 'Points on serve')}</h3>
        {teams[team].servers.map((server, index) => <p key={index} className="mt-2 text-sm">
          {names[teamIndex][index]}: {server.won} / {server.won + server.lost}
        </p>)}
      </section>)}
    </div>
    <details className="result-point-history mt-4">
      <summary>{t('Priebeh bod po bode', 'Point-by-point timeline')} · {timeline.length}{score.rules === 'first_to_13' ? '' : ' / 12'}</summary>
      <ol className="result-point-history-content">
        {timeline.map((entry, index) => <li key={index} className="py-1 text-sm">
          {index + 1}. {entry.a}:{entry.b} · {t('Tím', 'Team')} {entry.team === 'TEAM_A' ? 1 : 2}
          {' · '}{t('Podáva', 'Serving')}: {names[entry.server.team === 'TEAM_A' ? 0 : 1][entry.server.player - 1]}
        </li>)}
      </ol>
    </details>
  </section>
}
