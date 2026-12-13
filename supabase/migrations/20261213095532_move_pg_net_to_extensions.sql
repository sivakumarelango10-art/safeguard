-- Move pg_net registration out of public into the extensions schema.
-- pg_net is non-relocatable (extrelocatable = false); Supabase's documented
-- approach is DROP EXTENSION (without CASCADE) followed by CREATE EXTENSION ... WITH SCHEMA extensions.
-- Verified before authoring: 0 pending items in net.http_request_queue and 0 external pg_depend dependents.

do $$
declare
  v_ext_schema text;
  v_job_id bigint;
  v_was_active boolean;
begin
  select n.nspname
  into v_ext_schema
  from pg_extension e
  join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pg_net';

  if v_ext_schema = 'public' then
    select jobid, active
    into v_job_id, v_was_active
    from cron.job
    where jobname = 'safeguard-purge-expired-evidence'
    limit 1;

    if v_job_id is not null and v_was_active then
      perform cron.alter_job(job_id => v_job_id, active => false);
    end if;

    drop extension pg_net;
    create extension pg_net with schema extensions;

    if v_job_id is not null and v_was_active then
      perform cron.alter_job(job_id => v_job_id, active => true);
    end if;
  end if;
end $$;
