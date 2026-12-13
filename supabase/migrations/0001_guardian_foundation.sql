create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default 'SAFEGUARD user',
  phone_number text,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, phone_number)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), nullif(split_part(coalesce(new.email, ''), '@', 1), ''), 'SAFEGUARD user'),
    new.phone
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

create table public.trusted_contacts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  slot smallint not null check (slot between 1 and 4),
  contact_name text not null check (char_length(trim(contact_name)) between 1 and 100),
  phone_number text not null check (phone_number ~ '^\+[1-9][0-9]{7,14}$'),
  relationship text,
  whatsapp_opt_in boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (owner_id, phone_number)
);

create unique index active_contact_slots_unique
on public.trusted_contacts(owner_id, slot)
where is_active = true;

create table public.emergency_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'active'
    check (status in ('active', 'resolved', 'cancelled')),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  last_latitude double precision check (last_latitude between -90 and 90),
  last_longitude double precision check (last_longitude between -180 and 180),
  last_accuracy_m double precision check (last_accuracy_m is null or last_accuracy_m >= 0),
  device_battery_percent integer check (device_battery_percent between 0 and 100),
  recording_status text not null default 'not_started'
    check (recording_status in ('not_started', 'recording', 'uploading', 'uploaded', 'failed'))
);

create unique index one_active_session_per_owner
on public.emergency_sessions(owner_id)
where status = 'active';

create table public.location_points (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.emergency_sessions(id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision check (accuracy_m is null or accuracy_m >= 0),
  captured_at timestamptz not null default now()
);

create index location_session_time_idx
on public.location_points(session_id, captured_at desc);

create table public.evidence_files (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.emergency_sessions(id) on delete cascade,
  media_type text not null check (media_type in ('audio', 'video')),
  storage_path text not null unique,
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  sha256 text,
  uploaded_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.emergency_sessions(id) on delete cascade,
  contact_id uuid references public.trusted_contacts(id) on delete set null,
  channel text not null default 'whatsapp',
  status text not null default 'queued'
    check (status in ('queued', 'sent', 'delivered', 'failed')),
  provider_message_id text,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.trusted_contacts enable row level security;
alter table public.emergency_sessions enable row level security;
alter table public.location_points enable row level security;
alter table public.evidence_files enable row level security;
alter table public.notification_logs enable row level security;

create policy "profile owner can read"
on public.profiles for select to authenticated
using (id = (select auth.uid()));

create policy "profile owner can update"
on public.profiles for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

create policy "owner manages own trusted contacts"
on public.trusted_contacts for all to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));

create policy "owner reads own emergency sessions"
on public.emergency_sessions for select to authenticated
using (owner_id = (select auth.uid()));

create policy "owner creates own emergency sessions"
on public.emergency_sessions for insert to authenticated
with check (owner_id = (select auth.uid()));

create policy "owner updates own emergency sessions"
on public.emergency_sessions for update to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));

create policy "owner reads own location points"
on public.location_points for select to authenticated
using (
  exists (
    select 1 from public.emergency_sessions s
    where s.id = session_id and s.owner_id = (select auth.uid())
  )
);

create policy "owner adds points to own active sessions"
on public.location_points for insert to authenticated
with check (
  exists (
    select 1 from public.emergency_sessions s
    where s.id = session_id
      and s.owner_id = (select auth.uid())
      and s.status = 'active'
  )
);

create policy "owner reads own evidence metadata"
on public.evidence_files for select to authenticated
using (
  exists (
    select 1 from public.emergency_sessions s
    where s.id = session_id and s.owner_id = (select auth.uid())
  )
);

create policy "owner reads own notification logs"
on public.notification_logs for select to authenticated
using (
  exists (
    select 1 from public.emergency_sessions s
    where s.id = session_id and s.owner_id = (select auth.uid())
  )
);

-- Private bucket. Storage object paths must begin with the authenticated owner's UUID.
insert into storage.buckets (id, name, public)
values ('emergency-evidence', 'emergency-evidence', false)
on conflict (id) do nothing;

create policy "owner uploads evidence to own folder"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'emergency-evidence'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "owner reads evidence from own folder"
on storage.objects for select to authenticated
using (
  bucket_id = 'emergency-evidence'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "owner deletes evidence from own folder"
on storage.objects for delete to authenticated
using (
  bucket_id = 'emergency-evidence'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
