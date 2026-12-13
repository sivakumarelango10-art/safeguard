-- Repeatable, atomically rolled-back adversarial multi-account RLS and authorization test suite.
-- Executes against 3 temporary test accounts inside a single DO block and always rolls back at the end
-- via RAISE EXCEPTION 'ADVERSARIAL_RLS_SUITE_PASSED_ROLLBACK', leaving zero persisted rows.

DO $$
DECLARE
  v_owner_id uuid := gen_random_uuid();
  v_guardian_id uuid := gen_random_uuid();
  v_stranger_id uuid := gen_random_uuid();
  v_owner_email text := 'owner_' || replace(v_owner_id::text, '-', '') || '@example.test';
  v_guardian_email text := 'guardian_' || replace(v_guardian_id::text, '-', '') || '@example.test';
  v_stranger_email text := 'stranger_' || replace(v_stranger_id::text, '-', '') || '@example.test';

  v_contact_id uuid;
  v_session_id uuid;
  v_evidence_id uuid;
  v_invite_res jsonb;
  v_grant_id uuid;
  v_shared jsonb;
  v_cnt integer;
  v_lat double precision;
  v_exp_invite_id uuid;
  v_updated_retention timestamptz;
BEGIN
  -- Setup 3 verified test users (triggers handle_new_user -> public.profiles)
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  VALUES
    (v_owner_id, v_owner_email, now(), jsonb_build_object('full_name', 'Owner Test')),
    (v_guardian_id, v_guardian_email, now(), jsonb_build_object('full_name', 'Guardian Test')),
    (v_stranger_id, v_stranger_email, now(), jsonb_build_object('full_name', 'Stranger Test'));

  -- Verify trigger created all 3 profiles
  SELECT COUNT(*) INTO v_cnt FROM public.profiles WHERE id IN (v_owner_id, v_guardian_id, v_stranger_id);
  IF v_cnt <> 3 THEN
    RAISE EXCEPTION 'Expected 3 profiles from trigger, got %', v_cnt;
  END IF;

  -- Act as Owner
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_id::text, 'role', 'authenticated', 'email', v_owner_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  IF (SELECT auth.uid()) <> v_owner_id THEN
    RAISE EXCEPTION 'auth.uid() mismatch for Owner';
  END IF;

  -- 1. Owner creates contact, SOS test session, location point, and evidence
  INSERT INTO public.trusted_contacts (owner_id, slot, contact_name, phone_number, whatsapp_opt_in)
  VALUES (v_owner_id, 1, 'Stranger Phone Only', '+919876543210', false)
  RETURNING id INTO v_contact_id;

  INSERT INTO public.emergency_sessions (owner_id, status, is_test_mode, location_status, last_latitude, last_longitude, last_accuracy_m)
  VALUES (v_owner_id, 'active', true, 'tracking', 12.9716, 77.5946, 15)
  RETURNING id INTO v_session_id;

  INSERT INTO public.location_points (session_id, latitude, longitude, accuracy_m)
  VALUES (v_session_id, 12.9716, 77.5946, 15);

  INSERT INTO public.evidence_files (session_id, owner_id, media_type, storage_path, duration_seconds, sha256, retention_days)
  VALUES (v_session_id, v_owner_id, 'audio', v_owner_id::text || '/' || v_session_id::text || '/clip.webm', 12, repeat('a', 64), 30)
  RETURNING id INTO v_evidence_id;

  -- Verify Owner reads own rows
  SELECT COUNT(*) INTO v_cnt FROM public.emergency_sessions WHERE id = v_session_id;
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'Test 1 failed: Owner cannot read own session'; END IF;

  -- 2 & 3. Act as Stranger (even though phone exists in trusted_contacts, must see zero rows)
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stranger_id::text, 'role', 'authenticated', 'email', v_stranger_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  SELECT COUNT(*) INTO v_cnt FROM public.trusted_contacts WHERE owner_id = v_owner_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 2 failed: Stranger read Owner contacts'; END IF;

  SELECT COUNT(*) INTO v_cnt FROM public.emergency_sessions WHERE id = v_session_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 2 failed: Stranger read Owner session'; END IF;

  SELECT COUNT(*) INTO v_cnt FROM public.location_points WHERE session_id = v_session_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 2 failed: Stranger read Owner location_points'; END IF;

  SELECT COUNT(*) INTO v_cnt FROM public.evidence_files WHERE id = v_evidence_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 2 failed: Stranger read Owner evidence_files'; END IF;

  v_shared := public.get_guardian_shared_data();
  IF jsonb_array_length(v_shared -> 'grants') <> 0 THEN
    RAISE EXCEPTION 'Test 3 failed: Stranger received shared grants';
  END IF;

  -- 4. Owner invites Guardian with session-only scope (NO live location, NO history, NO evidence)
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_id::text, 'role', 'authenticated', 'email', v_owner_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  v_invite_res := public.create_guardian_invitation(v_guardian_email, 'Sister', true, false, false, false, 24);

  -- Wrong user (Stranger) tries accepting with the leaked invite token -> MUST fail
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stranger_id::text, 'role', 'authenticated', 'email', v_stranger_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.accept_guardian_invitation(null, v_invite_res ->> 'invite_token');
    RAISE EXCEPTION 'Test 4a failed: Stranger accepted Guardian invite with leaked token';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Sign in with the invited email%' THEN
      RAISE EXCEPTION 'Unexpected error on wrong-email invite acceptance: %', SQLERRM;
    END IF;
  END;

  -- Guardian accepts invitation
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_guardian_id::text, 'role', 'authenticated', 'email', v_guardian_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  v_grant_id := (public.accept_guardian_invitation(null, v_invite_res ->> 'invite_token') ->> 'grant_id')::uuid;

  -- Session-only grant: direct SELECT on emergency_sessions must return 0 (coordinates masked!)
  SELECT COUNT(*) INTO v_cnt FROM public.emergency_sessions WHERE id = v_session_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 4b failed: Session-only guardian queried emergency_sessions row directly'; END IF;

  -- Scoped RPC returns session metadata WITHOUT coordinates
  v_shared := public.get_guardian_shared_data();
  v_lat := ((v_shared -> 'grants' -> 0 -> 'sessions' -> 0) ->> 'last_latitude')::double precision;
  IF v_lat IS NOT NULL THEN
    RAISE EXCEPTION 'Test 4c failed: Session-only guardian saw latitude %', v_lat;
  END IF;

  -- Location points & evidence must remain hidden
  SELECT COUNT(*) INTO v_cnt FROM public.location_points WHERE session_id = v_session_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 4d failed: Session-only guardian saw location_points'; END IF;
  SELECT COUNT(*) INTO v_cnt FROM public.evidence_files WHERE id = v_evidence_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 4e failed: Session-only guardian saw evidence_files'; END IF;

  -- 5. Owner upgrades scope to live_location = true (still NO history, NO evidence)
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_id::text, 'role', 'authenticated', 'email', v_owner_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.update_guardian_grant_scopes(v_grant_id, true, true, false, false);

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_guardian_id::text, 'role', 'authenticated', 'email', v_guardian_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT COUNT(*) INTO v_cnt FROM public.emergency_sessions WHERE id = v_session_id;
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'Test 5a failed: Live-location guardian could not read session'; END IF;
  SELECT COUNT(*) INTO v_cnt FROM public.location_points WHERE session_id = v_session_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 5b failed: Live-location guardian read location_points without history scope'; END IF;

  -- 6. Owner enables evidence scope -> Guardian sees permitted evidence only
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_id::text, 'role', 'authenticated', 'email', v_owner_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.update_guardian_grant_scopes(v_grant_id, true, true, false, true);

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_guardian_id::text, 'role', 'authenticated', 'email', v_guardian_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT COUNT(*) INTO v_cnt FROM public.evidence_files WHERE id = v_evidence_id;
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'Test 6 failed: Evidence-scoped guardian could not read evidence'; END IF;

  -- 7. Guardian cannot read or modify Owner trusted_contacts
  UPDATE public.trusted_contacts SET contact_name = 'Hijacked' WHERE id = v_contact_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 7 failed: Guardian modified Owner contact'; END IF;

  -- 8. Revoking guardian immediately blocks all future access
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_id::text, 'role', 'authenticated', 'email', v_owner_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.revoke_guardian_grant(v_grant_id);

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_guardian_id::text, 'role', 'authenticated', 'email', v_guardian_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT COUNT(*) INTO v_cnt FROM public.emergency_sessions WHERE id = v_session_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 8a failed: Revoked guardian still read emergency_sessions'; END IF;
  SELECT COUNT(*) INTO v_cnt FROM public.evidence_files WHERE id = v_evidence_id;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'Test 8b failed: Revoked guardian still read evidence_files'; END IF;
  v_shared := public.get_guardian_shared_data();
  IF jsonb_array_length(v_shared -> 'grants') <> 0 THEN
    RAISE EXCEPTION 'Test 8c failed: Revoked guardian still received shared data';
  END IF;

  -- 9. Anonymous (anon) user cannot read protected tables
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  BEGIN
    PERFORM 1 FROM public.emergency_sessions LIMIT 1;
    RAISE EXCEPTION 'Test 9 failed: anon read emergency_sessions';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 10a. Privilege escalation check: ordinary authenticated user cannot insert into guardian_grants or forge deletion_status
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stranger_id::text, 'role', 'authenticated', 'email', v_stranger_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    INSERT INTO public.guardian_grants (owner_id, guardian_user_id, guardian_label, guardian_email)
    VALUES (v_owner_id, v_stranger_id, 'Escalated', v_stranger_email);
    RAISE EXCEPTION 'Test 10a failed: Direct insert into guardian_grants succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 10b. Owner cannot spoof deletion_status or extend retention beyond 90d
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_id::text, 'role', 'authenticated', 'email', v_owner_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    UPDATE public.evidence_files SET deletion_status = 'purged' WHERE id = v_evidence_id;
    RAISE EXCEPTION 'Test 10b failed: Owner updated protected deletion_status';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%Retention purge metadata%' THEN
      RAISE EXCEPTION 'Unexpected error on deletion_status update: %', SQLERRM;
    END IF;
  END;

  UPDATE public.evidence_files
  SET retention_days = 90, retention_until = now() + interval '3650 days'
  WHERE id = v_evidence_id
  RETURNING retention_until INTO v_updated_retention;

  IF v_updated_retention > now() + interval '91 days' THEN
    RAISE EXCEPTION 'Test 10c failed: Owner extended retention_until beyond 90 days (%)', v_updated_retention;
  END IF;

  -- 10d. Expired invitation cannot be accepted
  EXECUTE 'RESET ROLE';
  INSERT INTO public.guardian_invitations (
    owner_id, invited_email, guardian_label, token_hash, status, expires_at, created_at
  )
  VALUES (
    v_owner_id, v_guardian_email, 'Expired Test', encode(extensions.digest('expired_tok', 'sha256'), 'hex'),
    'pending', now() - interval '1 hour', now() - interval '2 hours'
  )
  RETURNING id INTO v_exp_invite_id;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_guardian_id::text, 'role', 'authenticated', 'email', v_guardian_email)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.accept_guardian_invitation(v_exp_invite_id, null);
    RAISE EXCEPTION 'Test 10d failed: Expired invitation was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%expired%' THEN
      RAISE EXCEPTION 'Unexpected error on expired invite: %', SQLERRM;
    END IF;
  END;

  EXECUTE 'RESET ROLE';
  RAISE EXCEPTION 'ADVERSARIAL_RLS_SUITE_PASSED_ROLLBACK';
END $$;
