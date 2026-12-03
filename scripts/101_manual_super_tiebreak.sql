-- Apply after 100. Keep the existing RPC signature and approval workflow.
begin;

create or replace function public.submit_match_result(
  p_arena_name text,
  p_match_date timestamptz,
  p_sets jsonb,
  p_team1_player1_id bigint,
  p_team1_player2_id bigint,
  p_team2_player1_id bigint,
  p_team2_player2_id bigint
)
returns text language plpgsql security definer set search_path = public as $$
declare
  current_profile_id bigint;
  participant_ids bigint[] := array[p_team1_player1_id, p_team1_player2_id, p_team2_player1_id, p_team2_player2_id];
  set_record jsonb;
  set_index integer := 0;
  first_score integer;
  second_score integer;
  super_tiebreak boolean;
  team1_sets integer := 0;
  team2_sets integer := 0;
  team1_games integer := 0;
  team2_games integer := 0;
  saved public.matches%rowtype;
begin
  if auth.uid() is null then raise exception 'Prihlásenie je potrebné.'; end if;
  if p_team1_player1_id is null or p_team1_player2_id is null
    or p_team2_player1_id is null or p_team2_player2_id is null then
    raise exception 'Vyber všetkých štyroch hráčov.';
  end if;
  if (select count(distinct participant) from unnest(participant_ids) as participant) <> 4
    or (select count(*) from public.proffiles where id = any(participant_ids)) <> 4 then
    raise exception 'Vyber štyroch rôznych registrovaných hráčov.';
  end if;
  select id into current_profile_id from public.proffiles
    where lower(email) = lower(auth.jwt() ->> 'email') limit 1;
  if current_profile_id is null or not (current_profile_id = any(participant_ids)) then
    raise exception 'Výsledok môže zadať iba účastník zápasu.';
  end if;
  if p_match_date is null or nullif(trim(p_arena_name), '') is null then
    raise exception 'Vyplň dátum zápasu a arénu.';
  end if;
  if p_sets is null or jsonb_typeof(p_sets) <> 'array' then
    raise exception 'Neplatné skóre zápasu.';
  end if;
  if jsonb_array_length(p_sets) not in (2, 3) then
    raise exception 'Zápas musí mať dva alebo tri sety.';
  end if;
  for set_record in select value from jsonb_array_elements(p_sets) loop
    set_index := set_index + 1;
    if team1_sets = 2 or team2_sets = 2 then
      raise exception 'Po dvoch víťazných setoch sa ďalší set nehrá.';
    end if;
    if set_record ? 'type' and (jsonb_typeof(set_record -> 'type') <> 'string'
      or set_record ->> 'type' <> 'super_tiebreak') then
      raise exception 'Neplatný typ setu.';
    end if;
    super_tiebreak := coalesce(set_record ->> 'type' = 'super_tiebreak', false);
    if super_tiebreak and (set_index <> 3 or team1_sets <> 1 or team2_sets <> 1) then
      raise exception 'Super tajbrejk je povolený iba ako tretí set pri stave 1:1.';
    end if;
    if coalesce(jsonb_typeof(set_record -> 'team1Score'), '') <> 'number'
      or coalesce(jsonb_typeof(set_record -> 'team2Score'), '') <> 'number'
      or coalesce(set_record ->> 'team1Score', '') !~ '^[0-9]+$'
      or coalesce(set_record ->> 'team2Score', '') !~ '^[0-9]+$'
      or (set_record ->> 'team1Score')::numeric > 2147483647
      or (set_record ->> 'team2Score')::numeric > 2147483647 then
      raise exception 'Skóre musí obsahovať platné celé nezáporné čísla.';
    end if;
    first_score := (set_record ->> 'team1Score')::integer;
    second_score := (set_record ->> 'team2Score')::integer;
    if super_tiebreak then
      if greatest(first_score, second_score) < 10 or abs(first_score - second_score) < 2 then
        raise exception 'Super tajbrejk musí skončiť aspoň 10 bodmi a rozdielom dvoch bodov.';
      end if;
    elsif not (
      (greatest(first_score, second_score) = 6 and least(first_score, second_score) <= 4)
      or (greatest(first_score, second_score) = 7 and least(first_score, second_score) in (5, 6))
    ) then raise exception 'Neplatný výsledok setu.'; end if;
    team1_sets := team1_sets + case when first_score > second_score then 1 else 0 end;
    team2_sets := team2_sets + case when second_score > first_score then 1 else 0 end;
    if not super_tiebreak then
      team1_games := team1_games + first_score;
      team2_games := team2_games + second_score;
    end if;
  end loop;
  if greatest(team1_sets, team2_sets) <> 2 then
    raise exception 'Zápas musí mať dvojicu s dvoma víťaznými setmi.';
  end if;

  insert into public.matches (
    player1_id, team1_player1_id, team1_player2_id,
    player2_id, team2_player1_id, team2_player2_id,
    winner_id, match_date, status, player1_sets_won, player2_sets_won,
    player1_games_won, player2_games_won, result_sets, arena_name, submitted_by,
    approved_profile_ids
  ) values (
    p_team1_player1_id, p_team1_player1_id, p_team1_player2_id,
    p_team2_player1_id, p_team2_player1_id, p_team2_player2_id,
    case when team1_sets = 2 then p_team1_player1_id else p_team2_player1_id end,
    p_match_date, 'pending', team1_sets, team2_sets,
    team1_games, team2_games, p_sets, trim(p_arena_name), current_profile_id, '{}'
  ) returning * into saved;
  if saved.player1_id is distinct from p_team1_player1_id
    or saved.team1_player1_id is distinct from p_team1_player1_id
    or saved.team1_player2_id is distinct from p_team1_player2_id
    or saved.player2_id is distinct from p_team2_player1_id
    or saved.team2_player1_id is distinct from p_team2_player1_id
    or saved.team2_player2_id is distinct from p_team2_player2_id then
    raise exception 'Hráči zápasu boli pri ukladaní zmenení (skontroluj triggery na tabuľke matches).';
  end if;
  return saved.id::text;
end;
$$;

revoke all on function public.submit_match_result(text, timestamptz, jsonb, bigint, bigint, bigint, bigint) from public, anon;
grant execute on function public.submit_match_result(text, timestamptz, jsonb, bigint, bigint, bigint, bigint) to authenticated;
notify pgrst, 'reload schema';
commit;
