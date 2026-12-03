import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('home arena uses confirmed official matches and refreshes all affected profiles', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key, email text);
      create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
      create table public.arenas (id bigint primary key, name text, country_code text);
      create table public.proffiles (id bigint primary key, email text, country_code text, home_venue_id bigint, auto_venue_id bigint);
      create table public.arena_courts (id bigint primary key, arena_id bigint);
      create table public.challenges (id bigint primary key, arena_id bigint);
      create table public.live_matches (id uuid primary key, court_id bigint, challenge_id text, official_result_id text);
      create table public.matches (
        id bigint primary key, status text, arena_id bigint, arena_name text, match_date timestamptz, played_at timestamptz,
        player1_id bigint, team1_player2_id bigint, player2_id bigint, team2_player2_id bigint,
        team_a uuid[], team_b uuid[]
      );
      insert into auth.users values ('00000000-0000-0000-0000-000000000001','one@example.com');
      insert into arenas values (1,'Arena One','SK'),(2,'Arena Two','SK'),(3,'Other','SK'),
        (4,'Duplicate','SK'),(5,'Duplicate','SK'),(6,'Foreign','NL');
      insert into proffiles values (1,'one@example.com','SK',3,null),
        (2,'two@example.com','SK',3,null),(3,'three@example.com','SK',3,null),
        (4,'four@example.com','SK',3,null),(5,'five@example.com','SK',3,null);
      insert into matches values
        (1,'confirmed',null,' Arena One ','2026-01-01',null,1,2,3,4,null,null),
        (2,'approved',2,null,'2026-02-01',null,1,2,3,4,null,null),
        (3,'pending',2,null,'2026-03-01',null,1,2,3,4,null,null),
        (4,'confirmed',null,'Duplicate','2026-04-01',null,1,2,3,4,null,null),
        (5,'pending',6,'Foreign','2026-05-01',null,1,2,3,4,null,null);
      create function public.refresh_my_auto_venue() returns bigint language plpgsql security definer as $$
        begin return public.recalculate_auto_venue_for_user(auth.uid()); end
      $$;
    `)
    const migration = await readFile(new URL('./111_auto_home_arena.sql', import.meta.url), 'utf8')
    await db.exec(migration)
    await db.exec(migration)
    const profiles = async () => (await db.query('select id, home_venue_id, auto_venue_id from proffiles order by id')).rows
    assert.deepEqual((await profiles()).map(p => [p.home_venue_id, p.auto_venue_id]), [[2,2],[2,2],[2,2],[2,2],[3,null]])

    await db.exec("update proffiles set home_venue_id=3 where id=1; update matches set arena_name='Arena Two' where id=3")
    assert.equal((await profiles())[0].home_venue_id, 3)
    await db.exec("update matches set status='confirmed' where id=3")
    assert.equal((await profiles())[0].home_venue_id, 2)
    await db.exec("update matches set arena_name='arena one', arena_id=null where id=3")
    assert.deepEqual((await profiles()).map(p => p.auto_venue_id), [1,1,1,1,null])

    await db.exec('update matches set player1_id=5 where id=3')
    assert.deepEqual((await profiles()).map(p => p.auto_venue_id), [2,1,1,1,1])
    await db.exec("update matches set status='rejected' where id=3")
    assert.deepEqual((await profiles()).map(p => [p.home_venue_id, p.auto_venue_id]), [[2,2],[2,2],[2,2],[2,2],[1,null]])

    await db.exec("insert into matches values (6,'approved',1,null,null,'2026-06-01',null,null,null,null,array['00000000-0000-0000-0000-000000000001'::uuid],null)")
    assert.equal((await profiles())[0].auto_venue_id, 1)
    await db.exec('delete from matches where id=6')
    assert.equal((await profiles())[0].auto_venue_id, 2)

    await db.exec(`
      insert into arena_courts values (1,1);
      insert into challenges values (1,2);
      insert into matches values (7,'pending',null,null,'2026-07-01',null,1,2,3,4,null,null);
      insert into live_matches values ('10000000-0000-0000-0000-000000000001',1,'1','7');
      update matches set status='confirmed' where id=7;
    `)
    assert.deepEqual((await profiles()).map(p => p.auto_venue_id), [1,1,1,1,null])
    await db.exec('delete from matches where id=7')

    await db.exec(`
      update challenges set arena_id=1 where id=1;
      insert into matches values (8,'pending',null,null,'2026-08-01',null,1,2,3,4,null,null);
      insert into live_matches values ('10000000-0000-0000-0000-000000000002',null,'1','8');
      update matches set status='confirmed' where id=8;
    `)
    assert.deepEqual((await profiles()).map(p => p.auto_venue_id), [1,1,1,1,null])
    await db.exec('delete from matches where id=8')

    await db.exec('update proffiles set home_venue_id=3 where id=1')
    await db.exec('set role authenticated')
    await assert.rejects(db.exec('select public.recalculate_auto_venue_for_profile(2)'), /permission denied/)
    await db.exec('reset role')
    await db.exec('select public.refresh_my_auto_venue()')
    assert.equal((await profiles())[0].home_venue_id, 2)
  } finally {
    await db.close()
  }
})

test('foreign arenas are counted without changing national league membership', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key, email text);
      create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
      create table public.arenas (id bigint primary key, name text, country_code text);
      create table public.proffiles (id bigint primary key, email text, country_code text, home_venue_id bigint, auto_venue_id bigint);
      create table public.arena_courts (id bigint primary key, arena_id bigint);
      create table public.challenges (id bigint primary key, arena_id bigint);
      create table public.live_matches (id uuid primary key, court_id bigint, challenge_id text, official_result_id text);
      create table public.matches (
        id bigint primary key, status text, arena_name text, match_date timestamptz,
        player1_id bigint, team1_player2_id bigint, player2_id bigint, team2_player2_id bigint,
        qr_live_match_id uuid
      );
      create function public.guard_profile_national_membership() returns trigger language plpgsql as $$
      begin
        if tg_op = 'UPDATE' and new.country_code is distinct from old.country_code then
          raise exception 'National league membership cannot be changed through profile updates.';
        end if;
        if exists (select 1 from arenas where id in (new.home_venue_id, new.auto_venue_id) and country_code <> new.country_code) then
          raise exception 'Home arena must belong to the profile national league.';
        end if;
        return new;
      end $$;
      create trigger c_guard_profile_national_membership before insert or update on public.proffiles
        for each row execute function public.guard_profile_national_membership();
      insert into auth.users values ('00000000-0000-0000-0000-000000000001','one@example.com');
      insert into arenas values (1,'Slovak Arena','SK'),(2,'Dutch Arena','NL'),
        (3,'Shared Name','SK'),(4,'Shared Name','NL');
      insert into proffiles values (1,'one@example.com','SK',1,null), (2,'two@example.com','SK',1,null);
      insert into matches values
        (1,'confirmed','Slovak Arena','2026-01-01',1,2,null,null,null),
        (2,'confirmed',' Dutch Arena ','2026-02-01',1,2,null,null,null),
        (3,'approved','dutch arena','2026-03-01',1,2,null,null,null),
        (4,'confirmed','Shared Name','2026-04-01',1,2,null,null,null);
    `)
    const migration = await readFile(new URL('./111_auto_home_arena.sql', import.meta.url), 'utf8')
    await db.exec(migration)
    await db.exec(migration)
    const profiles = async () => (await db.query('select country_code, home_venue_id, auto_venue_id from proffiles order by id')).rows
    assert.deepEqual(await profiles(), [
      { country_code: 'SK', home_venue_id: 2, auto_venue_id: 2 },
      { country_code: 'SK', home_venue_id: 2, auto_venue_id: 2 },
    ])
    await assert.rejects(db.exec("update proffiles set country_code='NL' where id=1"), /membership cannot/)
    await db.exec(`
      insert into arena_courts values (1,1);
      insert into live_matches values ('10000000-0000-0000-0000-000000000001',1,null,null);
      insert into matches values (5,'confirmed','Shared Name','2026-05-01',1,2,null,null,'10000000-0000-0000-0000-000000000001');
    `)
    assert.equal((await profiles())[0].home_venue_id, 1)
    await db.exec("update matches set status='rejected' where id=5")
    assert.equal((await profiles())[0].home_venue_id, 2)
    await db.exec(`
      insert into arena_courts values (2,4);
      insert into live_matches values ('10000000-0000-0000-0000-000000000002',2,null,null);
      insert into matches values
        (6,'confirmed','Shared Name','2026-06-01',1,2,null,null,'10000000-0000-0000-0000-000000000002'),
        (7,'confirmed','Shared Name','2026-07-01',1,2,null,null,'10000000-0000-0000-0000-000000000002'),
        (8,'confirmed','Shared Name','2026-08-01',1,2,null,null,'10000000-0000-0000-0000-000000000002');
    `)
    assert.equal((await profiles())[0].home_venue_id, 4)
    await db.exec('delete from matches where id in (6,7,8)')
    assert.equal((await profiles())[0].home_venue_id, 2)
    await db.exec('update proffiles set home_venue_id=1 where id=1')
    await db.exec('set role authenticated')
    assert.equal((await db.query('select public.refresh_my_auto_venue() as venue')).rows[0].venue, 2)
    await db.exec('reset role')
    assert.equal((await profiles())[0].home_venue_id, 2)
  } finally {
    await db.close()
  }
})

test('migration works without legacy match columns or existing venue RPC', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key, email text);
      create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
      create table public.arenas (id bigint primary key, name text, country_code text);
      create table public.proffiles (id bigint primary key, email text, country_code text);
      create table public.arena_courts (id bigint primary key, arena_id bigint);
      create table public.challenges (id bigint primary key, arena_id bigint);
      create table public.live_matches (id uuid primary key, court_id bigint, challenge_id text, official_result_id text);
      create table public.matches (
        id bigint primary key, status text, arena_name text, match_date timestamptz,
        player1_id bigint, team1_player2_id bigint, player2_id bigint, team2_player2_id bigint
      );
      insert into auth.users values ('00000000-0000-0000-0000-000000000001','one@example.com');
      insert into arenas values (1,'Arena One','SK'),(2,'Arena Two','SK');
      insert into proffiles values (1,'one@example.com','SK'),(2,'two@example.com','SK');
      insert into matches values (1,'confirmed','Arena One','2026-01-01',1,2,null,null),
        (2,'pending','Arena Two','2026-02-01',1,2,null,null);
    `)
    const migration = await readFile(new URL('./111_auto_home_arena.sql', import.meta.url), 'utf8')
    await db.exec(migration)
    await db.exec(migration)
    const venues = async () => (await db.query('select home_venue_id, auto_venue_id from proffiles order by id')).rows
    assert.deepEqual(await venues(), [{ home_venue_id: 1, auto_venue_id: 1 }, { home_venue_id: 1, auto_venue_id: 1 }])
    await db.exec("update matches set status='confirmed' where id=2")
    assert.deepEqual(await venues(), [{ home_venue_id: 2, auto_venue_id: 2 }, { home_venue_id: 2, auto_venue_id: 2 }])
    await db.exec("update matches set arena_name='Arena One' where id=2")
    assert.deepEqual(await venues(), [{ home_venue_id: 1, auto_venue_id: 1 }, { home_venue_id: 1, auto_venue_id: 1 }])
    await db.exec('delete from matches where id=1')
    await db.exec('set role authenticated')
    assert.equal((await db.query('select public.refresh_my_auto_venue() as venue')).rows[0].venue, 1)
  } finally {
    await db.close()
  }
})
