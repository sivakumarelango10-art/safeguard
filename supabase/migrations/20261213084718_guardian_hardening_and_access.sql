-- SAFEGUARD Phases 2-6 database hardening and consent-based guardian access system.
-- Never modifies already-applied migrations (0001_guardian_foundation, 20261213074533_backfill_existing_profiles).

-- =============================================================================
-- 1. Harden existing trigger functions against direct RPC invocation
-- =============================================================================
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.rls_auto_enable() from public, anon, authenticated;

-- =============================================================================
-- 2. Trusted contacts hardening (Phase 2)
-- =============================================================================
alter table public.trusted_contacts
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists whatsapp_opt_in_at timestamptz;

update public.trusted_contacts
set whatsapp_opt_in_at = created_at
where whatsapp_opt_in = true
  and whatsapp_opt_in_at is null;

alter table public.trusted_contacts
  drop constraint if exists trusted_contacts_relationship_length_check;

alter table public.trusted_contacts
  add constraint trusted_contacts_relationship_length_check
  check (relationship is null or char_length(btrim(relationship)) <= 60);

create or replace function public.sync_trusted_contact_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.contact_name := btrim(new.contact_name);
  new.phone_number := btrim(new.phone_number);
  new.relationship := nullif(btrim(coalesce(new.relationship, '')), '');
  new.updated_at := now();

  if new.whatsapp_opt_in then
    if tg_op = 'INSERT' or old.whatsapp_opt_in is distinct from true then
      new.whatsapp_opt_in_at := coalesce(new.whatsapp_opt_in_at, now());
    end if;
  else
    new.whatsapp_opt_in_at := null;
  end if;

  return new;
end;
$$;

revoke all on function public.sync_trusted_contact_fields() from anon;

drop trigger if exists trg_sync_trusted_contact_fields on public.trusted_contacts;
create trigger trg_sync_trusted_contact_fields
before insert or update on public.trusted_contacts
for each row execute procedure public.sync_trusted_contact_fields();

-- =============================================================================
-- 3. Emergency sessions & status transition hardening (Phase 3)
-- =============================================================================
alter table public.emergency_sessions
  add column if not exists is_test_mode boolean not null default false,
  add column if not exists location_status text not null default 'pending',
  add column if not exists last_location_at timestamptz,
  add column if not exists resolution_note text,
  add column if not exists updated_at timestamptz not null default now();

alter table public.emergency_sessions
  drop constraint if exists emergency_sessions_location_status_check;

alter table public.emergency_sessions
  add constraint emergency_sessions_location_status_check
  check (location_status in ('pending', 'tracking', 'permission_denied', 'unavailable', 'error', 'stopped'));

alter table public.emergency_sessions
  drop constraint if exists emergency_sessions_resolution_note_check;

alter table public.emergency_sessions
  add constraint emergency_sessions_resolution_note_check
  check (resolution_note is null or char_length(btrim(resolution_note)) <= 500);

update public.emergency_sessions
set last_location_at = started_at
where last_latitude is not null
  and last_location_at is null;

create table if not exists public.emergency_session_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.emergency_sessions(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  event_type text not null check (
    event_type in (
      'created',
      'location_acquired',
      'location_denied',
      'location_unavailable',
      'location_error',
      'resolved',
      'cancelled',
      'test_dispatch',
      'live_dispatch'
    )
  ),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists emergency_session_events_session_idx
on public.emergency_session_events(session_id, created_at desc);

alter table public.emergency_session_events enable row level security;

drop policy if exists "owner reads own session events" on public.emergency_session_events;
create policy "owner reads own session events"
on public.emergency_session_events for select to authenticated
using (owner_id = (select auth.uid()));

drop policy if exists "owner inserts own session events" on public.emergency_session_events;
create policy "owner inserts own session events"
on public.emergency_session_events for insert to authenticated
with check (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.emergency_sessions s
    where s.id = session_id and s.owner_id = (select auth.uid())
  )
);

-- =============================================================================
-- 4. Notification logs hardening (Phase 5)
-- =============================================================================
alter table public.notification_logs
  drop constraint if exists notification_logs_status_check;

alter table public.notification_logs
  add column if not exists idempotency_key text,
  add column if not exists is_test_mode boolean not null default false,
  add column if not exists attempt_count integer not null default 1,
  add column if not exists provider_status text,
  add column if not exists provider_error_code text,
  add column if not exists delivered_at timestamptz,
  add column if not exists read_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

alter table public.notification_logs
  add constraint notification_logs_status_check
  check (status in ('queued', 'sent', 'delivered', 'read', 'failed', 'simulated', 'skipped'));

alter table public.notification_logs
  drop constraint if exists notification_logs_attempt_count_check;

alter table public.notification_logs
  add constraint notification_logs_attempt_count_check
  check (attempt_count >= 1);

create index if not exists notification_logs_session_created_idx
on public.notification_logs(session_id, created_at desc);

create index if not exists notification_logs_provider_msg_idx
on public.notification_logs(provider_message_id)
where provider_message_id is not null;

create unique index if not exists notification_logs_idempotency_unique
on public.notification_logs(session_id, contact_id, idempotency_key)
where idempotency_key is not null and contact_id is not null;

-- =============================================================================
-- 5. Evidence files hardening and retention (Phase 6)
-- =============================================================================
alter table public.evidence_files
  add column if not exists owner_id uuid references public.profiles(id) on delete cascade,
  add column if not exists mime_type text,
  add column if not exists file_size_bytes bigint,
  add column if not exists consent_confirmed_at timestamptz not null default now(),
  add column if not exists retention_days integer not null default 30,
  add column if not exists retention_until timestamptz not null default (now() + interval '30 days'),
  add column if not exists deleted_at timestamptz;

update public.evidence_files ef
set owner_id = s.owner_id
from public.emergency_sessions s
where ef.session_id = s.id
  and ef.owner_id is null;

alter table public.evidence_files
  alter column owner_id set not null;

alter table public.evidence_files
  drop constraint if exists evidence_files_file_size_check;

alter table public.evidence_files
  add constraint evidence_files_file_size_check
  check (file_size_bytes is null or file_size_bytes >= 0);

alter table public.evidence_files
  drop constraint if exists evidence_files_retention_days_check;

alter table public.evidence_files
  add constraint evidence_files_retention_days_check
  check (retention_days in (7, 30, 90));

create index if not exists evidence_files_session_created_idx
on public.evidence_files(session_id, created_at desc);

create or replace function public.sync_evidence_file_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.owner_id := coalesce(new.owner_id, (select auth.uid()));
    new.retention_days := coalesce(new.retention_days, 30);
    new.retention_until := now() + make_interval(days => new.retention_days);
    new.uploaded_at := coalesce(new.uploaded_at, now());
  else
    if new.owner_id <> old.owner_id
       or new.session_id <> old.session_id
       or new.storage_path <> old.storage_path
       or new.sha256 is distinct from old.sha256 then
      raise exception 'Immutable evidence metadata fields cannot be changed';
    end if;
    if new.retention_days is distinct from old.retention_days then
      new.retention_until := old.created_at + make_interval(days => new.retention_days);
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.sync_evidence_file_fields() from anon;

drop trigger if exists trg_sync_evidence_file_fields on public.evidence_files;
create trigger trg_sync_evidence_file_fields
before insert or update on public.evidence_files
for each row execute procedure public.sync_evidence_file_fields();

drop policy if exists "owner inserts own evidence metadata" on public.evidence_files;
create policy "owner inserts own evidence metadata"
on public.evidence_files for insert to authenticated
with check (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.emergency_sessions s
    where s.id = session_id and s.owner_id = (select auth.uid())
  )
  and starts_with(storage_path, (select auth.uid())::text || '/' || session_id::text || '/')
);

drop policy if exists "owner updates own evidence metadata" on public.evidence_files;
create policy "owner updates own evidence metadata"
on public.evidence_files for update to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));

drop policy if exists "owner deletes own evidence metadata" on public.evidence_files;
create policy "owner deletes own evidence metadata"
on public.evidence_files for delete to authenticated
using (owner_id = (select auth.uid()));

-- =============================================================================
-- 6. Guardian access system (Phase 4)
-- =============================================================================
create table if not exists public.guardian_invitations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  invited_email text not null check (invited_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  guardian_label text not null check (char_length(btrim(guardian_label)) between 1 and 100),
  token_hash text not null unique,
  scope_view_sessions boolean not null default true,
  scope_view_live_location boolean not null default true,
  scope_view_location_history boolean not null default false,
  scope_view_evidence boolean not null default false,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'revoked', 'expired')),
  expires_at timestamptz not null,
  accepted_by uuid references public.profiles(id) on delete set null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);

create unique index if not exists guardian_invitations_pending_unique
on public.guardian_invitations(owner_id, lower(invited_email))
where status = 'pending';

create index if not exists guardian_invitations_email_pending_idx
on public.guardian_invitations(lower(invited_email), status, expires_at)
where status = 'pending';

create table if not exists public.guardian_grants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  guardian_user_id uuid not null references public.profiles(id) on delete cascade,
  invitation_id uuid references public.guardian_invitations(id) on delete set null,
  guardian_label text not null check (char_length(btrim(guardian_label)) between 1 and 100),
  guardian_email text not null,
  can_view_sessions boolean not null default true,
  can_view_live_location boolean not null default true,
  can_view_location_history boolean not null default false,
  can_view_evidence boolean not null default false,
  status text not null default 'active' check (status in ('active', 'revoked')),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id) on delete set null,
  check (owner_id <> guardian_user_id)
);

create unique index if not exists guardian_grants_active_unique
on public.guardian_grants(owner_id, guardian_user_id)
where status = 'active';

create index if not exists guardian_grants_guardian_active_idx
on public.guardian_grants(guardian_user_id, status)
where status = 'active';

create table if not exists public.guardian_audit_logs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  actor_user_id uuid references public.profiles(id) on delete set null,
  grant_id uuid references public.guardian_grants(id) on delete set null,
  invitation_id uuid references public.guardian_invitations(id) on delete set null,
  session_id uuid references public.emergency_sessions(id) on delete set null,
  event_type text not null check (
    event_type in (
      'invitation_created',
      'invitation_accepted',
      'invitation_declined',
      'invitation_revoked',
      'invitation_expired',
      'grant_updated',
      'grant_revoked',
      'guardian_viewed_sessions',
      'guardian_viewed_location',
      'guardian_viewed_evidence',
      'sos_started',
      'sos_resolved',
      'sos_cancelled',
      'evidence_uploaded',
      'evidence_deleted'
    )
  ),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists guardian_audit_logs_owner_created_idx
on public.guardian_audit_logs(owner_id, created_at desc);

alter table public.guardian_invitations enable row level security;
alter table public.guardian_grants enable row level security;
alter table public.guardian_audit_logs enable row level security;

-- Lock down direct table privileges
revoke all on public.trusted_contacts from anon;
revoke all on public.emergency_sessions from anon;
revoke all on public.location_points from anon;
revoke all on public.evidence_files from anon;
revoke all on public.notification_logs from anon;
revoke all on public.emergency_session_events from anon;
revoke all on public.guardian_invitations from anon;
revoke all on public.guardian_grants from anon;
revoke all on public.guardian_audit_logs from anon;

revoke insert, update, delete on public.notification_logs from authenticated;
revoke insert, update, delete on public.guardian_invitations from authenticated;
revoke select on public.guardian_invitations from authenticated;
grant select (
  id,
  owner_id,
  invited_email,
  guardian_label,
  scope_view_sessions,
  scope_view_live_location,
  scope_view_location_history,
  scope_view_evidence,
  status,
  expires_at,
  accepted_by,
  accepted_at,
  revoked_at,
  created_at
) on public.guardian_invitations to authenticated;

revoke insert, update, delete on public.guardian_grants from authenticated;
revoke insert, update, delete on public.guardian_audit_logs from authenticated;

-- Guardian invitation policies
drop policy if exists "owner reads own guardian invitations" on public.guardian_invitations;
create policy "owner reads own guardian invitations"
on public.guardian_invitations for select to authenticated
using (owner_id = (select auth.uid()));

drop policy if exists "invited user reads own pending non-expired invitations" on public.guardian_invitations;
create policy "invited user reads own pending non-expired invitations"
on public.guardian_invitations for select to authenticated
using (
  status = 'pending'
  and expires_at > now()
  and lower(invited_email) = lower(coalesce((select auth.jwt() ->> 'email'), ''))
);

-- Guardian grant policies
drop policy if exists "owner reads own guardian grants" on public.guardian_grants;
create policy "owner reads own guardian grants"
on public.guardian_grants for select to authenticated
using (owner_id = (select auth.uid()));

drop policy if exists "guardian reads own active grants" on public.guardian_grants;
create policy "guardian reads own active grants"
on public.guardian_grants for select to authenticated
using (guardian_user_id = (select auth.uid()) and status = 'active');

-- Audit log policies
drop policy if exists "owner reads own guardian audit logs" on public.guardian_audit_logs;
create policy "owner reads own guardian audit logs"
on public.guardian_audit_logs for select to authenticated
using (owner_id = (select auth.uid()));

-- Scoped guardian read policies on emergency data
-- Note: direct SELECT on emergency_sessions requires can_view_live_location = true
-- because last_latitude/last_longitude live on the row; session-without-location
-- is exposed safely through get_guardian_shared_data().
drop policy if exists "authorized guardian reads shared emergency sessions" on public.emergency_sessions;
create policy "authorized guardian reads shared emergency sessions"
on public.emergency_sessions for select to authenticated
using (
  exists (
    select 1 from public.guardian_grants g
    where g.owner_id = emergency_sessions.owner_id
      and g.guardian_user_id = (select auth.uid())
      and g.status = 'active'
      and g.can_view_sessions = true
      and g.can_view_live_location = true
  )
);

drop policy if exists "authorized guardian reads location history when permitted" on public.location_points;
create policy "authorized guardian reads location history when permitted"
on public.location_points for select to authenticated
using (
  exists (
    select 1
    from public.emergency_sessions s
    join public.guardian_grants g on g.owner_id = s.owner_id
    where s.id = location_points.session_id
      and g.guardian_user_id = (select auth.uid())
      and g.status = 'active'
      and g.can_view_sessions = true
      and g.can_view_location_history = true
  )
);

drop policy if exists "authorized guardian reads evidence metadata when permitted" on public.evidence_files;
create policy "authorized guardian reads evidence metadata when permitted"
on public.evidence_files for select to authenticated
using (
  deleted_at is null
  and exists (
    select 1
    from public.emergency_sessions s
    join public.guardian_grants g on g.owner_id = s.owner_id
    where s.id = evidence_files.session_id
      and g.guardian_user_id = (select auth.uid())
      and g.status = 'active'
      and g.can_view_sessions = true
      and g.can_view_evidence = true
  )
);

drop policy if exists "authorized guardian reads session events when permitted" on public.emergency_session_events;
create policy "authorized guardian reads session events when permitted"
on public.emergency_session_events for select to authenticated
using (
  exists (
    select 1
    from public.guardian_grants g
    where g.owner_id = emergency_session_events.owner_id
      and g.guardian_user_id = (select auth.uid())
      and g.status = 'active'
      and g.can_view_sessions = true
  )
);

drop policy if exists "authorized guardian reads evidence from permitted folder" on storage.objects;
create policy "authorized guardian reads evidence from permitted folder"
on storage.objects for select to authenticated
using (
  bucket_id = 'emergency-evidence'
  and exists (
    select 1
    from public.evidence_files ef
    join public.guardian_grants g on g.owner_id = ef.owner_id
    where ef.storage_path = storage.objects.name
      and ef.deleted_at is null
      and g.guardian_user_id = (select auth.uid())
      and g.status = 'active'
      and g.can_view_sessions = true
      and g.can_view_evidence = true
  )
);

-- =============================================================================
-- 7. Session lifecycle & evidence audit triggers
-- =============================================================================
create or replace function public.guard_emergency_session_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.owner_id <> old.owner_id then
    raise exception 'Emergency session owner cannot be changed';
  end if;

  if new.is_test_mode <> old.is_test_mode then
    raise exception 'Emergency session mode cannot be changed after creation';
  end if;

  if old.status <> 'active' and new.status = 'active' then
    raise exception 'Closed emergency sessions cannot be reopened';
  end if;

  new.updated_at := now();
  new.resolution_note := nullif(btrim(coalesce(new.resolution_note, '')), '');

  if new.last_latitude is distinct from old.last_latitude
     or new.last_longitude is distinct from old.last_longitude then
    if new.last_latitude is not null and new.last_longitude is not null then
      new.last_location_at := now();
    end if;
  end if;

  if old.status = 'active' and new.status in ('resolved', 'cancelled') then
    new.ended_at := coalesce(new.ended_at, now());
    if new.location_status = 'tracking' then
      new.location_status := 'stopped';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_emergency_session_update() from anon;

drop trigger if exists trg_guard_emergency_session_update on public.emergency_sessions;
create trigger trg_guard_emergency_session_update
before update on public.emergency_sessions
for each row execute procedure public.guard_emergency_session_update();

create or replace function public.audit_emergency_session_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.emergency_session_events (session_id, owner_id, event_type, details)
    values (
      new.id,
      new.owner_id,
      'created',
      jsonb_build_object('is_test_mode', new.is_test_mode, 'location_status', new.location_status)
    );

    insert into public.guardian_audit_logs (owner_id, actor_user_id, session_id, event_type, metadata)
    values (
      new.owner_id,
      new.owner_id,
      new.id,
      'sos_started',
      jsonb_build_object('is_test_mode', new.is_test_mode)
    );
  elsif tg_op = 'UPDATE' and old.status = 'active' and new.status in ('resolved', 'cancelled') then
    insert into public.emergency_session_events (session_id, owner_id, event_type, details)
    values (
      new.id,
      new.owner_id,
      new.status,
      jsonb_build_object('is_test_mode', new.is_test_mode, 'resolution_note', new.resolution_note)
    );

    insert into public.guardian_audit_logs (owner_id, actor_user_id, session_id, event_type, metadata)
    values (
      new.owner_id,
      new.owner_id,
      new.id,
      case when new.status = 'resolved' then 'sos_resolved' else 'sos_cancelled' end,
      jsonb_build_object('is_test_mode', new.is_test_mode)
    );
  end if;

  return new;
end;
$$;

revoke all on function public.audit_emergency_session_lifecycle() from public, anon, authenticated;

drop trigger if exists trg_audit_emergency_session_lifecycle on public.emergency_sessions;
create trigger trg_audit_emergency_session_lifecycle
after insert or update on public.emergency_sessions
for each row execute procedure public.audit_emergency_session_lifecycle();

create or replace function public.audit_evidence_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.guardian_audit_logs (owner_id, actor_user_id, session_id, event_type, metadata)
    values (
      new.owner_id,
      new.owner_id,
      new.session_id,
      'evidence_uploaded',
      jsonb_build_object(
        'evidence_id', new.id,
        'media_type', new.media_type,
        'retention_days', new.retention_days
      )
    );
    return new;
  elsif tg_op = 'DELETE' then
    insert into public.guardian_audit_logs (owner_id, actor_user_id, session_id, event_type, metadata)
    values (
      old.owner_id,
      old.owner_id,
      old.session_id,
      'evidence_deleted',
      jsonb_build_object('evidence_id', old.id, 'media_type', old.media_type)
    );
    return old;
  end if;
  return null;
end;
$$;

revoke all on function public.audit_evidence_lifecycle() from public, anon, authenticated;

drop trigger if exists trg_audit_evidence_lifecycle on public.evidence_files;
create trigger trg_audit_evidence_lifecycle
after insert or delete on public.evidence_files
for each row execute procedure public.audit_evidence_lifecycle();

-- =============================================================================
-- 8. Guardian invitation & grant management RPCs
-- =============================================================================
create or replace function public.create_guardian_invitation(
  p_invited_email text,
  p_guardian_label text,
  p_scope_view_sessions boolean default true,
  p_scope_view_live_location boolean default true,
  p_scope_view_location_history boolean default false,
  p_scope_view_evidence boolean default false,
  p_expires_hours integer default 168
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := (select auth.uid());
  v_owner_email text;
  v_email text := lower(btrim(coalesce(p_invited_email, '')));
  v_label text := btrim(coalesce(p_guardian_label, ''));
  v_hours integer := greatest(1, least(coalesce(p_expires_hours, 168), 720));
  v_view_sessions boolean := coalesce(p_scope_view_sessions, true)
    or coalesce(p_scope_view_live_location, false)
    or coalesce(p_scope_view_location_history, false)
    or coalesce(p_scope_view_evidence, false);
  v_token text;
  v_token_hash text;
  v_expires_at timestamptz;
  v_invitation_id uuid;
begin
  if v_owner_id is null then
    raise exception 'Authentication required';
  end if;

  if v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid guardian email address';
  end if;

  if char_length(v_label) < 1 or char_length(v_label) > 100 then
    raise exception 'Guardian label must be between 1 and 100 characters';
  end if;

  select email into v_owner_email
  from auth.users
  where id = v_owner_id;

  if v_owner_email is not null and lower(v_owner_email) = v_email then
    raise exception 'You cannot invite your own email address as a guardian';
  end if;

  -- Expire overdue pending invitations for this owner first
  update public.guardian_invitations
  set status = 'expired'
  where owner_id = v_owner_id
    and status = 'pending'
    and expires_at <= now();

  if exists (
    select 1 from public.guardian_grants
    where owner_id = v_owner_id
      and status = 'active'
      and lower(guardian_email) = v_email
  ) then
    raise exception 'This email already has an active guardian access grant';
  end if;

  if exists (
    select 1 from public.guardian_invitations
    where owner_id = v_owner_id
      and status = 'pending'
      and lower(invited_email) = v_email
  ) then
    raise exception 'A pending invitation already exists for this email. Revoke it before sending a new one.';
  end if;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  v_token_hash := encode(extensions.digest(v_token, 'sha256'), 'hex');
  v_expires_at := now() + make_interval(hours => v_hours);

  insert into public.guardian_invitations (
    owner_id,
    invited_email,
    guardian_label,
    token_hash,
    scope_view_sessions,
    scope_view_live_location,
    scope_view_location_history,
    scope_view_evidence,
    expires_at
  )
  values (
    v_owner_id,
    v_email,
    v_label,
    v_token_hash,
    v_view_sessions,
    coalesce(p_scope_view_live_location, true),
    coalesce(p_scope_view_location_history, false),
    coalesce(p_scope_view_evidence, false),
    v_expires_at
  )
  returning id into v_invitation_id;

  insert into public.guardian_audit_logs (
    owner_id,
    actor_user_id,
    invitation_id,
    event_type,
    metadata
  )
  values (
    v_owner_id,
    v_owner_id,
    v_invitation_id,
    'invitation_created',
    jsonb_build_object(
      'invited_email', v_email,
      'guardian_label', v_label,
      'expires_at', v_expires_at,
      'scopes', jsonb_build_object(
        'sessions', v_view_sessions,
        'live_location', coalesce(p_scope_view_live_location, true),
        'location_history', coalesce(p_scope_view_location_history, false),
        'evidence', coalesce(p_scope_view_evidence, false)
      )
    )
  );

  return jsonb_build_object(
    'invitation_id', v_invitation_id,
    'invite_token', v_token,
    'invited_email', v_email,
    'expires_at', v_expires_at
  );
end;
$$;

revoke all on function public.create_guardian_invitation(text, text, boolean, boolean, boolean, boolean, integer) from public, anon;
grant execute on function public.create_guardian_invitation(text, text, boolean, boolean, boolean, boolean, integer) to authenticated;

create or replace function public.get_pending_guardian_invitations()
returns table (
  id uuid,
  owner_id uuid,
  owner_name text,
  invited_email text,
  guardian_label text,
  scope_view_sessions boolean,
  scope_view_live_location boolean,
  scope_view_location_history boolean,
  scope_view_evidence boolean,
  expires_at timestamptz,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_user_email text;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select email into v_user_email
  from auth.users
  where id = v_user_id and email_confirmed_at is not null;

  if v_user_email is null then
    return;
  end if;

  update public.guardian_invitations
  set status = 'expired'
  where status = 'pending'
    and expires_at <= now()
    and lower(invited_email) = lower(v_user_email);

  return query
  select
    gi.id,
    gi.owner_id,
    coalesce(p.full_name, 'SAFEGUARD user') as owner_name,
    gi.invited_email,
    gi.guardian_label,
    gi.scope_view_sessions,
    gi.scope_view_live_location,
    gi.scope_view_location_history,
    gi.scope_view_evidence,
    gi.expires_at,
    gi.created_at
  from public.guardian_invitations gi
  join public.profiles p on p.id = gi.owner_id
  where gi.status = 'pending'
    and gi.expires_at > now()
    and lower(gi.invited_email) = lower(v_user_email)
    and gi.owner_id <> v_user_id
  order by gi.created_at desc;
end;
$$;

revoke all on function public.get_pending_guardian_invitations() from public, anon;
grant execute on function public.get_pending_guardian_invitations() to authenticated;

create or replace function public.accept_guardian_invitation(
  p_invitation_id uuid default null,
  p_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_user_email text;
  v_confirmed_at timestamptz;
  v_token text := nullif(btrim(coalesce(p_token, '')), '');
  v_token_hash text;
  v_inv public.guardian_invitations%rowtype;
  v_grant_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select email, email_confirmed_at
  into v_user_email, v_confirmed_at
  from auth.users
  where id = v_user_id;

  if v_user_email is null or v_confirmed_at is null then
    raise exception 'A verified email account is required to accept a guardian invitation';
  end if;

  -- Ensure guardian has a profile row
  insert into public.profiles (id, full_name)
  values (v_user_id, coalesce(nullif(split_part(v_user_email, '@', 1), ''), 'SAFEGUARD user'))
  on conflict (id) do nothing;

  if v_token is not null then
    v_token_hash := encode(extensions.digest(v_token, 'sha256'), 'hex');
  end if;

  if p_invitation_id is not null then
    select * into v_inv
    from public.guardian_invitations
    where id = p_invitation_id
    for update;
  elsif v_token_hash is not null then
    select * into v_inv
    from public.guardian_invitations
    where token_hash = v_token_hash
    for update;
  else
    raise exception 'Provide an invitation ID or invite token';
  end if;

  if not found then
    raise exception 'Guardian invitation not found';
  end if;

  if v_inv.owner_id = v_user_id then
    raise exception 'You cannot accept your own guardian invitation';
  end if;

  if lower(v_inv.invited_email) <> lower(v_user_email) then
    raise exception 'Sign in with the invited email address (%) to accept this invitation', v_inv.invited_email;
  end if;

  if v_token_hash is not null and v_inv.token_hash <> v_token_hash then
    raise exception 'Invalid guardian invitation token';
  end if;

  if v_inv.status = 'pending' and v_inv.expires_at <= now() then
    update public.guardian_invitations
    set status = 'expired'
    where id = v_inv.id;

    insert into public.guardian_audit_logs (owner_id, actor_user_id, invitation_id, event_type)
    values (v_inv.owner_id, v_user_id, v_inv.id, 'invitation_expired');

    raise exception 'This guardian invitation has expired';
  end if;

  if v_inv.status <> 'pending' then
    raise exception 'This guardian invitation is no longer pending (status: %)', v_inv.status;
  end if;

  if exists (
    select 1 from public.guardian_grants
    where owner_id = v_inv.owner_id
      and guardian_user_id = v_user_id
      and status = 'active'
  ) then
    raise exception 'You already have active guardian access for this account';
  end if;

  insert into public.guardian_grants (
    owner_id,
    guardian_user_id,
    invitation_id,
    guardian_label,
    guardian_email,
    can_view_sessions,
    can_view_live_location,
    can_view_location_history,
    can_view_evidence
  )
  values (
    v_inv.owner_id,
    v_user_id,
    v_inv.id,
    v_inv.guardian_label,
    lower(v_user_email),
    v_inv.scope_view_sessions,
    v_inv.scope_view_live_location,
    v_inv.scope_view_location_history,
    v_inv.scope_view_evidence
  )
  returning id into v_grant_id;

  update public.guardian_invitations
  set status = 'accepted',
      accepted_by = v_user_id,
      accepted_at = now()
  where id = v_inv.id;

  insert into public.guardian_audit_logs (
    owner_id,
    actor_user_id,
    grant_id,
    invitation_id,
    event_type,
    metadata
  )
  values (
    v_inv.owner_id,
    v_user_id,
    v_grant_id,
    v_inv.id,
    'invitation_accepted',
    jsonb_build_object(
      'guardian_email', lower(v_user_email),
      'guardian_label', v_inv.guardian_label
    )
  );

  return jsonb_build_object(
    'grant_id', v_grant_id,
    'invitation_id', v_inv.id,
    'status', 'active'
  );
end;
$$;

revoke all on function public.accept_guardian_invitation(uuid, text) from public, anon;
grant execute on function public.accept_guardian_invitation(uuid, text) to authenticated;

create or replace function public.decline_guardian_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_user_email text;
  v_inv public.guardian_invitations%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select email into v_user_email
  from auth.users
  where id = v_user_id and email_confirmed_at is not null;

  select * into v_inv
  from public.guardian_invitations
  where id = p_invitation_id
  for update;

  if not found or v_user_email is null or lower(v_inv.invited_email) <> lower(v_user_email) then
    raise exception 'Guardian invitation not found';
  end if;

  if v_inv.status <> 'pending' then
    raise exception 'Invitation is already %', v_inv.status;
  end if;

  update public.guardian_invitations
  set status = case when v_inv.expires_at <= now() then 'expired' else 'declined' end
  where id = v_inv.id;

  insert into public.guardian_audit_logs (owner_id, actor_user_id, invitation_id, event_type)
  values (
    v_inv.owner_id,
    v_user_id,
    v_inv.id,
    case when v_inv.expires_at <= now() then 'invitation_expired' else 'invitation_declined' end
  );
end;
$$;

revoke all on function public.decline_guardian_invitation(uuid) from public, anon;
grant execute on function public.decline_guardian_invitation(uuid) to authenticated;

create or replace function public.revoke_guardian_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_inv public.guardian_invitations%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select * into v_inv
  from public.guardian_invitations
  where id = p_invitation_id and owner_id = v_user_id
  for update;

  if not found then
    raise exception 'Guardian invitation not found';
  end if;

  if v_inv.status <> 'pending' then
    raise exception 'Only pending invitations can be revoked';
  end if;

  update public.guardian_invitations
  set status = 'revoked',
      revoked_at = now()
  where id = v_inv.id;

  insert into public.guardian_audit_logs (owner_id, actor_user_id, invitation_id, event_type)
  values (v_user_id, v_user_id, v_inv.id, 'invitation_revoked');
end;
$$;

revoke all on function public.revoke_guardian_invitation(uuid) from public, anon;
grant execute on function public.revoke_guardian_invitation(uuid) to authenticated;

create or replace function public.update_guardian_grant_scopes(
  p_grant_id uuid,
  p_can_view_sessions boolean,
  p_can_view_live_location boolean,
  p_can_view_location_history boolean,
  p_can_view_evidence boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_grant public.guardian_grants%rowtype;
  v_view_sessions boolean := coalesce(p_can_view_sessions, true)
    or coalesce(p_can_view_live_location, false)
    or coalesce(p_can_view_location_history, false)
    or coalesce(p_can_view_evidence, false);
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select * into v_grant
  from public.guardian_grants
  where id = p_grant_id and owner_id = v_user_id and status = 'active'
  for update;

  if not found then
    raise exception 'Active guardian grant not found';
  end if;

  update public.guardian_grants
  set can_view_sessions = v_view_sessions,
      can_view_live_location = coalesce(p_can_view_live_location, false),
      can_view_location_history = coalesce(p_can_view_location_history, false),
      can_view_evidence = coalesce(p_can_view_evidence, false)
  where id = v_grant.id;

  insert into public.guardian_audit_logs (owner_id, actor_user_id, grant_id, event_type, metadata)
  values (
    v_user_id,
    v_user_id,
    v_grant.id,
    'grant_updated',
    jsonb_build_object(
      'can_view_sessions', v_view_sessions,
      'can_view_live_location', coalesce(p_can_view_live_location, false),
      'can_view_location_history', coalesce(p_can_view_location_history, false),
      'can_view_evidence', coalesce(p_can_view_evidence, false)
    )
  );
end;
$$;

revoke all on function public.update_guardian_grant_scopes(uuid, boolean, boolean, boolean, boolean) from public, anon;
grant execute on function public.update_guardian_grant_scopes(uuid, boolean, boolean, boolean, boolean) to authenticated;

create or replace function public.revoke_guardian_grant(p_grant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_grant public.guardian_grants%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select * into v_grant
  from public.guardian_grants
  where id = p_grant_id
    and status = 'active'
    and (owner_id = v_user_id or guardian_user_id = v_user_id)
  for update;

  if not found then
    raise exception 'Active guardian grant not found';
  end if;

  update public.guardian_grants
  set status = 'revoked',
      revoked_at = now(),
      revoked_by = v_user_id
  where id = v_grant.id;

  insert into public.guardian_audit_logs (owner_id, actor_user_id, grant_id, event_type, metadata)
  values (
    v_grant.owner_id,
    v_user_id,
    v_grant.id,
    'grant_revoked',
    jsonb_build_object('revoked_by_owner', v_user_id = v_grant.owner_id)
  );
end;
$$;

revoke all on function public.revoke_guardian_grant(uuid) from public, anon;
grant execute on function public.revoke_guardian_grant(uuid) to authenticated;

create or replace function public.get_guardian_shared_data()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_grants jsonb := '[]'::jsonb;
  v_grant record;
  v_sessions jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  for v_grant in
    select
      g.id,
      g.owner_id,
      coalesce(p.full_name, 'SAFEGUARD user') as owner_name,
      g.guardian_label,
      g.can_view_sessions,
      g.can_view_live_location,
      g.can_view_location_history,
      g.can_view_evidence,
      g.granted_at
    from public.guardian_grants g
    join public.profiles p on p.id = g.owner_id
    where g.guardian_user_id = v_user_id
      and g.status = 'active'
    order by g.granted_at desc
  loop
    if v_grant.can_view_sessions then
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'status', s.status,
          'is_test_mode', s.is_test_mode,
          'started_at', s.started_at,
          'ended_at', s.ended_at,
          'location_status', s.location_status,
          'recording_status', s.recording_status,
          'last_location_at', case when v_grant.can_view_live_location then s.last_location_at else null end,
          'last_latitude', case when v_grant.can_view_live_location then s.last_latitude else null end,
          'last_longitude', case when v_grant.can_view_live_location then s.last_longitude else null end,
          'last_accuracy_m', case when v_grant.can_view_live_location then s.last_accuracy_m else null end,
          'location_points', case
            when v_grant.can_view_location_history then coalesce((
              select jsonb_agg(
                jsonb_build_object(
                  'id', lp.id,
                  'latitude', lp.latitude,
                  'longitude', lp.longitude,
                  'accuracy_m', lp.accuracy_m,
                  'captured_at', lp.captured_at
                )
                order by lp.captured_at desc
              )
              from (
                select id, latitude, longitude, accuracy_m, captured_at
                from public.location_points
                where session_id = s.id
                order by captured_at desc
                limit 25
              ) lp
            ), '[]'::jsonb)
            else '[]'::jsonb
          end,
          'evidence_files', case
            when v_grant.can_view_evidence then coalesce((
              select jsonb_agg(
                jsonb_build_object(
                  'id', ef.id,
                  'media_type', ef.media_type,
                  'storage_path', ef.storage_path,
                  'duration_seconds', ef.duration_seconds,
                  'sha256', ef.sha256,
                  'mime_type', ef.mime_type,
                  'file_size_bytes', ef.file_size_bytes,
                  'retention_until', ef.retention_until,
                  'created_at', ef.created_at
                )
                order by ef.created_at desc
              )
              from public.evidence_files ef
              where ef.session_id = s.id
                and ef.deleted_at is null
            ), '[]'::jsonb)
            else '[]'::jsonb
          end
        )
        order by s.started_at desc
      ), '[]'::jsonb)
      into v_sessions
      from (
        select
          id, status, is_test_mode, started_at, ended_at,
          location_status, recording_status, last_location_at,
          last_latitude, last_longitude, last_accuracy_m
        from public.emergency_sessions
        where owner_id = v_grant.owner_id
        order by started_at desc
        limit 8
      ) s;

      -- Throttled audit trail entry (max once per 5 minutes per grant)
      if not exists (
        select 1 from public.guardian_audit_logs al
        where al.grant_id = v_grant.id
          and al.actor_user_id = v_user_id
          and al.event_type = 'guardian_viewed_sessions'
          and al.created_at > now() - interval '5 minutes'
      ) then
        insert into public.guardian_audit_logs (owner_id, actor_user_id, grant_id, event_type, metadata)
        values (
          v_grant.owner_id,
          v_user_id,
          v_grant.id,
          'guardian_viewed_sessions',
          jsonb_build_object(
            'viewed_live_location', v_grant.can_view_live_location,
            'viewed_location_history', v_grant.can_view_location_history,
            'viewed_evidence', v_grant.can_view_evidence
          )
        );
      end if;
    else
      v_sessions := '[]'::jsonb;
    end if;

    v_grants := v_grants || jsonb_build_array(
      jsonb_build_object(
        'grant_id', v_grant.id,
        'owner_id', v_grant.owner_id,
        'owner_name', v_grant.owner_name,
        'guardian_label', v_grant.guardian_label,
        'can_view_sessions', v_grant.can_view_sessions,
        'can_view_live_location', v_grant.can_view_live_location,
        'can_view_location_history', v_grant.can_view_location_history,
        'can_view_evidence', v_grant.can_view_evidence,
        'granted_at', v_grant.granted_at,
        'sessions', v_sessions
      )
    );
  end loop;

  return jsonb_build_object('grants', v_grants);
end;
$$;

revoke all on function public.get_guardian_shared_data() from public, anon;
grant execute on function public.get_guardian_shared_data() to authenticated;

create or replace function public.record_guardian_evidence_view(p_evidence_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_row record;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select ef.id, ef.owner_id, ef.session_id, g.id as grant_id
  into v_row
  from public.evidence_files ef
  join public.guardian_grants g on g.owner_id = ef.owner_id
  where ef.id = p_evidence_id
    and ef.deleted_at is null
    and g.guardian_user_id = v_user_id
    and g.status = 'active'
    and g.can_view_sessions = true
    and g.can_view_evidence = true;

  if not found then
    raise exception 'Evidence access denied';
  end if;

  insert into public.guardian_audit_logs (owner_id, actor_user_id, grant_id, session_id, event_type, metadata)
  values (
    v_row.owner_id,
    v_user_id,
    v_row.grant_id,
    v_row.session_id,
    'guardian_viewed_evidence',
    jsonb_build_object('evidence_id', v_row.id)
  );
end;
$$;

revoke all on function public.record_guardian_evidence_view(uuid) from public, anon;
grant execute on function public.record_guardian_evidence_view(uuid) to authenticated;

-- Also allow owner to revoke/expire stale pending invitations in UI sweep
create or replace function public.expire_overdue_guardian_invitations()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_count integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  with updated as (
    update public.guardian_invitations
    set status = 'expired'
    where owner_id = v_user_id
      and status = 'pending'
      and expires_at <= now()
    returning id
  )
  insert into public.guardian_audit_logs (owner_id, actor_user_id, invitation_id, event_type)
  select v_user_id, v_user_id, id, 'invitation_expired'
  from updated;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_overdue_guardian_invitations() from public, anon;
grant execute on function public.expire_overdue_guardian_invitations() to authenticated;
