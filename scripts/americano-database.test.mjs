import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const migration = readFileSync(new URL('./116_americano_matches.sql', import.meta.url), 'utf8')
const drawMigration = readFileSync(new URL('./117_americano_serve_draw.sql', import.meta.url), 'utf8')
const firstTo13Migration = readFileSync(new URL('./118_americano_first_to_13.sql', import.meta.url), 'utf8')
const firstTo15Migration = readFileSync(new URL('./119_americano_first_to_15.sql', import.meta.url), 'utf8')
const finalizedMigration = readFileSync(new URL('./077_live_match_finalization.sql', import.meta.url), 'utf8')
const finishedGuard = finalizedMigration.match(/create or replace function public\.guard_finished_live_match\(\)[\s\S]*?\n\$\$;/)?.[0]
assert.ok(finishedGuard)
const id = '10000000-0000-0000-0000-000000000001'
const initial = { firstServer: { team: 'TEAM_B', player: 1 }, points: [] }

async function fixture(applyDraw = true) {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create table public.arenas (id bigint primary key, is_active boolean, name text, city text, region text, country_code text);
    create table public.challenges (id bigint primary key, arena_id bigint);
    create table public.arena_courts (id bigint primary key, arena_id bigint, name text, is_active boolean);
    create table public.live_matches (
      id uuid primary key, court_id bigint, challenge_id text, qr_created_by bigint,
      team_a_player1_id bigint, team_a_player2_id bigint, team_b_player1_id bigint, team_b_player2_id bigint,
      official_result_id text, result_finalized_at timestamptz, ended_early_at timestamptz, paused_at timestamptz,
      resume_pin text, status text, is_tiebreak boolean default false,
      started_at timestamptz, finished_at timestamptz,
      country_code text default 'SK', qr_arena_name text,
      team_a_player1_name text, team_a_player2_name text, team_b_player1_name text, team_b_player2_name text,
      initial_server_chosen boolean default false, is_pin_activated boolean default false,
      serving_team text, serving_player smallint default 1,
      team_a_total_points_won integer default 0, team_b_total_points_won integer default 0,
      team_a_game_score smallint default 0, team_b_game_score smallint default 0,
      team_a_games integer default 0, team_b_games integer default 0,
      team_a_sets integer default 0, team_b_sets integer default 0,
      advantage_team text, tiebreak_score jsonb, completed_sets jsonb default '[]'
    );
    create function public.can_manage_live_match(uuid) returns boolean language sql as $$ select true $$;
    create function public.get_court_scoreboard(bigint) returns integer language sql as $$ select 1 $$;
    create function public.get_public_live_matches(text) returns integer language sql as $$ select 1 $$;
    insert into public.arenas values (1, true, 'Arena', 'City', 'Region', 'SK');
    insert into public.arena_courts values (1, 1, 'Kurt', true);
  `)
  await db.exec(migration)
  if (applyDraw) await db.exec(drawMigration)
  await db.exec(`${finishedGuard}
    create trigger guard_finished_live_match before insert or update on public.live_matches
    for each row execute function public.guard_finished_live_match();`)
  return db
}

async function insertGame(db, state = initial) {
  await db.query(`insert into public.live_matches (id, court_id, started_at, americano_score)
    values ($1, 1, now(), $2::jsonb)`, [id, JSON.stringify(state)])
}

test('first-to-15 migration preserves older games and enforces tiebreak serves through 15:14', async () => {
  const db = await fixture()
  try {
    await db.exec(firstTo13Migration)
    await insertGame(db, { rules: 'first_to_13', ...initial })
    await db.exec(firstTo15Migration)
    await db.exec(firstTo15Migration)
    const legacy = { rules: 'first_to_13', ...initial, points: Array(13).fill('TEAM_A') }
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify(legacy), id])
    await db.query('select public.finalize_americano_match($1)', [id])
    await db.query('delete from public.live_matches where id = $1', [id])
    const score = { rules: 'first_to_15_tiebreak', ...initial, points: [] }
    await insertGame(db, score)
    for (let i = 0; i < 28; i++) {
      score.points.push(i % 2 ? 'TEAM_A' : 'TEAM_B')
      const row = (await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2 returning serving_team, serving_player',
        [JSON.stringify(score), id])).rows[0]
      const rotation = Math.floor((i + 2) / 2) % 4
      assert.equal(row.serving_team, rotation % 2 ? 'TEAM_A' : 'TEAM_B')
      assert.equal(row.serving_player, rotation < 2 ? 1 : 2)
    }
    await assert.rejects(db.query('select public.finalize_americano_match($1)', [id]), /nie je dokonceny/)
    score.points.push('TEAM_A')
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify(score), id])
    const tv = (await db.query('select americano_score from public.get_court_scoreboard(1)')).rows[0]
    assert.equal(tv.americano_score.points.length, 29)
    await assert.rejects(db.query('update public.live_matches set paused_at = now() where id = $1', [id]), /Ukonceny/)
    score.points.pop()
    const reopened = (await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2 returning serving_team, serving_player',
      [JSON.stringify(score), id])).rows[0]
    assert.deepEqual(reopened, { serving_team: 'TEAM_B', serving_player: 2 })
    score.points.push('TEAM_A')
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify(score), id])
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...score, points: [...score.points, 'TEAM_B'] }), id]), /Neplatne body/)
    await db.query('select public.finalize_americano_match($1)', [id])
    const saved = (await db.query('select team_a_total_points_won, team_b_total_points_won, result_finalized_at from public.live_matches where id = $1', [id])).rows[0]
    assert.equal(saved.team_a_total_points_won, 15)
    assert.equal(saved.team_b_total_points_won, 14)
    assert.ok(saved.result_finalized_at)
  } finally { await db.close() }
})

test('new rules reach 13 without a margin while existing games retain twelve total points', async () => {
  const db = await fixture()
  try {
    await insertGame(db)
    await db.exec(firstTo13Migration)
    await db.exec(firstTo13Migration)
    const oldScore = { ...initial, points: Array.from({ length: 12 }, (_, i) => i % 2 ? 'TEAM_A' : 'TEAM_B') }
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify(oldScore), id])
    await db.query('select public.finalize_americano_match($1)', [id])
    await db.query('delete from public.live_matches where id = $1', [id])
    const score = { rules: 'first_to_13', ...initial }
    await insertGame(db, score)
    await assert.rejects(db.query('select public.finalize_americano_match($1)', [id]), /nie je dokonceny/)
    const points = Array.from({ length: 24 }, (_, i) => i % 2 ? 'TEAM_B' : 'TEAM_A')
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify({ ...score, points }), id])
    await assert.rejects(db.query('select public.finalize_americano_match($1)', [id]), /nie je dokonceny/)
    await db.query('update public.live_matches set paused_at = now() where id = $1', [id])
    await db.query('update public.live_matches set paused_at = null where id = $1', [id])
    points.push('TEAM_A')
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify({ ...score, points }), id])
    await assert.rejects(db.query('update public.live_matches set paused_at = now() where id = $1', [id]), /Ukonceny/)
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...score, points: [...points, 'TEAM_B'] }), id]), /Neplatne body/)
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, points: [] }), id]), /Pravidla/)
    await db.query('select public.finalize_americano_match($1)', [id])
    const saved = (await db.query('select team_a_total_points_won, team_b_total_points_won, result_finalized_at from public.live_matches where id = $1', [id])).rows[0]
    assert.equal(saved.team_a_total_points_won, 13)
    assert.equal(saved.team_b_total_points_won, 12)
    assert.ok(saved.result_finalized_at)
    for (const winner of ['TEAM_A', 'TEAM_B']) {
      await db.query('delete from public.live_matches where id = $1', [id])
      await insertGame(db, score)
      await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
        [JSON.stringify({ ...score, points: Array(13).fill(winner) }), id])
      await db.query('select public.finalize_americano_match($1)', [id])
    }
  } finally { await db.close() }
})

test('database stores Americano scoring, serves, correction, TV and draw finalization', async () => {
  const db = await fixture()
  try {
    await insertGame(db)
    await assert.rejects(db.query('select public.finalize_americano_match($1)', [id]), /12 bodov/)
    const points = []
    for (let i = 0; i < 12; i++) {
      points.push(i % 2 ? 'TEAM_A' : 'TEAM_B')
      const state = { ...initial, points }
      const result = await db.query(`update public.live_matches set americano_score = $1::jsonb
        where id = $2 returning team_a_total_points_won, team_b_total_points_won, serving_team, serving_player`,
      [JSON.stringify(state), id])
      assert.equal(result.rows[0].team_a_total_points_won, Math.floor((i + 1) / 2))
      assert.equal(result.rows[0].team_b_total_points_won, Math.ceil((i + 1) / 2))
      const rotation = Math.floor((i + 1) / 2) % 4
      assert.equal(result.rows[0].serving_team, rotation % 2 ? 'TEAM_A' : 'TEAM_B')
      assert.equal(result.rows[0].serving_player, rotation < 2 ? 1 : 2)
    }
    const tv = await db.query('select * from public.get_court_scoreboard(1)')
    assert.equal(tv.rows[0].match_id, id)
    assert.equal(tv.rows[0].americano_score.points.length, 12)
    const publicMatches = await db.query("select * from public.get_public_live_matches('SK')")
    assert.equal(publicMatches.rows[0].americano_score.points.length, 12)
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, points: [...points, 'TEAM_A'] }), id]), /Neplatne body/)
    points.pop()
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, points }), id])
    await assert.rejects(db.query('select public.finalize_americano_match($1)', [id]), /12 bodov/)
    points.push('TEAM_A')
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, points }), id])
    await db.query('select public.finalize_americano_match($1)', [id])
    const saved = await db.query('select * from public.live_matches where id = $1', [id])
    assert.equal(saved.rows[0].team_a_total_points_won, 6)
    assert.equal(saved.rows[0].team_b_total_points_won, 6)
    assert.ok(saved.rows[0].result_finalized_at)
    assert.equal((await db.query('select * from public.get_court_scoreboard(1)')).rows[0].match_id, null)
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, points: points.slice(0, -1) }), id]), /uz nie je mozne zmenit/)
  } finally { await db.close() }
})

test('opening serve must be drawn once before scoring and existing matches keep their server', async () => {
  const db = await fixture(false)
  try {
    await insertGame(db)
    await db.exec(drawMigration)
    let saved = await db.query('select americano_score, initial_server_chosen from public.live_matches where id = $1', [id])
    assert.deepEqual(saved.rows[0].americano_score, initial)
    assert.equal(saved.rows[0].initial_server_chosen, true)
    await db.query('delete from public.live_matches where id = $1', [id])
    const undrawn = { firstServer: null, points: [] }
    await insertGame(db, undrawn)
    saved = await db.query('select initial_server_chosen, serving_team, started_at from public.live_matches where id = $1', [id])
    assert.equal(saved.rows[0].initial_server_chosen, false)
    assert.equal(saved.rows[0].serving_team, null)
    assert.equal(saved.rows[0].started_at, null)
    await assert.rejects(db.query('update public.live_matches set paused_at = now() where id = $1', [id]), /Najprv vylosuj/)
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...undrawn, points: ['TEAM_A'] }), id]), /Najprv vylosuj/)
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, points: ['TEAM_A'] }), id]), /podanie/)
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify(initial), id])
    saved = await db.query('select initial_server_chosen, serving_team, started_at from public.live_matches where id = $1', [id])
    assert.equal(saved.rows[0].initial_server_chosen, true)
    assert.equal(saved.rows[0].serving_team, 'TEAM_B')
    assert.ok(saved.rows[0].started_at)
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, firstServer: { team: 'TEAM_A', player: 1 } }), id]), /podanie/)
  } finally { await db.close() }
})

test('database rejects malformed or official Americano matches and format changes', async () => {
  const db = await fixture()
  try {
    await assert.rejects(insertGame(db, { firstServer: { team: 'TEAM_A', player: 1 }, points: ['TEAM_A'] }), /nula bodov/)
    await assert.rejects(insertGame(db, { firstServer: { team: 'TEAM_C', player: 1 }, points: [] }), /Neplatny stav/)
    await assert.rejects(db.query(`insert into public.live_matches (id, started_at, americano_score, qr_created_by)
      values ($1, now(), $2::jsonb, 1)`, [id, JSON.stringify(initial)]), /neoficialny/)
    await insertGame(db)
    await assert.rejects(db.query('update public.live_matches set americano_score = null where id = $1', [id]), /Format/)
    await assert.rejects(db.query('update public.live_matches set team_a_game_score = 15 where id = $1', [id]), /tenisove skore/)
    await db.query('update public.live_matches set ended_early_at = now(), finished_at = now() where id = $1', [id])
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...initial, points: ['TEAM_A'] }), id]), /uz nie je mozne zmenit/)
  } finally { await db.close() }
})

test('paused Americano state cannot be scored and remains intact when resumed', async () => {
  const db = await fixture()
  try {
    await insertGame(db)
    const state = { ...initial, points: ['TEAM_A', 'TEAM_B'] }
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2', [JSON.stringify(state), id])
    await db.query('update public.live_matches set paused_at = now() where id = $1', [id])
    await assert.rejects(db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...state, points: [...state.points, 'TEAM_A'] }), id]), /uz nie je mozne zmenit/)
    await db.query('update public.live_matches set paused_at = null where id = $1', [id])
    const saved = await db.query('select americano_score from public.live_matches where id = $1', [id])
    assert.deepEqual(saved.rows[0].americano_score, state)
    await db.query('update public.live_matches set americano_score = $1::jsonb where id = $2',
      [JSON.stringify({ ...state, points: [...state.points, 'TEAM_A'] }), id])
  } finally { await db.close() }
})
