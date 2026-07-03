-- =====================================================================
-- 0002_storage_buckets.sql — private user-uploads + generated buckets
-- with Storage RLS scoped by the first path segment ({uid} = auth.uid()).
-- Object paths are always `{uid}/{uuid}.{ext}`, so foldername(name)[1] = uid.
-- Signed upload URLs (minted server-side via the secret key) bypass RLS;
-- these policies govern direct client access and cross-user reads.
-- =====================================================================

insert into storage.buckets (id, name, public)
values
  ('user-uploads', 'user-uploads', false),
  ('generated',    'generated',    false)
on conflict (id) do nothing;

-- RLS is already enabled on storage.objects by Supabase.

-- ---------- user-uploads: owner has full control of own folder ----------
create policy "user_uploads_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "user_uploads_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "user_uploads_update_own" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "user_uploads_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ---------- generated: owner may READ own folder only ----------
-- Writes to `generated` are server-side (secret key bypasses RLS); no client
-- INSERT/UPDATE/DELETE policy ⇒ RLS denies all client writes here.
create policy "generated_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'generated'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
