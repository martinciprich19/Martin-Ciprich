import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import postcss from 'postcss'

test('live scoring statistics have their own full-screen scroll area and return button', async () => {
  const [view, cssSource] = await Promise.all([
    readFile(new URL('../components/match-view.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../app/globals.css', import.meta.url), 'utf8'),
  ])
  const css = postcss.parse(cssSource)
  const panel = css.nodes.find((node) => node.type === 'rule' && node.selector === '.live-court .court-live-statistics')
  const header = css.nodes.find((node) => node.type === 'rule' && node.selector === '.court-live-statistics-header')
  const declarations = (rule) => Object.fromEntries(rule.nodes.filter((node) => node.type === 'decl').map((node) => [node.prop, node.value]))
  assert.ok(panel)
  assert.ok(header)
  assert.equal(declarations(panel).position, 'fixed')
  assert.equal(declarations(panel).inset, '0')
  assert.equal(declarations(panel)['overflow-y'], 'auto')
  assert.equal(declarations(header).position, 'sticky')
  assert.match(view, /id="live-match-statistics" className="court-live-statistics"[^>]*tabIndex=\{0\}/)
  assert.match(view, /onClick=\{\(\) => setShowLiveStatistics\(false\)\}>\{t\('Späť na zápas', 'Back to match'\)\}/)
  assert.match(view, /id="spectator-match-statistics"/)
})
