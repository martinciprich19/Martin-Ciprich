import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const player = '00000000-0000-0000-0000-000000000001'
const other = '00000000-0000-0000-0000-000000000002'
const admin = '00000000-0000-0000-0000-000000000003'
const reportId = '10000000-0000-0000-0000-000000000001'
const title = 'Nefunguje tlačidlo'
const description = 'V nastaveniach po kliknutí na tlačidlo nič nenastane.'

test('bug report submission, privacy, retries, resolution and account deletion', async suite => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      insert into auth.users values ('${player}'), ('${other}'), ('${admin}');
      create function auth.jwt() returns jsonb language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
      $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid; $$;
      grant usage on schema auth to authenticated;
      create function public.is_super_admin() returns boolean language sql stable as $$
        select coalesce(auth.jwt()->'app_metadata'->>'role' = 'super_admin', false);
      $$;
      create table public.super_admin_audit_log (
        actor_id uuid references auth.users(id), action text, target_type text, target_id text, details jsonb
      );
      revoke all on public.super_admin_audit_log from authenticated, anon;
    `)
    await db.exec(await readFile(new URL('093_app_bug_reports.sql', import.meta.url), 'utf8'))
    async function login(id, appRole = 'player', userRole = 'player') {
      await db.exec('reset role')
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({
        sub: id, app_metadata: { role: appRole }, user_metadata: { role: userRole },
      })])
      await db.exec('set role authenticated')
    }
    const submit = (id = reportId, name = title, body = description) =>
      db.query('select public.submit_app_bug_report($1,$2,$3) as id', [id, name, body])
    const status = (value, id = reportId) =>
      db.query('select public.super_admin_set_bug_report_status($1,$2)', [id, value])

    await suite.test('anonymous callers cannot submit or access reports', async () => {
      await db.exec('set role anon')
      await assert.rejects(submit(), /permission denied/)
      await assert.rejects(db.query('select * from public.app_bug_reports'), /permission denied/)
      await assert.rejects(status('resolved'), /permission denied/)
      await login(null)
      await assert.rejects(submit(), /prihlásený/)
    })
    await suite.test('valid submission uses authenticated identity and trims text', async () => {
      await login(player)
      assert.equal((await submit(reportId, ` ${title} `, ` ${description} `)).rows[0].id, reportId)
      assert.deepEqual((await db.query('select * from public.app_bug_reports')).rows, [])
      await login(admin, 'super_admin')
      const row = (await db.query('select * from public.app_bug_reports')).rows[0]
      assert.equal(row.reporter_id, player)
      assert.equal(row.title, title)
      assert.equal(row.description, description)
      assert.equal(row.status, 'new')
      assert.equal(row.resolved_at, null)
    })
    await suite.test('retries are idempotent and cannot overwrite a report', async () => {
      await login(player)
      await submit()
      await assert.rejects(submit(reportId, 'Iný názov'), /už používa/)
      await login(other)
      await assert.rejects(submit(), /už používa/)
      await login(admin, 'super_admin')
      assert.equal((await db.query('select count(*)::int as n from public.app_bug_reports')).rows[0].n, 1)
    })
    await suite.test('migration can be reapplied without losing reports or changing access', async () => {
      await db.exec('reset role')
      const before = (await db.query('select * from public.app_bug_reports order by id')).rows
      await db.exec(await readFile(new URL('093_app_bug_reports.sql', import.meta.url), 'utf8'))
      assert.deepEqual((await db.query('select * from public.app_bug_reports order by id')).rows, before)
      await login(player)
      await submit()
      assert.deepEqual((await db.query('select * from public.app_bug_reports')).rows, [])
      await assert.rejects(status('resolved'), /Super Admin access required/)
      await login(admin, 'super_admin')
      assert.equal((await db.query('select count(*)::int as n from public.app_bug_reports')).rows[0].n, 1)
    })
    await suite.test('server validates required fields and exact length boundaries', async () => {
      await login(player)
      for (const [name, body] of [[null, description], [title, null], ['  ', description],
        ['xx', description], ['x'.repeat(151), description], [title, 'x'.repeat(9)], [title, 'x'.repeat(5001)]]) {
        await assert.rejects(submit('10000000-0000-0000-0000-000000000002', name, body), /Vyplň/)
      }
      await assert.rejects(submit(null), /Vyplň/)
      await submit('10000000-0000-0000-0000-000000000002', 'xxx', 'x'.repeat(10))
      await submit('10000000-0000-0000-0000-000000000003', 'x'.repeat(150), 'x'.repeat(5000))
    })
    await suite.test('other players and user_metadata cannot grant access or edit status', async () => {
      for (const role of ['player', 'admin']) {
        await login(other, role, 'super_admin')
        assert.deepEqual((await db.query('select * from public.app_bug_reports')).rows, [])
        await assert.rejects(status('resolved'), /Super Admin access required/)
        await assert.rejects(db.query("insert into public.app_bug_reports(id,title,description) values(gen_random_uuid(),'Test','Test description')"), /permission denied/)
        await assert.rejects(db.query("update public.app_bug_reports set status='resolved' where id=$1", [reportId]), /permission denied/)
        await assert.rejects(db.query('delete from public.app_bug_reports where id=$1', [reportId]), /permission denied/)
      }
    })
    await suite.test('Super Admin can resolve and reopen; changes are audited exactly once', async () => {
      await login(admin, 'super_admin')
      await status('resolved')
      let row = (await db.query('select status,resolved_at from public.app_bug_reports where id=$1', [reportId])).rows[0]
      assert.equal(row.status, 'resolved')
      assert.ok(row.resolved_at)
      await status('resolved')
      await assert.rejects(status('invalid'), /Neplatný stav/)
      await assert.rejects(status(null), /Neplatný stav/)
      await assert.rejects(status('new', '10000000-0000-0000-0000-000000000099'), /neexistuje/)
      await status('new')
      row = (await db.query('select status,resolved_at from public.app_bug_reports where id=$1', [reportId])).rows[0]
      assert.deepEqual(row, { status: 'new', resolved_at: null })
      await db.exec('reset role')
      const audit = (await db.query('select * from public.super_admin_audit_log')).rows
      assert.equal(audit.length, 2)
      assert.ok(audit.every(row => row.actor_id === admin && row.target_id === reportId))
      assert.deepEqual(audit[0].details, { before: 'new', after: 'resolved' })
      assert.deepEqual(audit[1].details, { before: 'resolved', after: 'new' })
    })
    await suite.test('deleting reporter retains report without blocking account deletion', async () => {
      await db.query('delete from auth.users where id=$1', [player])
      const row = (await db.query('select reporter_id,title from public.app_bug_reports where id=$1', [reportId])).rows[0]
      assert.deepEqual(row, { reporter_id: null, title })
    })
  } finally {
    await db.close()
  }
})
