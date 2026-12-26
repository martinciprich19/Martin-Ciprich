import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('Americano creates its own format without ordinary match settings', async () => {
  const source = await readFile(new URL('../components/match-start-view.tsx', import.meta.url), 'utf8')
  assert.match(source, /setAmericanoOpen\(true\)/)
  const americanoBranch = source.split('if (americanoOpen) return <>')[1].split('const cardClass')[0]
  assert.match(americanoBranch, /onReady=\{\(names\) => void startAmericano\(names\)\}/)
  assert.doesNotMatch(americanoBranch, /ScoringModeDialog|startQuickGame/)
  assert.match(source, /americano_score: \{ rules: 'first_to_15_tiebreak', firstServer: null, points: \[\] \}/)
  assert.match(source, /<MatchFormatRouter/)
  assert.match(source, /challenge_id: null/)
  const setup = await readFile(new URL('../components/americano-match-setup.tsx', import.meta.url), 'utf8')
  assert.match(setup, /getRivaProfilePath\(result\.data, window\.location\.origin\)/)
  assert.match(setup, /names\.some\(\(name\) => !name\)/)
  assert.match(setup, /player\.profileId === id/)
  assert.match(setup, /scanner\?\.destroy\(\)/)
  assert.match(setup, /grid items-start gap-5 md:grid-cols-2/)
  assert.match(setup, /fixed inset-0 z-50.*md:static/)
  const dutch = await readFile(new URL('../lib/i18n/sport-dutch.ts', import.meta.url), 'utf8')
  assert.match(dutch, /'Americano – Štefanský turnaj':/)
  assert.match(dutch, /'Zapísať hráčov':/)
})
