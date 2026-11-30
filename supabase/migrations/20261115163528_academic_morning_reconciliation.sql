-- Recover only never-attempted automatic invalidations. SQL NULL must not let a
-- manually cancelled unchanged job reopen. Existing terminal receipts stay intact.
begin;
create or replace function public.plan_academic_notifications(p_user_id uuid)returns jsonb
language plpgsql security invoker set search_path='' as $$
declare p public.profiles;pref public.academic_notification_preferences;candidate jsonb;v_job public.academic_notification_jobs;
 v_reminder public.reminders;key text;rid uuid;queued integer:=0;cancelled integer:=0;metadata jsonb;
begin
 select *into p from public.profiles where user_id=p_user_id and status='active' for update;
 if not found then return jsonb_build_object('queued',0,'cancelled',0);end if;
 select *into pref from public.academic_notification_preferences where user_id=p_user_id for share;
 if not found then return jsonb_build_object('queued',0,'cancelled',0);end if;
 update public.reminders r set status='cancelled',claim_token=null,lease_expires_at=null,claimed_at=null,last_error_code='academic_source_or_consent_changed'
  from public.academic_notification_jobs j where j.user_id=p_user_id and r.user_id=p_user_id and r.id=j.reminder_id
   and r.status in('pending','processing') and not exists(
    select from public.academic_pending_candidates(p_user_id,clock_timestamp())c
    where c->>'kind'=j.kind and c->>'referenceKey'=j.reference_key and(c->>'offset')::integer=j.offset_minutes
     and c->>'fingerprint'=j.source_fingerprint and j.preferences_revision=pref.revision and j.timezone=p.timezone
     and(j.kind='lms_stale' or(c->>'dueAt')::timestamptz=j.due_at));
 get diagnostics cancelled=row_count;
 for candidate in select *from public.academic_pending_candidates(p_user_id,clock_timestamp()) limit 500 loop
  key:=(candidate->>'kind')||':'||(candidate->>'referenceKey')||':'||(candidate->>'offset')||
   case when candidate->>'mode'='hour' then ':'||extract(epoch from(candidate->>'dueAt')::timestamptz)::text else '' end;
  metadata:=jsonb_build_object('academic_concierge_kind',candidate->>'kind','event_at',candidate->>'targetAt',
   'title',candidate->>'message','academic_room',candidate->'room','academic_title',candidate->>'title',
   'academic_start',candidate->>'targetAt','academic_source_type',candidate->'sourceTypeCode',
   'academic_timezone',candidate->>'timezone','academic_mode',candidate->'mode',
   'academic_location',candidate->'location','academic_exams',public.academic_exams_display(candidate->'exams'));
  select *into v_job from public.academic_notification_jobs where user_id=p_user_id and job_key=key for update;
  if found then
   select *into v_reminder from public.reminders where user_id=p_user_id and id=v_job.reminder_id for update;
   if v_reminder.status<>'cancelled' or v_reminder.delivery_attempts<>0 or v_reminder.failure_count<>0 or
    (v_job.source_fingerprint=candidate->>'fingerprint' and v_job.preferences_revision=pref.revision and v_job.timezone=p.timezone
     and coalesce(v_reminder.last_error_code,'')<>'academic_source_or_consent_changed') then continue;end if;
   update public.reminders set status='pending',message=candidate->>'message',remind_at=(candidate->>'dueAt')::timestamptz,
    next_attempt_at=null,claim_token=null,lease_expires_at=null,claimed_at=null,last_error_code=null,metadata_json=metadata
    where id=v_reminder.id and user_id=p_user_id;
   update public.academic_notification_jobs set preferences_revision=pref.revision,source_fingerprint=candidate->>'fingerprint',
    timezone=p.timezone,due_at=(candidate->>'dueAt')::timestamptz,target_at=(candidate->>'targetAt')::timestamptz
    where user_id=p_user_id and job_key=key;
  else
   if candidate->>'kind'='assignment' and exists(select from public.reminders old where old.user_id=p_user_id
    and old.source_event_id=(candidate->>'referenceId')::uuid and old.remind_at=(candidate->>'dueAt')::timestamptz
    and old.status in('sending','sent','unknown')) then continue;end if;
   if candidate->>'kind'='assignment' then
    update public.reminders old set status='cancelled',claim_token=null,lease_expires_at=null,claimed_at=null,last_error_code='academic_reconciled'
     where old.user_id=p_user_id and old.source_event_id=(candidate->>'referenceId')::uuid
      and old.remind_at=(candidate->>'dueAt')::timestamptz and old.status in('pending','processing') and old.delivery_attempts=0;
   end if;
   insert into public.reminders(user_id,channel,remind_at,message,metadata_json)
    values(p_user_id,'telegram',(candidate->>'dueAt')::timestamptz,candidate->>'message',metadata) returning id into rid;
   insert into public.academic_notification_jobs(user_id,job_key,reminder_id,kind,reference_id,reference_key,
    offset_minutes,preferences_revision,source_fingerprint,timezone,due_at,target_at)
    values(p_user_id,key,rid,candidate->>'kind',(candidate->>'referenceId')::uuid,candidate->>'referenceKey',
     (candidate->>'offset')::integer,pref.revision,candidate->>'fingerprint',p.timezone,
     (candidate->>'dueAt')::timestamptz,(candidate->>'targetAt')::timestamptz);
  end if;
  queued:=queued+1;
 end loop;
 return jsonb_build_object('queued',queued,'cancelled',cancelled);
end;
$$;

revoke all on function public.plan_academic_notifications(uuid) from public,anon,authenticated;
grant execute on function public.plan_academic_notifications(uuid) to service_role;
commit;
