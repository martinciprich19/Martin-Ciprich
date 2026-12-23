import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { loadBindings, transform } from 'next/dist/build/swc/index.js'

test('adding a court while pairing preserves the pairing fields and selects the new court', async () => {
  await loadBindings()
  const source = await readFile(new URL('../components/arena-kiosk-devices.tsx', import.meta.url), 'utf8')
  const { code } = await transform(source, {
    filename: 'arena-kiosk-devices.tsx',
    jsc: { parser: { syntax: 'typescript', tsx: true }, transform: { react: { runtime: 'automatic' } } },
    module: { type: 'commonjs' },
  })
  for (const shouldFail of [false, true]) {
    const exports = {}
    const updates = new Map()
    const calls = []
    let hook = 0
    const element = (type, props) => ({ type, props })
    vm.runInNewContext(code, {
      exports, console: { error() {} },
      require: name => {
        if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element }
        if (name === 'react') return {
          useState: initial => {
            const index = hook++
            const values = { 1: 'Tablet', 3: 'ABCDEF12', 8: 'Nový kurt', 9: true }
            return [Object.hasOwn(values, index) ? values[index] : initial, value => updates.set(index, value)]
          },
          useCallback: fn => fn, useEffect() {},
        }
        if (name === '@/lib/errors') return { getErrorMessage: error => error.message }
        if (name === '@/components/device-telemetry-status') return { DeviceTelemetryStatus: 'DeviceTelemetryStatus' }
        if (name === '@/lib/supabase/client') return { createClient: () => ({}) }
        throw new Error(`Unexpected import: ${name}`)
      },
    })
    const tree = exports.ArenaKioskDevices({
      arenaId: '1', courts: [], courtSaving: false,
      onCreateCourt: async name => {
        calls.push(name)
        if (shouldFail) throw new Error('Kurt s týmto názvom už v aréne existuje.')
        return { id: 7, name, is_active: true }
      },
    })
    const forms = tree.props.children.filter(child => child?.type === 'form')
    assert.equal(forms.length, 2)
    await forms[1].props.onSubmit({ preventDefault() {} })
    assert.deepEqual(calls, ['Nový kurt'])
    assert.equal(updates.has(1), false, 'device name stays unchanged')
    assert.equal(updates.has(3), false, 'pairing code stays unchanged')
    if (shouldFail) {
      assert.match(updates.get(7), /už v aréne existuje/)
      assert.equal(updates.has(2), false)
    } else {
      assert.equal(updates.get(2), '7')
      assert.equal(updates.get(8), '')
      assert.equal(updates.get(9), false)
    }
  }
})
