-- Apply after 069, 072 and 077. Recalculate from confirmed match results.
begin;

alter table public.proffiles
  add column if not exists home_venue_id bigint references public.arenas(id) on delete set null,
  add column if not exists auto_venue_id bigint references public.arenas(id) on delete set null;

create or replace function public.guard_profile_national_membership()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.country_code is distinct from old.country_code then
    raise exception 'National league membership cannot be changed through profile updates.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_profile_national_membership() from public, anon, authenticated;
drop trigger if exists c_guard_profile_national_membership on public.proffiles;
create trigger c_guard_profile_national_membership before insert or update on public.proffiles
  for each row execute function public.guard_profile_national_membership();

create or replace function public.recalculate_auto_venue_for_profile(target_profile_id bigint)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  target_auth_id uuid;
  selected_venue_id bigint;
begin
  -- Match statistics use the same lock before updating player profiles.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('spl.recalculate_player_stats'));
  select u.id into target_auth_id
  from public.proffiles p
  left join auth.users u on lower(u.email) = lower(p.email)
  where p.id = target_profile_id
  for update of p;

  if not found then return null; end if;

  select venue.id into selected_venue_id
  from public.matches m
  left join lateral (
    select coalesce(court.arena_id::text, challenge.arena_id::text) as arena_id
    from public.live_matches game
    left join public.arena_courts court on court.id = game.court_id
    left join public.challenges challenge on challenge.id::text = game.challenge_id
    where game.official_result_id = m.id::text
      or game.id::text = to_jsonb(m) ->> 'qr_live_match_id'
    order by game.id
    limit 1
  ) live_venue on true
  cross join lateral (
    select a.id
    from public.arenas a
    where (
        (coalesce(to_jsonb(m) ->> 'arena_id', live_venue.arena_id) is not null
          and a.id::text = coalesce(to_jsonb(m) ->> 'arena_id', live_venue.arena_id))
        or (coalesce(to_jsonb(m) ->> 'arena_id', live_venue.arena_id) is null and nullif(trim(m.arena_name), '') is not null
          and lower(trim(a.name)) = lower(trim(m.arena_name))
          and 1 = (select count(*) from public.arenas same_name
            where lower(trim(same_name.name)) = lower(trim(m.arena_name))))
      )
  ) venue
  where m.status in ('confirmed', 'approved')
    and (target_profile_id in (m.player1_id, m.team1_player2_id, m.player2_id, m.team2_player2_id)
      or (target_auth_id is not null and (
        (to_jsonb(m) -> 'team_a') @> to_jsonb(array[target_auth_id::text])
        or (to_jsonb(m) -> 'team_b') @> to_jsonb(array[target_auth_id::text])
      )))
  group by venue.id
  order by count(*) desc, max(coalesce(m.match_date, nullif(to_jsonb(m) ->> 'played_at', '')::timestamptz)) desc nulls last, venue.id
  limit 1;

  update public.proffiles
  set auto_venue_id = selected_venue_id,
      home_venue_id = coalesce(selected_venue_id, home_venue_id)
  where id = target_profile_id
    and (auto_venue_id is distinct from selected_venue_id
      or (selected_venue_id is not null and home_venue_id is distinct from selected_venue_id));
  return selected_venue_id;
end;
$$;

create or replace function public.recalculate_auto_venue_for_user(target_auth_user_id uuid)
returns bigint language plpgsql security definer set search_path = '' as $$
declare target_profile_id bigint;
begin
  select p.id into target_profile_id
  from auth.users u join public.proffiles p on lower(p.email) = lower(u.email)
  where u.id = target_auth_user_id limit 1;
  return public.recalculate_auto_venue_for_profile(target_profile_id);
end;
$$;

create or replace function public.refresh_my_auto_venue()
returns bigint language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  return public.recalculate_auto_venue_for_user(auth.uid());
end;
$$;

create or replace function public.refresh_auto_venues_after_match_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  profile_ids bigint[] := '{}'::bigint[];
  old_data jsonb;
  new_data jsonb;
  target_profile_id bigint;
begin
  if tg_op = 'INSERT' and new.status not in ('confirmed', 'approved') then return null; end if;
  if tg_op = 'DELETE' and old.status not in ('confirmed', 'approved') then return null; end if;
  if tg_op = 'UPDATE' then
    if old.status not in ('confirmed', 'approved') and new.status not in ('confirmed', 'approved') then return null; end if;
    if jsonb_build_array(old.status, old.arena_name, old.match_date,
        old.player1_id, old.team1_player2_id, old.player2_id, old.team2_player2_id,
        to_jsonb(old) -> 'arena_id', to_jsonb(old) -> 'played_at', to_jsonb(old) -> 'team_a', to_jsonb(old) -> 'team_b')
      is not distinct from jsonb_build_array(new.status, new.arena_name, new.match_date,
        new.player1_id, new.team1_player2_id, new.player2_id, new.team2_player2_id,
        to_jsonb(new) -> 'arena_id', to_jsonb(new) -> 'played_at', to_jsonb(new) -> 'team_a', to_jsonb(new) -> 'team_b')
    then return null; end if;
  end if;
  if tg_op <> 'INSERT' then
    profile_ids := profile_ids || array[old.player1_id, old.team1_player2_id, old.player2_id, old.team2_player2_id];
    old_data := to_jsonb(old);
  end if;
  if tg_op <> 'DELETE' then
    profile_ids := profile_ids || array[new.player1_id, new.team1_player2_id, new.player2_id, new.team2_player2_id];
    new_data := to_jsonb(new);
  end if;
  for target_profile_id in
    select p.id from public.proffiles p
    where p.id = any(profile_ids) or exists (
      select 1 from auth.users u where lower(u.email) = lower(p.email) and (
        (old_data -> 'team_a') @> to_jsonb(array[u.id::text])
        or (old_data -> 'team_b') @> to_jsonb(array[u.id::text])
        or (new_data -> 'team_a') @> to_jsonb(array[u.id::text])
        or (new_data -> 'team_b') @> to_jsonb(array[u.id::text])
      )
    ) order by p.id
  loop
    perform public.recalculate_auto_venue_for_profile(target_profile_id);
  end loop;
  return null;
end;
$$;

revoke all on function public.recalculate_auto_venue_for_profile(bigint) from public, anon, authenticated;
revoke all on function public.recalculate_auto_venue_for_user(uuid) from public, anon, authenticated;
revoke all on function public.refresh_my_auto_venue() from public, anon;
grant execute on function public.refresh_my_auto_venue() to authenticated;
revoke all on function public.refresh_auto_venues_after_match_change() from public, anon, authenticated;

drop trigger if exists matches_refresh_auto_venues on public.matches;
create trigger matches_refresh_auto_venues
  after insert or update or delete on public.matches
  for each row execute function public.refresh_auto_venues_after_match_change();

do $$
declare target_profile_id bigint;
begin
  for target_profile_id in select id from public.proffiles order by id loop
    perform public.recalculate_auto_venue_for_profile(target_profile_id);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
