-- Consolidate owner/guardian SELECT policies per table to eliminate multiple_permissive_policies
-- warnings and fix auth_rls_initplan on guardian_invitations.

-- 1. emergency_sessions
drop policy if exists "owner reads own emergency sessions" on public.emergency_sessions;
drop policy if exists "authorized guardian reads shared emergency sessions" on public.emergency_sessions;
create policy "owner or permitted guardian reads emergency sessions"
on public.emergency_sessions for select to authenticated
using (
  owner_id = (select auth.uid())
  or exists (
    select 1 from public.guardian_grants g
    where g.owner_id = emergency_sessions.owner_id
      and g.guardian_user_id = (select auth.uid())
      and g.status = 'active'
      and g.can_view_sessions = true
      and g.can_view_live_location = true
  )
);

-- 2. location_points
drop policy if exists "owner reads own location points" on public.location_points;
drop policy if exists "authorized guardian reads location history when permitted" on public.location_points;
create policy "owner or permitted guardian reads location points"
on public.location_points for select to authenticated
using (
  exists (
    select 1 from public.emergency_sessions s
    where s.id = location_points.session_id
      and (
        s.owner_id = (select auth.uid())
        or exists (
          select 1 from public.guardian_grants g
          where g.owner_id = s.owner_id
            and g.guardian_user_id = (select auth.uid())
            and g.status = 'active'
            and g.can_view_sessions = true
            and g.can_view_location_history = true
        )
      )
  )
);

-- 3. evidence_files
drop policy if exists "owner reads own evidence metadata" on public.evidence_files;
drop policy if exists "authorized guardian reads evidence metadata when permitted" on public.evidence_files;
create policy "owner or permitted guardian reads evidence metadata"
on public.evidence_files for select to authenticated
using (
  owner_id = (select auth.uid())
  or (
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
  )
);

-- 4. emergency_session_events
drop policy if exists "owner reads own session events" on public.emergency_session_events;
drop policy if exists "authorized guardian reads session events when permitted" on public.emergency_session_events;
create policy "owner or permitted guardian reads session events"
on public.emergency_session_events for select to authenticated
using (
  owner_id = (select auth.uid())
  or exists (
    select 1 from public.guardian_grants g
    where g.owner_id = emergency_session_events.owner_id
      and g.guardian_user_id = (select auth.uid())
      and g.status = 'active'
      and g.can_view_sessions = true
  )
);

-- 5. guardian_grants
drop policy if exists "owner reads own guardian grants" on public.guardian_grants;
drop policy if exists "guardian reads own active grants" on public.guardian_grants;
create policy "owner or active guardian reads guardian grants"
on public.guardian_grants for select to authenticated
using (
  owner_id = (select auth.uid())
  or (guardian_user_id = (select auth.uid()) and status = 'active')
);

-- 6. guardian_invitations (also wrap auth.jwt() in (select auth.jwt()) for initplan)
drop policy if exists "owner reads own guardian invitations" on public.guardian_invitations;
drop policy if exists "invited user reads own pending non-expired invitations" on public.guardian_invitations;
create policy "owner or invited user reads guardian invitations"
on public.guardian_invitations for select to authenticated
using (
  owner_id = (select auth.uid())
  or (
    status = 'pending'
    and expires_at > now()
    and lower(invited_email) = lower(coalesce(((select auth.jwt()) ->> 'email'), ''))
  )
);
