-- Apply after 116. Existing matches keep their already drawn opening server.
begin;

create or replace function public.guard_americano_match()
returns trigger language plpgsql set search_path = '' as $$
declare
  first_team text;
  first_player integer;
  count_points integer;
  rotation integer;
  score_a integer;
  score_b integer;
  drawn boolean;
begin
  if tg_op = 'UPDATE' then
    if (old.americano_score is null) <> (new.americano_score is null) then
      raise exception 'Format zapasu nie je mozne zmenit.';
    end if;
    if old.americano_score is not null
      and (new.americano_score -> 'firstServer') is distinct from (old.americano_score -> 'firstServer')
      and ((old.americano_score -> 'firstServer') <> 'null'::jsonb
        or jsonb_array_length(old.americano_score -> 'points') <> 0
        or jsonb_array_length(new.americano_score -> 'points') <> 0) then
      raise exception 'Uvodne podanie nie je mozne zmenit.';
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
    or not (new.americano_score ? 'firstServer')
    or jsonb_typeof(new.americano_score -> 'points') is distinct from 'array' then
    raise exception 'Neplatny stav Americano zapasu.';
  end if;
  drawn := new.americano_score -> 'firstServer' <> 'null'::jsonb;
  if drawn and (
    jsonb_typeof(new.americano_score -> 'firstServer') is distinct from 'object'
    or (new.americano_score -> 'firstServer') - array['team', 'player'] <> '{}'::jsonb
    or coalesce(new.americano_score -> 'firstServer' ->> 'team', '') not in ('TEAM_A', 'TEAM_B')
    or coalesce(new.americano_score -> 'firstServer' -> 'player', 'null'::jsonb) not in ('1'::jsonb, '2'::jsonb)
  ) then raise exception 'Neplatny stav Americano zapasu.'; end if;
  count_points := jsonb_array_length(new.americano_score -> 'points');
  if count_points > 12 or exists (
    select 1 from jsonb_array_elements(new.americano_score -> 'points') p
    where p not in ('"TEAM_A"'::jsonb, '"TEAM_B"'::jsonb)
  ) then raise exception 'Neplatne body Americano zapasu.'; end if;
  if not drawn and count_points <> 0 then raise exception 'Najprv vylosuj podanie.'; end if;
  if tg_op = 'INSERT' and count_points <> 0 then raise exception 'Novy zapas musi mat nula bodov.'; end if;
  if tg_op = 'INSERT' then
    new.started_at := case when drawn then clock_timestamp() else null end;
  elsif old.americano_score is distinct from new.americano_score
    and (old.result_finalized_at is not null or old.ended_early_at is not null or old.paused_at is not null) then
    raise exception 'Zapas uz nie je mozne zmenit.';
  elsif drawn and old.americano_score -> 'firstServer' = 'null'::jsonb then
    new.started_at := clock_timestamp();
  end if;
  if tg_op = 'UPDATE' and old.paused_at is null and new.paused_at is not null and count_points = 12 then
    raise exception 'Ukonceny zapas nie je mozne prerusit.';
  end if;
  if tg_op = 'UPDATE' and old.paused_at is null and new.paused_at is not null and not drawn then
    raise exception 'Najprv vylosuj podanie.';
  end if;
  select count(*) filter (where value = '"TEAM_A"'::jsonb),
    count(*) filter (where value = '"TEAM_B"'::jsonb)
    into score_a, score_b from jsonb_array_elements(new.americano_score -> 'points');
  new.initial_server_chosen := drawn;
  if drawn then
    first_team := new.americano_score -> 'firstServer' ->> 'team';
    first_player := (new.americano_score -> 'firstServer' ->> 'player')::integer;
    rotation := (count_points / 2) % 4;
    new.serving_team := case when rotation % 2 = 0 then first_team
      when first_team = 'TEAM_A' then 'TEAM_B' else 'TEAM_A' end;
    new.serving_player := case when rotation < 2 then first_player
      when first_player = 1 then 2 else 1 end;
  else
    new.serving_team := null;
    new.serving_player := 1;
    new.started_at := null;
  end if;
  new.team_a_total_points_won := score_a;
  new.team_b_total_points_won := score_b;
  if new.team_a_game_score <> 0 or new.team_b_game_score <> 0
    or new.team_a_games <> 0 or new.team_b_games <> 0
    or new.team_a_sets <> 0 or new.team_b_sets <> 0
    or new.advantage_team is not null or new.tiebreak_score is not null
    or new.completed_sets <> '[]'::jsonb then
    raise exception 'Americano nepouziva tenisove skore.';
  end if;
  if drawn and new.started_at is null then raise exception 'Chyba cas zaciatku zapasu.'; end if;
  if new.finished_at is not null and new.ended_early_at is null and count_points <> 12 then
    raise exception 'Americano sa konci po dvanastich bodoch.';
  end if;
  return new;
end;
$$;
commit;
