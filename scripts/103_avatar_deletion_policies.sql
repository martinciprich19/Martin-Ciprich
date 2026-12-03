-- Supabase SQL Editor: apply after 015, 071 and 079 (014 for legacy avatars).
-- Policies authorize Storage API operations; they do not delete any objects.
-- Super admins can delete eligible player photos independently of account
-- deletion. Other existing permissive policies may also grant access.
begin;

do $$
begin
  if to_regclass('storage.objects') is null
    or to_regclass('storage.buckets') is null
    or to_regclass('auth.users') is null
    or to_regclass('public.arena_admins') is null
    or to_regprocedure('public.is_super_admin()') is null
    or to_regprocedure('storage.foldername(text)') is null then
    raise exception 'Missing Storage or admin prerequisites; apply migrations 015, 071 and 079 first.';
  end if;
  if not exists (select 1 from storage.buckets where id = 'avatars') then
    raise exception 'Missing avatars bucket; apply migration 015 first.';
  end if;
end;
$$;

-- Check the target against server-controlled account data, not user metadata.
create or replace function public.super_admin_can_delete_player_avatar(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and public.is_super_admin()
    and exists (
      select 1
      from auth.users target
      where target.id::text = (storage.foldername(p_path))[1]
        and target.id <> auth.uid()
        and coalesce(target.raw_app_meta_data ->> 'role', '') <> 'super_admin'
        and not exists (
          select 1 from public.arena_admins manager where manager.user_id = target.id
        )
    );
$$;

revoke all on function public.super_admin_can_delete_player_avatar(text) from public, anon;
grant execute on function public.super_admin_can_delete_player_avatar(text) to authenticated;

-- SELECT is also needed by Supabase Storage for DELETE/list operations.
drop policy if exists "Riva avatar owner select for deletion" on storage.objects;
create policy "Riva avatar owner select for deletion"
  on storage.objects for select to authenticated
  using (
    bucket_id in ('avatars', 'player-avatars')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Riva avatar owner delete" on storage.objects;
create policy "Riva avatar owner delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id in ('avatars', 'player-avatars')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Riva super admin player avatar select" on storage.objects;
create policy "Riva super admin player avatar select"
  on storage.objects for select to authenticated
  using (
    bucket_id in ('avatars', 'player-avatars')
    and public.super_admin_can_delete_player_avatar(name)
  );

drop policy if exists "Riva super admin player avatar delete" on storage.objects;
create policy "Riva super admin player avatar delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id in ('avatars', 'player-avatars')
    and public.super_admin_can_delete_player_avatar(name)
  );

commit;
