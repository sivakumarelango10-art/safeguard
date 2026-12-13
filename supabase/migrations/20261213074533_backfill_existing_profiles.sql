-- Backfill public.profiles for Supabase Auth users created before 0001_guardian_foundation.sql.
-- Idempotent and preserves any existing profile rows.

insert into public.profiles (
  id,
  full_name,
  phone_number
)
select
  u.id,
  coalesce(
    nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), ''),
    nullif(btrim(split_part(coalesce(u.email, ''), '@', 1)), ''),
    'SAFEGUARD user'
  ),
  u.phone
from auth.users as u
on conflict (id) do nothing;
