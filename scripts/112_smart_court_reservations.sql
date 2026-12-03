-- Apply after 071 and 079. This prepares storage; it does not connect an arena.
begin;

create table if not exists public.smart_court_reservations (
  id bigint generated always as identity primary key,
  arena_id bigint not null references public.arenas(id),
  court_id bigint not null references public.arena_courts(id),
  external_id text not null check (char_length(btrim(external_id)) between 1 and 200),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null check (status in ('confirmed', 'cancelled')),
  source_updated_at timestamptz not null,
  received_at timestamptz not null default now(),
  unique (arena_id, external_id),
  check (ends_at > starts_at)
);

create index if not exists smart_court_reservations_received_idx
  on public.smart_court_reservations (received_at desc, id desc);
alter table public.smart_court_reservations enable row level security;
revoke all on public.smart_court_reservations from public, anon, authenticated;

create or replace function public.super_admin_list_smart_reservations(p_offset integer default 0)
returns table (
  id bigint, arena_name text, court_name text, external_id text,
  starts_at timestamptz, ends_at timestamptz, status text, received_at timestamptz
)
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_super_admin() then
    raise exception 'Super Admin access required.' using errcode = '42501';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'Invalid offset.' using errcode = '22023';
  end if;
  return query
    select r.id, a.name, c.name, r.external_id, r.starts_at, r.ends_at, r.status, r.received_at
    from public.smart_court_reservations r
    join public.arenas a on a.id = r.arena_id
    join public.arena_courts c on c.id = r.court_id
    order by r.received_at desc, r.id desc
    limit 51 offset p_offset;
end;
$$;
revoke all on function public.super_admin_list_smart_reservations(integer) from public, anon, authenticated;
grant execute on function public.super_admin_list_smart_reservations(integer) to authenticated;

create or replace function public.ingest_smart_court_reservation(
  p_arena_id bigint, p_court_id bigint, p_external_id text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_status text, p_source_updated_at timestamptz
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  existing public.smart_court_reservations%rowtype;
begin
  if p_arena_id is null or p_court_id is null or p_external_id is null
    or char_length(btrim(p_external_id)) not between 1 and 200
    or p_external_id <> btrim(p_external_id)
    or p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at
    or p_status is null or p_status not in ('confirmed', 'cancelled') or p_source_updated_at is null then
    raise exception 'Invalid reservation data.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.arena_courts c where c.id = p_court_id and c.arena_id = p_arena_id) then
    raise exception 'Court does not belong to arena.' using errcode = '22023';
  end if;

  insert into public.smart_court_reservations
    (arena_id, court_id, external_id, starts_at, ends_at, status, source_updated_at)
  values
    (p_arena_id, p_court_id, p_external_id, p_starts_at, p_ends_at, p_status, p_source_updated_at)
  on conflict (arena_id, external_id) do update
    set court_id = excluded.court_id, starts_at = excluded.starts_at,
        ends_at = excluded.ends_at, status = excluded.status,
        source_updated_at = excluded.source_updated_at, received_at = now()
    where public.smart_court_reservations.source_updated_at < excluded.source_updated_at;

  if found then return 'saved'; end if;
  select * into existing from public.smart_court_reservations r
    where r.arena_id = p_arena_id and r.external_id = p_external_id;
  if existing.source_updated_at = p_source_updated_at
    and (existing.court_id, existing.starts_at, existing.ends_at, existing.status)
      is distinct from (p_court_id, p_starts_at, p_ends_at, p_status) then
    raise exception 'Conflicting reservation update timestamp.' using errcode = '22023';
  end if;
  return 'unchanged';
end;
$$;
revoke all on function public.ingest_smart_court_reservation(bigint,bigint,text,timestamptz,timestamptz,text,timestamptz) from public, anon, authenticated;
grant execute on function public.ingest_smart_court_reservation(bigint,bigint,text,timestamptz,timestamptz,text,timestamptz) to service_role;

commit;
notify pgrst, 'reload schema';
