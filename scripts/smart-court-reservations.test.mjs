import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('smart reservation storage restricts access and handles retries, changes and out-of-order events', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql as
        $$ select nullif(current_setting('test.user_id', true), '')::uuid $$;
      create function public.is_super_admin() returns boolean language sql as
        $$ select coalesce(current_setting('test.is_super', true) = 'yes', false) $$;
      create table public.arenas (id bigint primary key, name text not null);
      create table public.arena_courts (id bigint primary key, arena_id bigint not null references public.arenas(id), name text not null);
      insert into public.arenas values (1, 'Arena A'), (2, 'Arena B');
      insert into public.arena_courts values (10, 1, 'Smart 1'), (20, 2, 'Smart 2');
    `)
    await db.exec(await readFile(new URL('./112_smart_court_reservations.sql', import.meta.url), 'utf8'))
    const call = (arena, court, status, updated, id = 'booking-1') => db.query(
      'select public.ingest_smart_court_reservation($1,$2,$3,$4,$5,$6,$7) as result',
      [arena, court, id, '2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z', status, updated],
    )
    await db.exec('set role authenticated')
    await assert.rejects(call(1, 10, 'confirmed', '2026-11-30T10:00:00Z'), /permission denied/)
    await assert.rejects(db.query('select * from public.smart_court_reservations'), /permission denied/)
    await assert.rejects(db.query('select * from public.super_admin_list_smart_reservations(0)'), /Super Admin access required/)
    await db.exec("select set_config('test.user_id', '11111111-1111-4111-8111-111111111111', false); select set_config('test.is_super', 'yes', false)")
    assert.equal((await db.query('select * from public.super_admin_list_smart_reservations(0)')).rows.length, 0)
    await db.exec('reset role; set role service_role')
    assert.equal((await call(1, 10, 'confirmed', '2026-11-30T10:00:00Z')).rows[0].result, 'saved')
    assert.equal((await call(1, 10, 'confirmed', '2026-11-30T10:00:00Z')).rows[0].result, 'unchanged')
    await assert.rejects(call(1, 10, 'cancelled', '2026-11-30T10:00:00Z'), /Conflicting/)
    assert.equal((await call(1, 10, 'cancelled', '2026-11-30T11:00:00Z')).rows[0].result, 'saved')
    assert.equal((await call(1, 10, 'confirmed', '2026-11-30T09:00:00Z')).rows[0].result, 'unchanged')
    await assert.rejects(call(1, 20, 'confirmed', '2026-11-30T12:00:00Z'), /Court does not belong/)
    await db.exec('reset role; set role authenticated')
    const { rows } = await db.query('select * from public.super_admin_list_smart_reservations(0)')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 'cancelled')
    assert.equal(rows[0].arena_name, 'Arena A')
    assert.equal(rows[0].court_name, 'Smart 1')
    await db.exec("select set_config('test.is_super', 'no', false)")
    await assert.rejects(db.query('select * from public.super_admin_list_smart_reservations(0)'), /Super Admin access required/)
    await db.exec('reset role')
    await db.exec(await readFile(new URL('./112_smart_court_reservations.sql', import.meta.url), 'utf8'))
  } finally {
    await db.close()
  }
})
