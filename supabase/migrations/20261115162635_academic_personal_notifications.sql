-- Explicit owner rules extend the existing academic queue; no second scheduler.
begin;
create table public.academic_notification_rules (
 user_id uuid primary key references auth.users(id) on delete cascade,
 morning_exam_enabled boolean not null default false,
 updated_at timestamptz not null default clock_timestamp()
);
alter table public.academic_notification_rules enable row level security;
alter table public.academic_notification_rules force row level security;
revoke all on public.academic_notification_rules from public,anon,authenticated,service_role;
grant select,insert,update on public.academic_notification_rules to service_role;
alter table public.academic_notification_jobs drop constraint academic_notification_jobs_kind_check;
alter table public.academic_notification_jobs add constraint academic_notification_jobs_kind_check
 check(kind in('class','assignment','university_exam','personal_exam','lms_stale','exam_morning'));

create function public.academic_exam_subject(p_title text) returns text
language sql immutable set search_path='' as $$
 select lower(regexp_replace(trim(regexp_replace(regexp_replace(coalesce(p_title,''),
 '^(Файнал|Final|FX)[[:space:]]*[·:—-]?[[:space:]]*','','i'),
 '[[:space:]]*\(резерв\)[[:space:]]*$','','i')),'[[:space:]]+',' ','g'));
$$;
create function public.academic_exact_room(p_location text) returns text
language sql immutable set search_path='' as $$
 select case when upper(trim(coalesce(p_location,''))) ~ '^(AITU,[[:space:]]*)?C1\.[123]\.[123][0-9]{2}[KLP]?$'
 then regexp_replace(upper(trim(p_location)),'^AITU,[[:space:]]*','') else null end;
$$;
-- Explicit manual academic rows only. Both FX approvals must be JSON booleans.
-- Prefer a manual slot over an equivalent old import, without copying either.
create function public.academic_notification_exams(p_user_id uuid,p_at timestamptz)
returns setof jsonb language sql stable security invoker set search_path='' as $$
 with owner as (
  select p.user_id from public.profiles p where p.user_id=p_user_id
   and p.status='active' and p.telegram_user_id is not null
 ),source_rows as (
  select e.id,'source:'||e.id as key,'source'::text as source_kind,
   'university_exam'::text as kind,e.title,e.description,e.location,e.starts_at,e.ends_at,
   case when e.raw_json->>'category'='examfx' then 'examfx' else 'exam' end as type,
   public.academic_exam_subject(coalesce(e.raw_json->>'courseTitle',e.title)) as subject,
   jsonb_build_object('fx_grade_received',e.raw_json->'fx_grade_received',
    'du_application_confirmed',e.raw_json->'du_application_confirmed') as approvals
  from public.source_events e join owner p on p.user_id=e.user_id
  where e.source_key='manual' and e.event_type='academic_event'
   and e.title is not null and length(trim(e.title))>0 and e.starts_at is not null
   and e.raw_json->>'timezone'='Asia/Almaty'
   and ((e.raw_json->>'category' in('final','exam') and e.status='active')
    or(e.raw_json->>'category'='examfx' and e.status in('active','tentative')
     and e.raw_json->'fx_grade_received'='true'::jsonb
     and e.raw_json->'du_application_confirmed'='true'::jsonb))
 ),academic_rows as (
  select e.id,'academic:'||e.event_key as key,'academic'::text as source_kind,
   e.record->>'kind' as kind,e.record->>'title' as title,null::text as description,
   e.record->>'location' as location,(e.record->>'startsAt')::timestamptz as starts_at,
   (e.record->>'endsAt')::timestamptz as ends_at,e.record->>'sourceTypeCode' as type,
   public.academic_exam_subject(e.record->>'title') as subject,'{}'::jsonb as approvals
  from public.academic_events e join owner p on p.user_id=e.user_id
  where e.record->>'status'='confirmed' and e.record->>'kind' in('university_exam','personal_exam')
   -- Academic JSON has no FX approvals. An approved linked manual slot wins above.
   and e.record->>'sourceTypeCode' is distinct from 'examfx'
   and not exists(select from source_rows s where e.record->>'kind'='university_exam'
    and s.subject=public.academic_exam_subject(e.record->>'title') and s.type=e.record->>'sourceTypeCode'
    and(s.starts_at at time zone 'Asia/Almaty')::date=
     ((e.record->>'startsAt')::timestamptz at time zone 'Asia/Almaty')::date)
 ),rows as(select * from source_rows union all select * from academic_rows),normalized as(
  select jsonb_build_object('id',r.id,'key',r.key,'source_kind',r.source_kind,'kind',r.kind,
   'title',r.title,'description',r.description,'subject',r.subject,
   'room',case when r.kind='university_exam' then public.academic_exact_room(r.location) else null end,
   'location',r.location,'startsAt',to_char(r.starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
   'endsAt',case when r.ends_at is null then null else to_char(r.ends_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
   'sourceTypeCode',r.type,'approvals',r.approvals) as value
  from rows r where r.starts_at>=date_trunc('day',p_at at time zone 'Asia/Almaty') at time zone 'Asia/Almaty'
   and r.starts_at<=p_at+interval '35 days'
 )select value||jsonb_build_object('fingerprint',public.academic_hash(value)) from normalized
 order by(value->>'startsAt')::timestamptz,value->>'key' limit 500;
$$;

-- Presentation metadata is returned by the existing reminders API. Keep all
-- binding IDs, approvals and fingerprints exclusively in service-side helpers/jobs.
create function public.academic_exam_display(p_exam jsonb) returns jsonb
language sql immutable set search_path='' as $$
 select jsonb_build_object('kind',p_exam->'kind','title',p_exam->'title','room',p_exam->'room',
  'location',p_exam->'location','startsAt',p_exam->'startsAt','endsAt',p_exam->'endsAt',
  'sourceTypeCode',p_exam->'sourceTypeCode');
$$;
create function public.academic_exams_display(p_exams jsonb) returns jsonb
language sql immutable set search_path='' as $$
 select case when jsonb_typeof(p_exams)='array' then
  (select jsonb_agg(public.academic_exam_display(x) order by ord) from jsonb_array_elements(p_exams)with ordinality as a(x,ord))
  else null end;
$$;

alter function public.academic_candidate_rows(uuid,timestamptz) rename to academic_candidate_rows_before_exam_rules;
-- Plan future jobs even at night. Current quiet hours only affect final delivery.
create function public.academic_pending_candidates(p_user_id uuid,p_at timestamptz)
returns setof jsonb language plpgsql stable security invoker set search_path='' as $$
declare p public.profiles;pref public.academic_notification_preferences;v jsonb;members jsonb;
 o integer;target timestamptz;due timestamptz;morning_clock time;day date;body text;flag text;
begin
 if not exists(select from public.academic_notification_rules where user_id=p_user_id and morning_exam_enabled) then
  return query select * from public.academic_candidate_rows_before_exam_rules(p_user_id,p_at);return;
 end if;
 select *into p from public.profiles where user_id=p_user_id and status='active' and telegram_user_id is not null;
 select *into pref from public.academic_notification_preferences where user_id=p_user_id;
 if p.user_id is null or pref.user_id is null or not exists(select from pg_catalog.pg_timezone_names where name=p.timezone) then return;end if;
 select case when preferences->>'morningTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  then(preferences->>'morningTime')::time else time '07:00' end into morning_clock
  from public.daily_life_preferences where user_id=p_user_id;
 morning_clock:=coalesce(morning_clock,time '07:00');
 -- Preserve assignment freshness/submission and stale-LMS semantics.
 return query select x from public.academic_candidate_rows_before_exam_rules(p_user_id,p_at)x
  where x->>'kind' in('assignment','lms_stale');
 if pref.preferences->'classAlertsEnabled'='true'::jsonb then
  for v in select distinct on(x->>'key') x from generate_series(0,28,14)days
   cross join lateral public.academic_class_occurrences(p_user_id,p_at+make_interval(days=>days))x
   where(x->>'startsAt')::timestamptz<=p_at+interval '35 days' order by x->>'key' loop
   if v->'online'='true'::jsonb and pref.preferences->'includeOnlineClasses'<>'true'::jsonb then continue;end if;
   target:=(v->>'startsAt')::timestamptz;o:=(pref.preferences->>'classOffsetMinutes')::integer;due:=target-make_interval(mins=>o);
   if due<p_at-interval '5 minutes' or due>p_at+interval '35 days' then continue;end if;
   return next jsonb_build_object('kind','class','timezone','Asia/Almaty','mode','hour',
    'title',v->>'title','room',public.academic_exact_room(v->>'location'),'location',v->>'location',
    'referenceId',v->>'id','referenceKey',v->>'key','offset',o,'targetAt',target,'dueAt',due,
    'fingerprint',public.academic_hash(v||jsonb_build_object('verification',public.academic_schedule_verification(p_user_id,p_at))),
    'message','Через '||case when o=60 then 'час' else o||' мин.' end||', в '||to_char(target at time zone 'Asia/Almaty','HH24:MI')||', '||(v->>'title')||
     E'\nМесто: '||coalesce(v->>'location','не подтверждено')||
     case when v->'online'='true'::jsonb then E'\nФормат: онлайн' else E'\nКарта AITU: https://yuujiso.github.io/aitumap/' end||E'\nУдачи!');
  end loop;
 end if;
 for v in select *from public.academic_notification_exams(p_user_id,p_at) loop
  flag:=case v->>'kind' when 'university_exam' then 'examAlertsEnabled' else 'personalAlertsEnabled' end;
  if pref.preferences->flag<>'true'::jsonb then continue;end if;
  target:=(v->>'startsAt')::timestamptz;day:=(target at time zone 'Asia/Almaty')::date;
  for o in select x::text::integer from jsonb_array_elements(pref.preferences->case v->>'kind' when 'university_exam' then 'examOffsetsMinutes' else 'personalOffsetsMinutes' end)x loop
   due:=target-make_interval(mins=>o);
   if due<p_at-interval '5 minutes' or due>p_at+interval '35 days' then continue;end if;
   if due=(day+morning_clock) at time zone 'Asia/Almaty' then continue;end if;
   body:='Через '||case when o=60 then 'час' else o||' мин.' end||', в '||to_char(target at time zone 'Asia/Almaty','HH24:MI')||', '||(v->>'title')||E'\nМесто: '||coalesce(v->>'location','не подтверждено');
   if v->>'kind'='university_exam' then body:=body||E'\nКарта AITU: https://yuujiso.github.io/aitumap/';end if;
   body:=body||E'\nУдачи!';
   return next jsonb_build_object('kind',v->>'kind','timezone','Asia/Almaty','mode','hour',
    'title',v->>'title','room',v->'room','location',v->'location','exams',jsonb_build_array(v),
    'sourceTypeCode',v->'sourceTypeCode','referenceId',v->'id','referenceKey',v->>'key','offset',o,
    'targetAt',target,'dueAt',due,'fingerprint',v->>'fingerprint','message',body);
  end loop;
 end loop;
 for day in select distinct((x->>'startsAt')::timestamptz at time zone 'Asia/Almaty')::date
  from public.academic_notification_exams(p_user_id,p_at)x
  where pref.preferences->case x->>'kind' when 'university_exam' then 'examAlertsEnabled' else 'personalAlertsEnabled' end='true'::jsonb order by 1 loop
  due:=(day+morning_clock) at time zone 'Asia/Almaty';
  if due<p_at-interval '5 minutes' or due>p_at+interval '35 days' then continue;end if;
  select jsonb_agg(x order by(x->>'startsAt')::timestamptz,x->>'key'),min((x->>'startsAt')::timestamptz)
   into members,target from public.academic_notification_exams(p_user_id,p_at)x
   where((x->>'startsAt')::timestamptz at time zone 'Asia/Almaty')::date=day
    and pref.preferences->case x->>'kind' when 'university_exam' then 'examAlertsEnabled' else 'personalAlertsEnabled' end='true'::jsonb;
  body:='Доброе утро! Экзамены на '||to_char(day,'DD.MM.YYYY')||E' (Астана):\n';
  for v in select x from jsonb_array_elements(members)x loop
   body:=body||E'\n• '||to_char((v->>'startsAt')::timestamptz at time zone 'Asia/Almaty','HH24:MI')||
    case when v->'endsAt'<>'null'::jsonb then '–'||to_char((v->>'endsAt')::timestamptz at time zone 'Asia/Almaty','HH24:MI') else '' end||
    ' · '||(v->>'title')||E'\n  Место: '||coalesce(v->>'location','не подтверждено')||E'\n';
  end loop;
  if exists(select from jsonb_array_elements(members)x where x->>'kind'='university_exam') then body:=body||E'\nКарта AITU: https://yuujiso.github.io/aitumap/\n';end if;
  body:=body||E'\nУдачи на экзаменах!';
  return next jsonb_build_object('kind','exam_morning','timezone','Asia/Almaty','mode','morning',
   'title','Экзамены на '||to_char(day,'DD.MM.YYYY'),'room',null,'location',null,'exams',members,
   'referenceId',null,'referenceKey','exams:'||day::text,'offset',0,'targetAt',target,'dueAt',due,
   'fingerprint',public.academic_hash(jsonb_build_object('exams',members,'dueAt',due)),'message',body);
 end loop;
end;
$$;
create function public.academic_candidate_rows(p_user_id uuid,p_at timestamptz)
returns setof jsonb language sql stable security invoker set search_path='' as $$
 select c from public.academic_pending_candidates(p_user_id,p_at)c
 join public.profiles p on p.user_id=p_user_id
 join public.academic_notification_preferences pref on pref.user_id=p.user_id
 where not exists(select from public.academic_notification_rules where user_id=p_user_id and morning_exam_enabled)
 or ((c->>'kind'='lms_stale' or ((c->>'dueAt')::timestamptz<=p_at and p_at<(c->>'dueAt')::timestamptz+interval '5 minutes'
  and(c->>'kind'='exam_morning' or p_at<(c->>'targetAt')::timestamptz)))
  and not((pref.preferences->>'quietStart')::time<>(pref.preferences->>'quietEnd')::time and
   case when(pref.preferences->>'quietStart')::time<(pref.preferences->>'quietEnd')::time then
    (p_at at time zone p.timezone)::time>=(pref.preferences->>'quietStart')::time and(p_at at time zone p.timezone)::time<(pref.preferences->>'quietEnd')::time
   else(p_at at time zone p.timezone)::time>=(pref.preferences->>'quietStart')::time or(p_at at time zone p.timezone)::time<(pref.preferences->>'quietEnd')::time end));
$$;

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
     and not(candidate->>'mode' is not null and v_reminder.last_error_code='academic_source_or_consent_changed')) then continue;end if;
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

create or replace function public.begin_notification_delivery(p_kind text,p_user_id uuid,p_id uuid,p_claim_token uuid)
returns bigint language plpgsql security invoker set search_path='' as $$
declare j public.academic_notification_jobs;pref public.academic_notification_preferences;tz text;valid boolean:=false;
begin
 select timezone into tz from public.profiles where user_id=p_user_id and status='active' for update;
 if not found then return null;end if;
 if p_kind='reminder' then
  select *into j from public.academic_notification_jobs where user_id=p_user_id and reminder_id=p_id for share;
  if found then
   select *into pref from public.academic_notification_preferences where user_id=p_user_id for share;
   perform 1 from public.academic_notification_rules where user_id=p_user_id for share;
   perform 1 from public.daily_life_preferences where user_id=p_user_id for share;
   if j.kind in('university_exam','personal_exam','exam_morning') then
    -- Group members are locked from owned source tables, never from display metadata.
    perform 1 from public.academic_events e where e.user_id=p_user_id and
     (e.id=j.reference_id or(j.kind='exam_morning' and e.record->>'kind' in('university_exam','personal_exam'))) for share;
    perform 1 from public.source_events e where e.user_id=p_user_id and
     (e.id=j.reference_id or(j.kind='exam_morning' and e.source_key='manual' and e.event_type='academic_event')) for share;
   elsif j.kind='assignment' then
    perform 1 from public.source_events where user_id=p_user_id and id=j.reference_id for share;
    perform 1 from public.user_lms_settings where user_id=p_user_id and platform_type='aitu_moodle' for share;
   elsif j.kind='class' then
    perform 1 from public.academic_sources where user_id=p_user_id and source_key='__weekly_schedule' for share;
    perform 1 from public.course_schedules s join public.study_courses c on c.id=s.study_course_id
     where s.id=j.reference_id and c.user_id=p_user_id for share of s,c;
   end if;
   valid:=pref.revision=j.preferences_revision and tz=j.timezone and exists(
    select from public.academic_candidate_rows(p_user_id,clock_timestamp())v
    join public.reminders r on r.id=p_id and r.user_id=p_user_id
    where r.message=v->>'message' and r.metadata_json->'academic_room' is not distinct from coalesce(v->'room','null'::jsonb)
     and r.metadata_json->'academic_title' is not distinct from coalesce(v->'title','null'::jsonb)
     and coalesce(r.metadata_json->'academic_exams','null'::jsonb) is not distinct from coalesce(public.academic_exams_display(v->'exams'),'null'::jsonb)
     and coalesce(r.metadata_json->'academic_location','null'::jsonb) is not distinct from coalesce(v->'location','null'::jsonb)
     and coalesce(r.metadata_json->'academic_mode','null'::jsonb) is not distinct from coalesce(v->'mode','null'::jsonb)
     and(j.kind='lms_stale' or(r.metadata_json->>'academic_start')::timestamptz=(v->>'targetAt')::timestamptz)
     and v->>'kind'=j.kind and v->>'referenceKey'=j.reference_key and(v->>'offset')::integer=j.offset_minutes
     and v->>'fingerprint'=j.source_fingerprint and(j.kind='lms_stale' or
      ((v->>'dueAt')::timestamptz=j.due_at and(v->>'targetAt')::timestamptz=j.target_at)));
   if not coalesce(valid,false) then
    update public.reminders set status='cancelled',claim_token=null,lease_expires_at=null,claimed_at=null,last_error_code='academic_source_or_consent_changed'
     where id=p_id and user_id=p_user_id and claim_token=p_claim_token and status='processing';return null;
   end if;
  elsif exists(select from public.reminders r left join public.source_events e on e.id=r.source_event_id and e.user_id=r.user_id
   where r.id=p_id and r.user_id=p_user_id and(r.metadata_json?'academic_concierge_kind' or
    (e.source_key='university_platform' and e.event_type='task' and r.metadata_json->>'provider'='university_platform'))) then
   update public.reminders set status='cancelled',claim_token=null,lease_expires_at=null,claimed_at=null,last_error_code='academic_binding_required'
    where id=p_id and user_id=p_user_id and claim_token=p_claim_token and status='processing';return null;
  end if;
 end if;
 return public.begin_notification_delivery_before_academic(p_kind,p_user_id,p_id,p_claim_token);
end;
$$;

-- Rebuild only affected prepared work on the next ordinary worker poll.
-- Acknowledged, in-flight and ambiguous sends are never reopened.
create function public.cancel_changed_exam_notifications()returns trigger
language plpgsql security definer set search_path='' as $$
declare u uuid;
begin
 if TG_TABLE_SCHEMA<>'public' or TG_TABLE_NAME not in('source_events','academic_events','academic_notification_rules','daily_life_preferences') then
  raise exception using errcode='42501',message='invalid_notification_trigger';end if;
 u:=new.user_id;
 if TG_TABLE_NAME in('source_events','academic_events') then
  if TG_TABLE_NAME='source_events' then
   if not((new.source_key='manual' and new.event_type='academic_event') or(old.source_key='manual' and old.event_type='academic_event')) then return new;end if;
   if(new.source_key,new.event_type,new.title,new.description,new.location,new.starts_at,new.ends_at,new.status,
    new.raw_json->'category',new.raw_json->'timezone',new.raw_json->'courseTitle',
    new.raw_json->'fx_grade_received',new.raw_json->'du_application_confirmed') is not distinct from
    (old.source_key,old.event_type,old.title,old.description,old.location,old.starts_at,old.ends_at,old.status,
    old.raw_json->'category',old.raw_json->'timezone',old.raw_json->'courseTitle',
    old.raw_json->'fx_grade_received',old.raw_json->'du_application_confirmed') then return new;end if;
  elsif new.record is not distinct from old.record then return new;end if;
  update public.reminders r set status='cancelled',claim_token=null,lease_expires_at=null,claimed_at=null,last_error_code='academic_source_or_consent_changed'
   from public.academic_notification_jobs j where j.user_id=u and r.user_id=u and r.id=j.reminder_id
    and r.status in('pending','processing') and(j.reference_id=new.id or j.kind='exam_morning');
 else
  if TG_TABLE_NAME='daily_life_preferences' then
   if new.preferences->'morningTime' is not distinct from old.preferences->'morningTime' then return new;end if;
  elsif TG_TABLE_NAME='academic_notification_rules' then
   if new.morning_exam_enabled is not distinct from old.morning_exam_enabled then return new;end if;
  end if;
  update public.reminders r set status='cancelled',claim_token=null,lease_expires_at=null,claimed_at=null,last_error_code='academic_source_or_consent_changed'
   from public.academic_notification_jobs j where j.user_id=u and r.user_id=u and r.id=j.reminder_id
    and r.status in('pending','processing') and(TG_TABLE_NAME='academic_notification_rules' or j.kind='exam_morning');
 end if;
 return new;
end;
$$;
create trigger source_exam_cancel_jobs after update on public.source_events
 for each row execute function public.cancel_changed_exam_notifications();
create trigger academic_exam_morning_cancel_jobs after update on public.academic_events
 for each row execute function public.cancel_changed_exam_notifications();
create trigger exam_rules_cancel_jobs after update on public.academic_notification_rules
 for each row execute function public.cancel_changed_exam_notifications();
create trigger exam_morning_clock_cancel_jobs after update on public.daily_life_preferences
 for each row execute function public.cancel_changed_exam_notifications();

do $$declare f record;begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in('academic_exam_subject','academic_exact_room','academic_notification_exams',
   'academic_exam_display','academic_exams_display','academic_pending_candidates','academic_candidate_rows','academic_candidate_rows_before_exam_rules',
   'plan_academic_notifications','begin_notification_delivery','cancel_changed_exam_notifications') loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);
  execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end;$$;
commit;
