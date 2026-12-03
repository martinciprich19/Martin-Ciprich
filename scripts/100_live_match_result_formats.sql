-- Apply after 099. Restore format-aware result submission while preserving
-- QR device/admin permissions and cross-country QR arena routing.
begin;

create or replace function public.submit_finished_qr_live_match()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  set_score jsonb;
  set_index integer := 0;
  a integer;
  b integer;
  a_sets integer := 0;
  b_sets integer := 0;
  a_games integer := 0;
  b_games integer := 0;
  result_sets jsonb := '[]'::jsonb;
  saved public.matches%rowtype;
  challenge public.challenges%rowtype;
  deciding_super_tiebreak boolean;
  pro_set boolean;
begin
  pro_set := new.set_format = 'pro_set';
  if (new.qr_created_by is null and new.challenge_id is null)
    or new.official_result_id is not null or new.ended_early_at is not null
    or (pro_set and new.team_a_sets < 1 and new.team_b_sets < 1)
    or (not pro_set and new.team_a_sets < 2 and new.team_b_sets < 2) then
    return new;
  end if;
  if not public.can_manage_live_match(new.id) then
    raise exception 'Vysledok moze odoslat iba zariadenie zapasu alebo opravneny spravca areny.';
  end if;
  if new.challenge_id is not null then
    select * into challenge from public.challenges where id::text = new.challenge_id;
    if not found or challenge.status <> 'accepted' or not new.is_pin_activated then
      raise exception 'Vyzva nie je aktivovana na odohranie zapasu.';
    end if;
    new.team_a_player1_id := challenge.challenger_1_id;
    new.team_a_player2_id := challenge.challenger_2_id;
    new.team_b_player1_id := challenge.challenged_1_id;
    new.team_b_player2_id := challenge.challenged_2_id;
  end if;
  if (select count(distinct id) from unnest(array[new.team_a_player1_id, new.team_a_player2_id,
    new.team_b_player1_id, new.team_b_player2_id]) id where id is not null) <> 4 then
    raise exception 'Vysledok musi mat styroch roznych registrovanych hracov.';
  end if;
  if jsonb_typeof(new.completed_sets) <> 'array'
    or (pro_set and jsonb_array_length(new.completed_sets) <> 1)
    or (not pro_set and jsonb_array_length(new.completed_sets) not in (2, 3)) then
    raise exception 'Pocet ukoncenych setov nesuhlasi s formatom zapasu.';
  end if;
  for set_score in select value from jsonb_array_elements(new.completed_sets) loop
    set_index := set_index + 1;
    if a_sets >= (case when pro_set then 1 else 2 end)
      or b_sets >= (case when pro_set then 1 else 2 end)
      or jsonb_typeof(set_score) <> 'array' or jsonb_array_length(set_score) <> 2
      or coalesce(set_score ->> 0, '') !~ '^[0-9]+$'
      or coalesce(set_score ->> 1, '') !~ '^[0-9]+$' then
      raise exception 'Neplatne vysledky setov.';
    end if;
    a := (set_score ->> 0)::integer;
    b := (set_score ->> 1)::integer;
    deciding_super_tiebreak := not pro_set and set_index = 3
      and new.third_set_format = 'super_tiebreak' and a_sets = 1 and b_sets = 1;
    if deciding_super_tiebreak then
      if greatest(a, b) < 10 or abs(a - b) < 2 then
        raise exception 'Super tajbrejk musi skoncit najmenej 10 bodmi a rozdielom dvoch.';
      end if;
    elsif pro_set then
      if not ((greatest(a, b) = 8 and least(a, b) <= 6)
        or (greatest(a, b) = 9 and least(a, b) in (7, 8))) then
        raise exception 'Neplatny vysledok Pro-Setu.';
      end if;
    elsif new.set_format = 'seven_games_no_tiebreak' then
      if greatest(a, b) <> 7 or least(a, b) > 6 then
        raise exception 'Set bez tajbrejku musi skoncit vysledkom 7:0 az 7:6.';
      end if;
    elsif not ((greatest(a, b) = 6 and least(a, b) <= 4)
      or (greatest(a, b) = 7 and least(a, b) in (5, 6))) then
      raise exception 'Neplatny vysledok klasickeho setu.';
    end if;
    a_sets := a_sets + case when a > b then 1 else 0 end;
    b_sets := b_sets + case when b > a then 1 else 0 end;
    if not deciding_super_tiebreak then
      a_games := a_games + a;
      b_games := b_games + b;
    end if;
    result_sets := result_sets || jsonb_build_array(jsonb_build_object('team1Score', a, 'team2Score', b));
  end loop;
  if a_sets <> new.team_a_sets or b_sets <> new.team_b_sets
    or greatest(a_sets, b_sets) <> (case when pro_set then 1 else 2 end)
    or new.started_at is null or new.finished_at is null then
    raise exception 'Konecny vysledok alebo cas zapasu je neplatny.';
  end if;

  insert into public.matches (
    player1_id, team1_player1_id, team1_player2_id,
    player2_id, team2_player1_id, team2_player2_id,
    winner_id, match_date, status, player1_sets_won, player2_sets_won,
    player1_games_won, player2_games_won, result_sets, arena_name, submitted_by,
    approved_profile_ids, qr_live_match_id
  ) values (
    new.team_a_player1_id, new.team_a_player1_id, new.team_a_player2_id,
    new.team_b_player1_id, new.team_b_player1_id, new.team_b_player2_id,
    case when a_sets > b_sets then new.team_a_player1_id else new.team_b_player1_id end,
    new.started_at, 'pending', a_sets, b_sets, a_games, b_games,
    result_sets, new.qr_arena_name, coalesce(new.qr_created_by, new.team_a_player1_id), '{}',
    case when new.qr_created_by is not null then new.id else null end
  ) returning * into saved;
  if saved.player1_id is distinct from new.team_a_player1_id
    or saved.team1_player1_id is distinct from new.team_a_player1_id
    or saved.team1_player2_id is distinct from new.team_a_player2_id
    or saved.player2_id is distinct from new.team_b_player1_id
    or saved.team2_player1_id is distinct from new.team_b_player1_id
    or saved.team2_player2_id is distinct from new.team_b_player2_id then
    raise exception 'Ucastnici oficialneho vysledku boli pri ukladani zmeneni.';
  end if;
  new.official_result_id := saved.id::text;
  return new;
end;
$$;
revoke all on function public.submit_finished_qr_live_match() from public;

notify pgrst, 'reload schema';
commit;
