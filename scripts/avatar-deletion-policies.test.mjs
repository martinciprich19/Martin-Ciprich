import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('avatar storage policies limit deletion to owners and super admins of unprotected players', async () => {
  const db = new PGlite()
  const admin = '00000000-0000-0000-0000-000000000001'
  const player = '00000000-0000-0000-0000-000000000002'
  const other = '00000000-0000-0000-0000-000000000003'
  const manager = '00000000-0000-0000-0000-000000000004'
  const superAdmin = '00000000-0000-0000-0000-000000000005'
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; create schema storage;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.test_uid', true), '')::uuid
      $$;
      create function public.is_super_admin() returns boolean language sql stable as $$
        select coalesce(current_setting('request.test_role', true) = 'super_admin', false)
      $$;
      create function storage.foldername(text) returns text[] language sql immutable as $$
        select (string_to_array($1, '/'))[1:array_length(string_to_array($1, '/'), 1) - 1]
      $$;
      create table auth.users (id uuid primary key, raw_app_meta_data jsonb);
      create table public.arena_admins (user_id uuid not null);
      create table storage.buckets (id text primary key);
      insert into storage.buckets values ('avatars'), ('player-avatars');
      create table storage.objects (bucket_id text not null, name text not null);
      alter table storage.objects enable row level security;
      grant usage on schema auth, storage to authenticated, anon;
      grant execute on function auth.uid(), storage.foldername(text), public.is_super_admin() to authenticated, anon;
      grant select, delete on storage.objects to authenticated, anon;
      insert into auth.users values
        ('${admin}', '{"role":"super_admin"}'), ('${player}', '{}'),
        ('${other}', '{}'), ('${manager}', '{}'), ('${superAdmin}', '{"role":"super_admin"}');
      insert into public.arena_admins values ('${manager}');
      insert into storage.objects values
        ('avatars', '${player}/avatar'), ('player-avatars', '${player}/old.png'),
        ('avatars', '${other}/avatar'), ('avatars', '${manager}/avatar'),
        ('avatars', '${superAdmin}/avatar'), ('other-bucket', '${player}/avatar'),
        ('avatars', 'unowned/avatar');
    `)
    const sql = await readFile(new URL('103_avatar_deletion_policies.sql', import.meta.url), 'utf8')
    await db.exec(sql)
    await db.exec(sql)
    await db.exec(`set role authenticated; set request.test_uid = '${other}'; set request.test_role = 'player'`)
    assert.equal((await db.query('delete from storage.objects returning name')).rows.length, 1)
    await db.exec(`set request.test_uid = '${admin}'; set request.test_role = 'super_admin'`)
    const deleted = (await db.query('delete from storage.objects returning bucket_id, name')).rows
    assert.deepEqual(deleted.map(row => row.bucket_id).sort(), ['avatars', 'player-avatars'])
    await db.exec('reset role')
    const remaining = (await db.query('select bucket_id, name from storage.objects order by name')).rows
    assert.equal(remaining.length, 4)
    assert.ok(remaining.some(row => row.name === `${manager}/avatar`))
    assert.ok(remaining.some(row => row.name === `${superAdmin}/avatar`))
    assert.ok(remaining.some(row => row.bucket_id === 'other-bucket'))
    await db.exec(`set role anon; set request.test_uid = ''; set request.test_role = ''`)
    assert.equal((await db.query('delete from storage.objects returning name')).rows.length, 0)
  } finally {
    await db.close()
  }
})
