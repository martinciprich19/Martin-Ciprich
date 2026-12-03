-- Player-submitted reports are private to Super Admin. Apply after 079.
-- Safe to reapply; existing reports are retained.
begin;

create table if not exists public.app_bug_reports (
  id uuid primary key,
  reporter_id uuid references auth.users(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 3 and 150),
  description text not null check (char_length(btrim(description)) between 10 and 5000),
  status text not null default 'new' check (status in ('new', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  check ((status = 'resolved') = (resolved_at is not null))
);
create index if not exists app_bug_reports_created_idx on public.app_bug_reports(created_at desc, id desc);
alter table public.app_bug_reports enable row level security;
revoke all on public.app_bug_reports from public, anon, authenticated;
grant select on public.app_bug_reports to authenticated;
drop policy if exists app_bug_reports_super_read on public.app_bug_reports;
create policy app_bug_reports_super_read on public.app_bug_reports
  for select to authenticated using ((select public.is_super_admin()));

create or replace function public.submit_app_bug_report(p_id uuid, p_title text, p_description text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  existing public.app_bug_reports;
begin
  if caller is null then raise exception 'Na nahlásenie chyby musíš byť prihlásený.' using errcode = '42501'; end if;
  if p_id is null or p_title is null or p_description is null
    or char_length(btrim(p_title)) not between 3 and 150
    or char_length(btrim(p_description)) not between 10 and 5000 then
    raise exception 'Vyplň názov (3–150 znakov) a popis chyby (10–5000 znakov).' using errcode = '22023';
  end if;
  -- The same request ID can be safely retried after a lost response.
  insert into public.app_bug_reports(id, reporter_id, title, description)
    values(p_id, caller, btrim(p_title), btrim(p_description))
    on conflict (id) do nothing;
  select * into existing from public.app_bug_reports where id = p_id;
  if existing.reporter_id is distinct from caller or existing.title <> btrim(p_title)
    or existing.description <> btrim(p_description) then
    raise exception 'Identifikátor hlásenia sa už používa.' using errcode = '22023';
  end if;
  return p_id;
end;
$$;
revoke all on function public.submit_app_bug_report(uuid,text,text) from public, anon;
grant execute on function public.submit_app_bug_report(uuid,text,text) to authenticated;

create or replace function public.super_admin_set_bug_report_status(p_id uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  previous_status text;
begin
  if auth.uid() is null or not public.is_super_admin() then
    raise exception 'Super Admin access required.' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('new', 'resolved') then
    raise exception 'Neplatný stav hlásenia.' using errcode = '22023';
  end if;
  select status into previous_status from public.app_bug_reports where id = p_id for update;
  if not found then raise exception 'Hlásenie neexistuje.' using errcode = 'P0002'; end if;
  if previous_status = p_status then return; end if;
  update public.app_bug_reports set status = p_status,
    resolved_at = case when p_status = 'resolved' then now() else null end
    where id = p_id;
  insert into public.super_admin_audit_log(actor_id, action, target_type, target_id, details)
    values(auth.uid(), 'bug_report.status_changed', 'app_bug_report', p_id::text,
      jsonb_build_object('before', previous_status, 'after', p_status));
end;
$$;
revoke all on function public.super_admin_set_bug_report_status(uuid,text) from public, anon;
grant execute on function public.super_admin_set_bug_report_status(uuid,text) to authenticated;

commit;
notify pgrst, 'reload schema';