import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { validateMatchScore } from '../lib/match-score.ts'
import { buildMatchDetail } from '../lib/match-detail-model.ts'

const form = { set1a: '6', set1b: '4', set2a: '3', set2b: '6', set3a: '10', set3b: '3', thirdSetFormat: 'super_tiebreak' }
const prefix = [{ team1Score: 6, team2Score: 4 }, { team1Score: 3, team2Score: 6 }]
const third = (a, b) => ({ team1Score: a, team2Score: b, type: 'super_tiebreak' })

test('manual score validation supports both deciding set formats', () => {
  for (const [a, b] of [[10, 3], [8, 10], [12, 10], [10, 0]]) {
    const result = validateMatchScore({ ...form, set3a: String(a), set3b: String(b) })
    assert.equal(result.isValid, true)
    assert.deepEqual(result.sets, [...prefix, third(a, b)])
  }
  for (const [a, b] of [[10, 9], [9, 3], [-1, 10], [10.5, 2]]) {
    assert.equal(validateMatchScore({ ...form, set3a: String(a), set3b: String(b) }).isValid, false)
  }
  assert.equal(validateMatchScore({ ...form, thirdSetFormat: 'full_set' }).isValid, false)
  assert.equal(validateMatchScore({ ...form, thirdSetFormat: 'full_set', set3a: '7', set3b: '6' }).isValid, true)
  assert.equal(validateMatchScore({ ...form, set2a: '6', set2b: '3' }).isValid, false)
})

test('manual super tiebreak is validated server-side and approvals apply ELO once', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role authenticated; create role anon;
      create schema auth;
      create function auth.jwt() returns jsonb language sql as $$
        select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
      $$;
      create function auth.uid() returns uuid language sql as $$ select (auth.jwt()->>'sub')::uuid; $$;
      create function auth.role() returns text language sql as $$ select auth.jwt()->>'role'; $$;
      grant usage on schema auth to authenticated;
      create table public.proffiles (
        id bigint primary key, full_name text, email text unique, elo_rating integer default 1000,
        highest_elo integer default 1000, matches_played integer default 0, matches_won integer default 0
      );
      create table public.matches (
        id bigint generated always as identity primary key,
        player1_id bigint, player2_id bigint, team1_player2_id bigint, team2_player2_id bigint,
        winner_id bigint, match_date timestamptz, status text,
        player1_sets_won integer, player2_sets_won integer, player1_games_won integer, player2_games_won integer
      );
      insert into public.proffiles(id,full_name,email)
        select n, 'Player ' || n, 'player' || n || '@test.invalid' from generate_series(1,5) n;
    `)
    for (const file of ['027_match_results_approval_elo.sql', '032_create_submit_match_result.sql',
      '029_match_confirmation_elo_on_full_approval.sql', '101_manual_super_tiebreak.sql', '101_manual_super_tiebreak.sql']) {
      await db.exec(await readFile(new URL(file, import.meta.url), 'utf8'))
    }
    const identity = async (id) => db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({
      sub: '00000000-0000-0000-0000-000000000001', email: `player${id}@test.invalid`,
    })])
    const submit = async (sets) => (await db.query(
      "select submit_match_result('Test arena',now(),$1::jsonb,1,2,3,4) as id", [JSON.stringify(sets)],
    )).rows[0].id
    await identity(1)
    await db.exec('set role authenticated')
    assert.ok(await submit([...prefix, third(10, 3)]))
    await db.exec('reset role')
    for (const [a, b] of [[10, 3], [8, 10], [12, 10]]) {
      const id = await submit([...prefix, third(a, b)])
      const match = (await db.query('select * from matches where id::text=$1', [id])).rows[0]
      assert.equal(match.status, 'pending')
      assert.equal(match.winner_id, a > b ? 1 : 3)
      assert.deepEqual([match.player1_games_won, match.player2_games_won], [9, 10])
      assert.deepEqual(match.result_sets, [...prefix, third(a, b)])
      const detail = buildMatchDetail(match, [])
      assert.deepEqual(detail.teams.map(team => team.gamesWon), [9, 10])
      assert.equal(detail.sets[2].superTiebreak, true)
      assert.equal(detail.discrepancies.length, 0)
    }
    for (const sets of [
      [...prefix, third(10, 9)], [...prefix, third(9, 3)],
      [...prefix, third(2147483648, 3)],
      [third(10, 3), prefix[1]], [...prefix, { team1Score: 10, team2Score: 3 }],
      [prefix[0], prefix[0], third(10, 3)], [...prefix, { ...third(10, 3), type: 'unknown' }],
    ]) await assert.rejects(submit(sets))
    const classic = await submit([...prefix, { team1Score: 7, team2Score: 6 }])
    assert.ok(classic)
    await identity(5)
    await assert.rejects(submit([...prefix, third(10, 3)]), /účastník/)
    await identity(1)
    const approved = await submit([...prefix, third(10, 3)])
    for (const id of [1, 2, 3, 4]) {
      await identity(id)
      await db.query('select respond_to_match_result($1,true)', [approved])
    }
    const match = (await db.query('select status,elo_applied from matches where id::text=$1', [approved])).rows[0]
    assert.deepEqual(match, { status: 'confirmed', elo_applied: true })
    assert.deepEqual((await db.query('select matches_played from proffiles where id<=4 order by id')).rows.map(row => row.matches_played), [1, 1, 1, 1])
    const legacyDetail = buildMatchDetail({
      ...match, id: approved, player1_id: 1, team1_player2_id: 2, player2_id: 3, team2_player2_id: 4,
      winner_id: 1, match_date: null, result_sets: [...prefix, { team1Score: 10, team2Score: 3 }],
      player1_games_won: 9, player2_games_won: 10,
    }, [])
    assert.deepEqual(legacyDetail.teams.map(team => team.gamesWon), [9, 10])
    assert.equal(legacyDetail.discrepancies.length, 0)
  } finally { await db.close() }
})
