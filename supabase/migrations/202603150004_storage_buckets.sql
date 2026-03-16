insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'avatars',
    'avatars',
    true,
    5242880,
    array['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'salon-assets',
    'salon-assets',
    true,
    20971520,
    array['image/jpeg', 'image/png', 'image/webp']
  )
on conflict (id) do nothing;

drop policy if exists "public_read_cutsoon_assets" on storage.objects;
create policy "public_read_cutsoon_assets"
on storage.objects for select
using (bucket_id in ('avatars', 'salon-assets'));

drop policy if exists "authenticated_upload_cutsoon_assets" on storage.objects;
create policy "authenticated_upload_cutsoon_assets"
on storage.objects for insert
to authenticated
with check (
  bucket_id in ('avatars', 'salon-assets')
  and owner = auth.uid()
);

drop policy if exists "owners_update_cutsoon_assets" on storage.objects;
create policy "owners_update_cutsoon_assets"
on storage.objects for update
to authenticated
using (bucket_id in ('avatars', 'salon-assets') and owner = auth.uid())
with check (bucket_id in ('avatars', 'salon-assets') and owner = auth.uid());

drop policy if exists "owners_delete_cutsoon_assets" on storage.objects;
create policy "owners_delete_cutsoon_assets"
on storage.objects for delete
to authenticated
using (bucket_id in ('avatars', 'salon-assets') and owner = auth.uid());
