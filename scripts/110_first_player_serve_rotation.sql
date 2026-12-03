-- Apply after 104 before deploying clients that select per_point_first.
begin;

alter table public.live_matches drop constraint if exists live_serve_rotation;
alter table public.live_matches add constraint live_serve_rotation
  check (serve_rotation in ('per_game', 'per_point', 'per_point_first'));

create or replace function public.set_live_serve_rotation(p_match_id uuid, p_serve_rotation text)
returns void language plpgsql set search_path = '' as $$
begin
  if p_serve_rotation is null or p_serve_rotation not in ('per_game', 'per_point', 'per_point_first') then
    raise exception 'Neplatne pravidlo podania.';
  end if;
  update public.live_matches set serve_rotation = p_serve_rotation
    where id = p_match_id and serve_rotation is distinct from p_serve_rotation;
end;
$$;
revoke all on function public.set_live_serve_rotation(uuid, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
