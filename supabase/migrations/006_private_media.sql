-- Run before the private-media release. No objects are moved or deleted here.
begin;

insert into storage.buckets (id, name, public)
values ('Artmind-private', 'Artmind-private', false)
on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1 from storage.buckets
    where id = 'Artmind-private' and name = 'Artmind-private' and public is false
  ) then
    raise exception 'Artmind-private must be a private bucket';
  end if;
end $$;

-- Existing permissive policies for unrelated buckets must not grant access.
drop policy if exists artmind_private_objects on storage.objects;
create policy artmind_private_objects on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'Artmind-private')
  with check (bucket_id <> 'Artmind-private');

drop policy if exists artmind_private_bucket on storage.buckets;
create policy artmind_private_bucket on storage.buckets
  as restrictive for all to anon, authenticated
  using (id <> 'Artmind-private')
  with check (id <> 'Artmind-private');

alter table artmind.uploads add column if not exists guest_hash text;
alter table artmind.artworks alter column is_public set default false;

-- Only Nitro (service_role) can assign object references, ownership and publication.
revoke all on artmind.uploads, artmind.artworks from anon, authenticated;
grant select on artmind.artworks to anon, authenticated;
grant all on artmind.uploads, artmind.artworks to service_role;

drop policy if exists artmind_artwork_visibility on artmind.artworks;
create policy artmind_artwork_visibility on artmind.artworks
  as restrictive for select to anon, authenticated
  using ((is_public and status = 'published') or user_id = (select auth.uid()));

-- Signup creates profiles via the existing security definer trigger.
revoke all on artmind.profiles from anon, authenticated;
grant select on artmind.profiles to anon, authenticated;
grant update (display_name, avatar_url) on artmind.profiles to authenticated;

commit;
