import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import { loadBindings, transform } from 'next/dist/build/swc/index.js'

const require = createRequire(import.meta.url)

async function componentHarness(file, name, dependencies) {
  const states = []
  const refs = []
  let stateIndex = 0
  let refIndex = 0
  const react = {
    useState(initial) {
      const index = stateIndex++
      if (!(index in states)) states[index] = initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useRef(initial) {
      const index = refIndex++
      return refs[index] ??= { current: initial }
    },
  }
  const source = await readFile(new URL(`../components/${file}`, import.meta.url), 'utf8')
  await loadBindings()
  const { code: compiled } = await transform(source, {
    filename: file,
    jsc: { parser: { syntax: 'typescript', tsx: true }, transform: { react: { runtime: 'automatic' } } },
    module: { type: 'commonjs' },
  })
  const exports = {}
  vm.runInNewContext(compiled, {
    exports, crypto: globalThis.crypto, console: { error() {} },
    require(id) {
      if (id === 'react') return react
      if (id === 'react/jsx-runtime') return require(id)
      if (id in dependencies) return dependencies[id]
      throw new Error(`Unexpected dependency ${id}`)
    },
  })
  return () => {
    stateIndex = 0
    refIndex = 0
    return exports[name]()
  }
}

function elements(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap(node => elements(node, predicate))
  if (!tree || typeof tree !== 'object' || !tree.props) return []
  return [...(predicate(tree) ? [tree] : []), ...elements(tree.props.children, predicate)]
}
const find = (tree, type) => elements(tree, node => node.type === type)[0]
const message = (tree, role) => elements(tree, node => node.props.role === role)
const getErrorMessage = (error, fallback) => error?.message ?? fallback

test('player report form preserves failed submissions, locks requests and safely retries', async () => {
  const calls = []
  let finish
  const render = await componentHarness('bug-report-form.tsx', 'BugReportForm', {
    '@/components/language-provider': { useLanguage: () => ({ t: (sk, en) => en ?? sk }) },
    '@/lib/errors': { getErrorMessage },
    '@/lib/supabase/client': { createClient: () => ({ rpc: (name, args) => {
      calls.push({ name, args })
      return new Promise(resolve => { finish = resolve })
    } }) },
  })
  let tree = render()
  find(tree, 'input').props.onChange({ target: { value: '  Button broken  ' } })
  find(tree, 'textarea').props.onChange({ target: { value: '  Clicking save does nothing.  ' } })
  tree = render()
  const submit = () => find(render(), 'form').props.onSubmit({ preventDefault() {} })
  const pending = submit()
  await submit()
  assert.equal(calls.length, 1, 'Double submit must not create concurrent requests')
  assert.equal(calls[0].name, 'submit_app_bug_report')
  assert.equal(calls[0].args.p_title, 'Button broken')
  assert.equal(calls[0].args.p_description, 'Clicking save does nothing.')
  assert.equal(find(render(), 'button').props.disabled, true)
  finish({ error: { message: 'Network failed' } })
  await pending
  tree = render()
  assert.equal(find(tree, 'input').props.value, '  Button broken  ')
  assert.equal(message(tree, 'alert')[0].props.children, 'Network failed')
  assert.equal(message(tree, 'status').length, 0)
  const retry = submit()
  assert.equal(calls[1].args.p_id, calls[0].args.p_id, 'Retry must use the same request ID')
  finish({ error: null })
  await retry
  tree = render()
  assert.equal(find(tree, 'input').props.value, '')
  assert.equal(find(tree, 'textarea').props.value, '')
  assert.equal(message(tree, 'alert').length, 0)
  assert.match(message(tree, 'status')[0].props.children, /sent to the app administrator/)
  find(tree, 'input').props.onChange({ target: { value: 'Another bug' } })
  find(tree, 'textarea').props.onChange({ target: { value: 'A new report description' } })
  const next = submit()
  assert.notEqual(calls[2].args.p_id, calls[1].args.p_id)
  finish({ error: null })
  await next
})

test('admin report list uses paginated private reads and reports failed status changes', async () => {
  const report = { id: 'report-id', reporter_id: null, title: '<script>not executable</script>',
    description: 'First line\nSecond line', status: 'new', created_at: '2026-11-13T10:00:00Z', resolved_at: null }
  let fetcher
  let key
  let mutations = 0
  let rpcError = null
  const calls = []
  const query = {
    select(...args) { calls.push(['select', ...args]); return this },
    eq(...args) { calls.push(['eq', ...args]); return this },
    order(...args) { calls.push(['order', ...args]); return this },
    async range(...args) { calls.push(['range', ...args]); return { data: [report], count: 51, error: null } },
  }
  const render = await componentHarness('super-admin-bug-reports.tsx', 'SuperAdminBugReports', {
    swr: (nextKey, nextFetcher) => {
      key = nextKey; fetcher = nextFetcher
      return { data: { reports: [report], count: 51 }, error: null, isLoading: false, mutate: async () => { mutations++ } }
    },
    '@/lib/errors': { getErrorMessage },
    '@/lib/supabase/client': { createClient: () => ({
      from(table) { assert.equal(table, 'app_bug_reports'); return query },
      async rpc(name, args) { calls.push(['rpc', name, args]); return { error: rpcError } },
    }) },
  })
  let tree = render()
  assert.equal(find(tree, 'h3').props.children, report.title, 'Report content remains React text, not raw HTML')
  await fetcher()
  assert.deepEqual(calls.find(call => call[0] === 'range'), ['range', 0, 49])
  assert.equal(calls.find(call => call[0] === 'select')[2].count, 'exact')
  const resolveButton = () => elements(render(), node => node.type === 'button' && node.props.children === 'Označiť ako vyriešené')[0]
  rpcError = { message: 'Permission denied' }
  resolveButton().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(message(render(), 'alert')[0].props.children, 'Permission denied')
  assert.equal(mutations, 0)
  rpcError = null
  resolveButton().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mutations, 1)
  assert.equal(message(render(), 'alert').length, 0)
  const rpc = calls.find(call => call[0] === 'rpc')
  assert.equal(rpc[1], 'super_admin_set_bug_report_status')
  assert.equal(rpc[2].p_status, 'resolved')
  elements(render(), node => node.type === 'button' && node.props.children === 'Ďalšie')[0].props.onClick()
  render()
  assert.equal(key[2], 50)
  await fetcher()
  assert.deepEqual(calls.at(-1), ['range', 50, 99])
  find(render(), 'select').props.onChange({ target: { value: 'new' } })
  render()
  assert.equal(key[1], 'new')
  assert.equal(key[2], 0, 'Changing filters resets pagination')
  await fetcher()
  assert.ok(calls.some(call => call[0] === 'eq' && call[1] === 'status' && call[2] === 'new'))
})
