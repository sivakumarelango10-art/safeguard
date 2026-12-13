-- SAFEGUARD Production Hardening:
-- 1. Private storage bucket size & MIME validation
-- 2. Automated evidence retention hold, retry tracking, and policy clamping
-- 3. Scheduler audit table & health RPC
-- 4. Guardian invitation rate limiting
-- 5. Self-service account data export RPC
-- 6. pg_cron + pg_net hourly evidence retention purge scheduling

-- =============================================================================
-- 1. Storage bucket limits (50 MiB max, audio/video MIME allowlist)
-- =============================================================================
update storage.buckets
set file_size_limit = 52428800,
    allowed_mime_types = array[
      'audio/webm',
      'video/webm',
      'audio/mp4',
      'video/mp4',
      'audio/ogg',
      'audio/m4a',
      'audio/x-m4a'
    ]
where id = 'emergency-evidence';

-- =============================================================================
-- 2. Evidence retention hold, retry tracking, and strict policy enforcement
-- =============================================================================
alter table public.evidence_files
  add column if not exists retention_hold boolean not null default false,
  add column if not exists retention_hold_reason text,
  add column if not exists deletion_status text not null default 'active',
  add column if not exists deletion_attempts integer not null default 0,
  add column if not exists last_deletion_error text,
  add column if not exists last_deletion_attempt_at timestamptz;

alter table public.evidence_files
  drop constraint if exists evidence_files_retention_hold_reason_check;

alter table public.evidence_files
  add constraint evidence_files_retention_hold_reason_check
  check (retention_hold_reason is null or char_length(btrim(retention_hold_reason)) <= 200);

alter table public.evidence_files
  drop constraint if exists evidence_files_deletion_status_check;

alter table public.evidence_files
  add constraint evidence_files_deletion_status_check
  check (deletion_status in ('active', 'purged', 'failed'));

alter table public.evidence_files
  drop constraint if exists evidence_files_deletion_attempts_check;

alter table public.evidence_files
  add constraint evidence_files_deletion_attempts_check
  check (deletion_attempts between 0 and 10);

update public.evidence_files
set deletion_status = 'purged'
where deleted_at is not null
  and deletion_status = 'active';

create index if not exists evidence_files_retention_due_idx
on public.evidence_files (retention_until asc)
where deleted_at is null
  and retention_hold = false
  and deletion_attempts < 5;

create or replace function public.sync_evidence_file_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_caller text := current_user;
begin
  if tg_op = 'INSERT' then
    new.retention_days := coalesce(new.retention_days, 30);
    new.retention_until := now() + make_interval(days => new.retention_days);
    new.uploaded_at := coalesce(new.uploaded_at, now());
    new.retention_hold := coalesce(new.retention_hold, false);
    new.retention_hold_reason := nullif(btrim(coalesce(new.retention_hold_reason, '')), '');

    if new.retention_hold and new.retention_hold_reason is null then
      raise exception 'Provide a reason when creating evidence with a retention hold';
    end if;

    if v_caller not in ('postgres', 'service_role') then
      new.owner_id := coalesce((select auth.uid()), new.owner_id);
      new.deletion_status := 'active';
      new.deletion_attempts := 0;
      new.last_deletion_error := null;
      new.last_deletion_attempt_at := null;
      new.deleted_at := null;
    end if;
  else
    if new.owner_id <> old.owner_id
       or new.session_id <> old.session_id
       or new.storage_path <> old.storage_path
       or new.sha256 is distinct from old.sha256
       or new.media_type <> old.media_type
       or new.consent_confirmed_at <> old.consent_confirmed_at
       or new.created_at <> old.created_at then
      raise exception 'Immutable evidence metadata fields cannot be changed';
    end if;

    new.retention_hold_reason := nullif(btrim(coalesce(new.retention_hold_reason, '')), '');
    if not coalesce(new.retention_hold, false) then
      new.retention_hold_reason := null;
    elsif new.retention_hold_reason is null then
      raise exception 'Provide a short reason when placing a retention hold';
    end if;

    if v_caller not in ('postgres', 'service_role') then
      if new.deletion_status is distinct from old.deletion_status
         or new.deletion_attempts is distinct from old.deletion_attempts
         or new.last_deletion_error is distinct from old.last_deletion_error
         or new.last_deletion_attempt_at is distinct from old.last_deletion_attempt_at
         or new.deleted_at is distinct from old.deleted_at then
        raise exception 'Retention purge metadata can only be updated by the automated retention worker';
      end if;

      -- Enforce max 90-day policy strictly from original creation timestamp
      new.retention_until := old.created_at + make_interval(days => new.retention_days);
    elsif new.retention_days is distinct from old.retention_days then
      new.retention_until := old.created_at + make_interval(days => new.retention_days);
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.sync_evidence_file_fields() from anon;

-- =============================================================================
-- 3. Expand audit log event types & evidence hold audit trigger
-- =============================================================================
alter table public.guardian_audit_logs
  drop constraint if exists guardian_audit_logs_event_type_check;

alter table public.guardian_audit_logs
  add constraint guardian_audit_logs_event_type_check
  check (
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
      'evidence_deleted',
      'evidence_retention_purged',
      'evidence_retention_failed',
      'retention_hold_updated',
      'account_data_exported',
      'account_deleted'
    )
  );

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
  elsif tg_op = 'UPDATE' then
    if new.retention_hold is distinct from old.retention_hold then
      insert into public.guardian_audit_logs (owner_id, actor_user_id, session_id, event_type, metadata)
      values (
        new.owner_id,
        coalesce((select auth.uid()), new.owner_id),
        new.session_id,
        'retention_hold_updated',
        jsonb_build_object(
          'evidence_id', new.id,
          'retention_hold', new.retention_hold,
          'reason', new.retention_hold_reason
        )
      );
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    insert into public.guardian_audit_logs (owner_id, actor_user_id, session_id, event_type, metadata)
    values (
      old.owner_id,
      coalesce((select auth.uid()), old.owner_id),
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
after insert or update or delete on public.evidence_files
for each row execute procedure public.audit_evidence_lifecycle();

-- =============================================================================
-- 4. Retention scheduler run log table & owner health RPC
-- =============================================================================
create table if not exists public.evidence_retention_runs (
  id uuid primary key default gen_random_uuid(),
  correlation_id text not null,
  trigger_source text not null check (trigger_source in ('pg_cron', 'manual_service', 'test')),
  scanned_count integer not null default 0,
  purged_count integer not null default 0,
  failed_count integer not null default 0,
  skipped_hold_count integer not null default 0,
  status text not null check (status in ('completed', 'completed_with_errors', 'failed')),
  error_message text,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists evidence_retention_runs_started_idx
on public.evidence_retention_runs (started_at desc);

alter table public.evidence_retention_runs enable row level security;
revoke all on public.evidence_retention_runs from anon, authenticated;

create or replace function public.get_retention_health()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_due_count integer := 0;
  v_held_count integer := 0;
  v_failed_count integer := 0;
  v_last_run record;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select
    count(*) filter (where deleted_at is null and retention_hold = false and retention_until <= now()),
    count(*) filter (where deleted_at is null and retention_hold = true),
    count(*) filter (where deleted_at is null and deletion_status = 'failed')
  into v_due_count, v_held_count, v_failed_count
  from public.evidence_files
  where owner_id = v_user_id;

  select status, trigger_source, scanned_count, purged_count, failed_count, skipped_hold_count, started_at, completed_at
  into v_last_run
  from public.evidence_retention_runs
  order by started_at desc
  limit 1;

  return jsonb_build_object(
    'due_count', coalesce(v_due_count, 0),
    'held_count', coalesce(v_held_count, 0),
    'failed_count', coalesce(v_failed_count, 0),
    'last_run', case
      when v_last_run.started_at is null then null
      else jsonb_build_object(
        'status', v_last_run.status,
        'trigger_source', v_last_run.trigger_source,
        'scanned_count', v_last_run.scanned_count,
        'purged_count', v_last_run.purged_count,
        'failed_count', v_last_run.failed_count,
        'skipped_hold_count', v_last_run.skipped_hold_count,
        'started_at', v_last_run.started_at,
        'completed_at', v_last_run.completed_at
      )
    end
  );
end;
$$;

revoke all on function public.get_retention_health() from public, anon;
grant execute on function public.get_retention_health() to authenticated;

-- =============================================================================
-- 5. Rate-limit guardian invitation creation (max 10/hour per owner)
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

  if (
    select count(*)
    from public.guardian_audit_logs
    where owner_id = v_owner_id
      and event_type = 'invitation_created'
      and created_at > now() - interval '1 hour'
  ) >= 10 then
    raise exception 'Rate limit exceeded: wait before creating more guardian invitations';
  end if;

  select email into v_owner_email
  from auth.users
  where id = v_owner_id;

  if v_owner_email is not null and lower(v_owner_email) = v_email then
    raise exception 'You cannot invite your own email address as a guardian';
  end if;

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

-- =============================================================================
-- 6. Self-service data export RPC
-- =============================================================================
create or replace function public.export_my_safeguard_data()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_profile jsonb;
  v_contacts jsonb;
  v_sessions jsonb;
  v_locations jsonb;
  v_events jsonb;
  v_notifications jsonb;
  v_evidence jsonb;
  v_invitations jsonb;
  v_grants jsonb;
  v_audit jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select to_jsonb(p.*) into v_profile
  from public.profiles p
  where p.id = v_user_id;

  select coalesce(jsonb_agg(to_jsonb(c.*) order by c.slot), '[]'::jsonb)
  into v_contacts
  from public.trusted_contacts c
  where c.owner_id = v_user_id;

  select coalesce(jsonb_agg(to_jsonb(s.*) order by s.started_at desc), '[]'::jsonb)
  into v_sessions
  from public.emergency_sessions s
  where s.owner_id = v_user_id;

  select coalesce(jsonb_agg(to_jsonb(lp.*) order by lp.captured_at desc), '[]'::jsonb)
  into v_locations
  from public.location_points lp
  join public.emergency_sessions s on s.id = lp.session_id
  where s.owner_id = v_user_id;

  select coalesce(jsonb_agg(to_jsonb(ev.*) order by ev.created_at desc), '[]'::jsonb)
  into v_events
  from public.emergency_session_events ev
  where ev.owner_id = v_user_id;

  select coalesce(jsonb_agg(to_jsonb(nl.*) order by nl.created_at desc), '[]'::jsonb)
  into v_notifications
  from public.notification_logs nl
  join public.emergency_sessions s on s.id = nl.session_id
  where s.owner_id = v_user_id;

  select coalesce(jsonb_agg(to_jsonb(ef.*) order by ef.created_at desc), '[]'::jsonb)
  into v_evidence
  from public.evidence_files ef
  where ef.owner_id = v_user_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', gi.id,
        'invited_email', gi.invited_email,
        'guardian_label', gi.guardian_label,
        'scope_view_sessions', gi.scope_view_sessions,
        'scope_view_live_location', gi.scope_view_live_location,
        'scope_view_location_history', gi.scope_view_location_history,
        'scope_view_evidence', gi.scope_view_evidence,
        'status', gi.status,
        'expires_at', gi.expires_at,
        'accepted_at', gi.accepted_at,
        'revoked_at', gi.revoked_at,
        'created_at', gi.created_at
      )
      order by gi.created_at desc
    ),
    '[]'::jsonb
  )
  into v_invitations
  from public.guardian_invitations gi
  where gi.owner_id = v_user_id;

  select coalesce(jsonb_agg(to_jsonb(gg.*) order by gg.granted_at desc), '[]'::jsonb)
  into v_grants
  from public.guardian_grants gg
  where gg.owner_id = v_user_id or gg.guardian_user_id = v_user_id;

  insert into public.guardian_audit_logs (owner_id, actor_user_id, event_type, metadata)
  values (v_user_id, v_user_id, 'account_data_exported', jsonb_build_object('exported_at', now()));

  select coalesce(jsonb_agg(to_jsonb(al.*) order by al.created_at desc), '[]'::jsonb)
  into v_audit
  from public.guardian_audit_logs al
  where al.owner_id = v_user_id;

  return jsonb_build_object(
    'exported_at', now(),
    'user_id', v_user_id,
    'profile', v_profile,
    'trusted_contacts', v_contacts,
    'emergency_sessions', v_sessions,
    'location_points', v_locations,
    'emergency_session_events', v_events,
    'notification_logs', v_notifications,
    'evidence_files', v_evidence,
    'guardian_invitations', v_invitations,
    'guardian_grants', v_grants,
    'guardian_audit_logs', v_audit
  );
end;
$$;

revoke all on function public.export_my_safeguard_data() from public, anon;
grant execute on function public.export_my_safeguard_data() to authenticated;

-- =============================================================================
-- 7. Scheduled Evidence Retention Purge (pg_cron + pg_net + Vault)
-- =============================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.invoke_evidence_retention_purge()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_url text;
  v_cron_secret text;
  v_request_id bigint;
begin
  select decrypted_secret into v_project_url
  from vault.decrypted_secrets
  where name = 'safeguard_project_url'
  limit 1;

  select decrypted_secret into v_cron_secret
  from vault.decrypted_secrets
  where name = 'safeguard_cron_purge_secret'
  limit 1;

  if v_project_url is null or v_cron_secret is null then
    return null;
  end if;

  select net.http_post(
    url := rtrim(v_project_url, '/') || '/functions/v1/purge-expired-evidence',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', v_cron_secret
    ),
    body := jsonb_build_object('trigger_source', 'pg_cron', 'scheduled_at', now())
  )
  into v_request_id;

  return v_request_id;
end;
$$;

revoke all on function private.invoke_evidence_retention_purge() from public, anon, authenticated;

select cron.schedule(
  'safeguard-purge-expired-evidence',
  '15 * * * *',
  $$select private.invoke_evidence_retention_purge();$$
);
