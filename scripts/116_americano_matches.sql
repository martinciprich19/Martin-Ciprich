-- Apply after 112, 082 and 077 before enabling Americano matches.
begin;

alter table public.live_matches add column if not exists americano_score jsonb;
grant select (americano_score), insert (americano_score), update (americano_score)
  on public.live_matches to anon, authenticated;

create or replace function public.guard_americano_match()
returns trigger language plpgsql set search_path = '' as $$
declare
  first_team text;
  first_player integer;
  count_points integer;
  rotation integer;
  score_a integer;
  score_b integer;
begin
  if tg_op = 'UPDATE' then
    if (old.americano_score is null) <> (new.americano_score is null) then
      raise exception 'Format zapasu nie je mozne zmenit.';
    end if;
    if old.americano_score is not null and
      (new.americano_score -> 'firstServer') is distinct from (old.americano_score -> 'firstServer') then
      raise exception 'Uvode podanie nie je mozne zmenit.';
    end if;
  end if;
  if new.americano_score is null then return new; end if;
  if new.challenge_id is not null or new.qr_created_by is not null
    or new.team_a_player1_id is not null or new.team_a_player2_id is not null
    or new.team_b_player1_id is not null or new.team_b_player2_id is not null
    or new.official_result_id is not null then
    raise exception 'Americano musi byt neoficialny zapas bez profilov.';
  end if;
  if jsonb_typeof(new.americano_score) <> 'object'
    or new.americano_score - array['firstServer', 'points'] <> '{}'::jsonb
    or jsonb_typeof(new.americano_score -> 'firstServer') is distinct from 'object'
    or (new.americano_score -> 'firstServer') - array['team', 'player'] <> '{}'::jsonb
    or new.americano_score -> 'firstServer' ->> 'team' not in ('TEAM_A', 'TEAM_B')
    or new.americano_score -> 'firstServer' -> 'player' not in ('1'::jsonb, '2'::jsonb)
    or jsonb_typeof(new.americano_score -> 'points') is distinct from 'array' then
    raise exception 'Neplatny stav Americano zapasu.';
  end if;
  first_team := new.americano_score -> 'firstServer' ->> 'team';
  first_player := (new.americano_score -> 'firstServer' ->> 'player')::integer;
  if first_team is null or first_player is null then raise exception 'Chyba uvodne podanie.'; end if;
  count_points := jsonb_array_length(new.americano_score -> 'points');
  if count_points > 12 or exists (
    select 1 from jsonb_array_elements(new.americano_score -> 'points') p
    where p not in ('"TEAM_A"'::jsonb, '"TEAM_B"'::jsonb)
  ) then raise exception 'Neplatne body Americano zapasu.'; end if;
  if tg_op = 'INSERT' and count_points <> 0 then raise exception 'Novy zapas musi mat nula bodov.'; end if;
  if tg_op = 'INSERT' then new.started_at := clock_timestamp(); end if;
  if tg_op = 'UPDATE' and old.americano_score is distinct from new.americano_score
    and (old.result_finalized_at is not null or old.ended_early_at is not null or old.paused_at is not null) then
    raise exception 'Zapas uz nie je mozne zmenit.';
  end if;
  select count(*) filter (where value = '"TEAM_A"'::jsonb),
    count(*) filter (where value = '"TEAM_B"'::jsonb)
    into score_a, score_b from jsonb_array_elements(new.americano_score -> 'points');
  rotation := (count_points / 2) % 4;
  new.initial_server_chosen := true;
  new.serving_team := case when rotation % 2 = 0 then first_team
    when first_team = 'TEAM_A' then 'TEAM_B' else 'TEAM_A' end;
  new.serving_player := case when rotation < 2 then first_player
    when first_player = 1 then 2 else 1 end;
  new.team_a_total_points_won := score_a;
  new.team_b_total_points_won := score_b;
  if new.team_a_game_score <> 0 or new.team_b_game_score <> 0
    or new.team_a_games <> 0 or new.team_b_games <> 0
    or new.team_a_sets <> 0 or new.team_b_sets <> 0
    or new.advantage_team is not null or new.tiebreak_score is not null
    or new.completed_sets <> '[]'::jsonb then
    raise exception 'Americano nepouziva tenisove skore.';
  end if;
  if new.started_at is null then raise exception 'Chyba cas zaciatku zapasu.'; end if;
  if new.finished_at is not null and new.ended_early_at is null and count_points <> 12 then
    raise exception 'Americano sa konci po dvanastich bodoch.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_americano_match() from public, anon, authenticated;
drop trigger if exists guard_americano_match on public.live_matches;
create trigger guard_americano_match before insert or update on public.live_matches
  for each row execute function public.guard_americano_match();

create or replace function public.finalize_americano_match(p_match_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare game public.live_matches%rowtype;
begin
  select * into game from public.live_matches where id = p_match_id for update;
  if not found or game.americano_score is null then raise exception 'Americano zapas sa nenasiel.'; end if;
  if not public.can_manage_live_match(game.id) then raise exception 'Nemas opravnenie ukoncit zapas.'; end if;
  if game.result_finalized_at is not null then return game.id; end if;
  if game.ended_early_at is not null or game.paused_at is not null
    or jsonb_array_length(game.americano_score -> 'points') <> 12 then
    raise exception 'Najprv odohraj vsetkych 12 bodov.';
  end if;
  update public.live_matches set finished_at = clock_timestamp(), result_finalized_at = clock_timestamp()
    where id = game.id;
  return game.id;
end;
$$;
revoke all on function public.finalize_americano_match(uuid) from public;
grant execute on function public.finalize_americano_match(uuid) to anon, authenticated;

drop function public.get_court_scoreboard(bigint);
create function public.get_court_scoreboard(p_court_id bigint)
returns table (
  court_id bigint, arena_id bigint, court_name text, match_id uuid,
  team_a_player1_name text, team_a_player2_name text,
  team_b_player1_name text, team_b_player2_name text,
  team_a_game_score smallint, team_b_game_score smallint,
  advantage_team text, tiebreak_score jsonb,
  team_a_games integer, team_b_games integer,
  team_a_sets integer, team_b_sets integer,
  started_at timestamptz, paused_at timestamptz,
  serving_team text, serving_player smallint, americano_score jsonb
)
language sql stable security definer set search_path = '' as $$
  select court.id, court.arena_id, court.name, game.id,
    game.team_a_player1_name, game.team_a_player2_name,
    game.team_b_player1_name, game.team_b_player2_name,
    game.team_a_game_score, game.team_b_game_score,
    game.advantage_team, game.tiebreak_score,
    game.team_a_games, game.team_b_games, game.team_a_sets, game.team_b_sets,
    game.started_at, game.paused_at, game.serving_team, game.serving_player,
    game.americano_score
  from public.arena_courts court
  join public.arenas arena on arena.id = court.arena_id and arena.is_active
  left join lateral (
    select live.*
    from public.live_matches live
    where live.court_id = court.id and live.started_at is not null
      and live.initial_server_chosen and live.finished_at is null
      and live.ended_early_at is null
      and (live.challenge_id is null or live.is_pin_activated)
    order by live.started_at desc limit 1
  ) game on true
  where court.id = p_court_id and court.is_active;
$$;
revoke all on function public.get_court_scoreboard(bigint) from public;
grant execute on function public.get_court_scoreboard(bigint) to anon, authenticated;

drop function public.get_public_live_matches(text);
create function public.get_public_live_matches(p_country_code text default null)
returns table (
  id uuid, team_a_player1_name text, team_a_player2_name text,
  team_b_player1_name text, team_b_player2_name text,
  team_a_game_score smallint, team_b_game_score smallint,
  team_a_games integer, team_b_games integer, team_a_sets integer, team_b_sets integer,
  started_at timestamptz, arena_id bigint, arena_name text, city text, region text,
  country_code text, paused_at timestamptz, americano_score jsonb
)
language sql stable security definer set search_path = '' as $$
  select game.id, game.team_a_player1_name, game.team_a_player2_name,
    game.team_b_player1_name, game.team_b_player2_name,
    game.team_a_game_score, game.team_b_game_score,
    game.team_a_games, game.team_b_games, game.team_a_sets, game.team_b_sets,
    game.started_at, arena.id, coalesce(arena.name, nullif(trim(game.qr_arena_name), '')),
    arena.city, arena.region, game.country_code, game.paused_at, game.americano_score
  from public.live_matches game
  left join lateral (
    select venue.id, venue.name, venue.city, venue.region from public.arenas venue
    where venue.is_active and venue.country_code = game.country_code and (
      (game.challenge_id is not null and exists (
        select 1 from public.challenges challenge where challenge.id::text = game.challenge_id
          and challenge.arena_id::text = venue.id::text
      )) or (game.qr_arena_name is not null
        and lower(trim(game.qr_arena_name)) = lower(trim(venue.name))))
    order by case when game.challenge_id is not null and exists (
      select 1 from public.challenges challenge where challenge.id::text = game.challenge_id
        and challenge.arena_id::text = venue.id::text
    ) then 0 else 1 end limit 1
  ) arena on true
  where game.id <> '00000000-0000-0000-0000-000000000001'::uuid
    and (p_country_code is null or game.country_code = p_country_code)
    and game.started_at is not null and game.initial_server_chosen
    and game.finished_at is null and game.ended_early_at is null
    and (game.challenge_id is null or game.is_pin_activated)
  order by game.started_at desc;
$$;
revoke all on function public.get_public_live_matches(text) from public;
grant execute on function public.get_public_live_matches(text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
