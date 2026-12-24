import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('match settings keep the standard set format without offering a choice', async () => {
  const source = await readFile(new URL('../components/scoring-mode-dialog.tsx', import.meta.url), 'utf8')
  assert.match(source, /set_format:\s*'standard'/)
  assert.doesNotMatch(source, /name="set-format"|seven_games_no_tiebreak/)
  assert.match(source, /name="serve-rotation"/)
  assert.match(source, /name="scoring-mode"/)
  assert.match(source, /name="third-set-format"/)
  assert.match(source, /onConfirm\(settings\)/)
})
