set role service_role;
select academic_test.assert((select count(*)=8 from academic_test.parallel_imports),'eight import transactions completed');
select academic_test.assert((select sum((result->>'created')::int)=1 and sum((result->>'unchanged')::int)=7 from academic_test.parallel_imports),'concurrent different format keys create one natural event');
select academic_test.assert((select count(*)=1 from public.academic_events where user_id='f0000000-0000-4000-8000-000000000001'and original_record->>'title'='Synthetic concurrent exam'),'natural identity unique under concurrent imports');
select academic_test.assert((select count(*)=8 from academic_test.parallel_plans),'eight planner transactions completed');
select academic_test.assert((select sum((result->>'queued')::int)=1 from academic_test.parallel_plans),'concurrent planners enqueue one job');
select academic_test.assert((select count(*)=1 and count(distinct id)=1 from academic_test.parallel_claims),'eight competing claimers claim one existing reminder once');

do $$declare u uuid:='f0000000-0000-4000-8000-000000000001';r public.reminders;j public.academic_notification_jobs;v jsonb;payload jsonb;event_id uuid;next_revision int;assignment_id uuid:='f2000000-0000-4000-8000-000000000001';claim public.reminders;target timestamptz;local_day date;slot_id uuid:='f3000000-0000-4000-8000-000000000001';caught boolean;
begin
 select *into j from public.academic_notification_jobs where user_id=u and kind='university_exam';select *into r from public.reminders where id=j.reminder_id;
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,r.id,r.claim_token)=700001,'approved bound job crosses existing begin boundary');
 perform academic_test.assert(public.finish_notification_delivery('reminder',u,r.id,r.claim_token,'sent','none',42,null),'acknowledged message receipt persists through existing finish');
 perform academic_test.assert((public.plan_academic_notifications(u)->>'queued')::int=0,'sent notification never replanned');
 select id into event_id from public.academic_events where user_id=u and original_record->>'title'='Synthetic concurrent exam';
 perform public.academic_service(u,'revise_event',jsonb_build_object('id',event_id,'expectedRevision',1,'patch',jsonb_build_object('title','Synthetic edited after sent'),'confirmed',true));
 perform academic_test.assert((public.plan_academic_notifications(u)->>'queued')::int=0,'source edits preserve sent delivery identity');
 select revision into next_revision from public.academic_notification_preferences where user_id=u;
 begin perform public.academic_service(u,'save_preferences',jsonb_build_object('expectedRevision',0,'preferences',public.academic_default_preferences()));raise exception 'stale preference accepted';exception when serialization_failure then null;end;
 perform academic_test.assert((select revision=next_revision from public.academic_notification_preferences where user_id=u),'stale preference CAS cannot revoke or enable');

 -- A genuine assignment from a fresh synthetic session is distinct from a quiz
 -- or a grade row with a missing score. There are no actual LMS requests.
 insert into public.user_lms_settings(user_id,platform_type,auth_mode,session_state,is_active,is_token_valid,session_expires_at,last_sync_success_at)values(u,'aitu_moodle','session','connected',true,true,clock_timestamp()+interval'1 day',clock_timestamp());
 insert into public.source_events(id,user_id,source_key,external_id,event_type,title,due_at,source_url,raw_json)values
 (assignment_id,u,'university_platform','activity:moodle:101:assign:901','task','Synthetic verified assignment',clock_timestamp()+interval'30 minutes','https://lms.astanait.edu.kz/mod/assign/view.php?id=901','{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_cmid":"901","submission_status":"not_submitted","course_title":"Synthetic systems"}'),
 ('f2000000-0000-4000-8000-000000000002',u,'university_platform','activity:moodle:101:quiz:902','task','Synthetic quiz',clock_timestamp()+interval'30 minutes',null,'{"module_type":"quiz","assessment_type":"quiz","moodle_course_id":"101","moodle_cmid":"902","submission_status":"not_submitted"}'),
 ('f2000000-0000-4000-8000-000000000003',u,'university_platform','activity:moodle:101:assign:903','task','Synthetic unknown submission',clock_timestamp()+interval'30 minutes',null,'{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_cmid":"903","submission_status":"unknown"}');
 perform public.academic_service(u,'save_preferences',jsonb_build_object('expectedRevision',next_revision,'preferences',public.academic_default_preferences()||'{"assignmentAlertsEnabled":true,"assignmentOffsetsMinutes":[30],"quietStart":"00:00","quietEnd":"00:00"}'::jsonb));
 perform academic_test.assert((public.plan_academic_notifications(u)->>'queued')::int=1,'only verified unfinished assign module is scheduled');
 perform academic_test.assert((select count(*)=2 from public.academic_assignment_rows(u,clock_timestamp())),'quiz not listed as genuine Moodle assignment');
 insert into public.source_events(id,user_id,source_key,external_id,event_type,title,due_at,raw_json)values
 ('f2000000-0000-4000-8000-000000000004',u,'university_platform','activity:moodle:101:assign:904','task','Synthetic Midterm project upload',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"midterm","moodle_course_id":"101","moodle_cmid":"904","submission_status":"not_submitted"}'),
 ('f2000000-0000-4000-8000-000000000005',u,'university_platform','activity:moodle:101:assign:905','task','Synthetic Exam preparation upload',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"exam","moodle_course_id":"101","moodle_cmid":"905","submission_status":"not_submitted"}'),
 ('f2000000-0000-4000-8000-000000000006',u,'university_platform','activity:moodle:101:quiz:906','task','Synthetic assignment titled quiz',clock_timestamp()+interval'30 minutes','{"module_type":"quiz","assessment_type":"assignment","moodle_course_id":"101","moodle_cmid":"906","submission_status":"not_submitted"}'),
 ('f2000000-0000-4000-8000-000000000007',u,'university_platform','grade-only-907','task','Synthetic grade-only missing score',clock_timestamp()+interval'30 minutes','{"assessment_type":"assignment","submission_status":"not_submitted"}');
 perform academic_test.assert((select count(*)=4 from public.academic_assignment_rows(u,clock_timestamp())),'actual assign module wins over midterm or exam title classifier');
 perform academic_test.assert((select count(*)=3 from public.academic_candidate_rows(u,clock_timestamp())c where c->>'kind'='assignment'),'three genuine unfinished assignment modules eligible regardless misleading title');
 insert into public.source_events(id,user_id,source_key,external_id,event_type,title,due_at,raw_json)values
 ('f2000000-0000-4000-8000-000000000008',u,'university_platform','assignment:moodle:101:908','task','Synthetic WS assignment without cmid',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_assignment_id":"908","submission_status":"not_submitted"}'),
 ('f2000000-0000-4000-8000-000000000009',u,'university_platform','activity:moodle:101:assign:909','task','Synthetic fresh incomplete HTML assignment',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_cmid":"909","submission_status":"not_submitted","ingestion_complete":false,"parser_warnings":[]}'),
 ('f2000000-0000-4000-8000-000000000010',u,'university_platform','activity:moodle:101:assign:910','task','Synthetic retained due assignment',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_cmid":"910","submission_status":"not_submitted","ingestion_complete":false,"parser_warnings":["previous_due_date_retained"]}'),
 ('f2000000-0000-4000-8000-000000000011',u,'university_platform','activity:moodle:101:assign:911','task','Synthetic old individual assignment',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_cmid":"911","submission_status":"not_submitted"}'),
 ('f2000000-0000-4000-8000-000000000012',u,'university_platform','activity:moodle:101:assign:912','task','Synthetic future row clock',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_cmid":"912","submission_status":"not_submitted"}'),
 ('f2000000-0000-4000-8000-000000000013',u,'university_platform','assignment:moodle:102:913','task','Synthetic mismatched WS identity',clock_timestamp()+interval'30 minutes','{"module_type":"assign","assessment_type":"assignment","moodle_course_id":"101","moodle_assignment_id":"913","submission_status":"not_submitted"}');
 update public.source_events set last_synced_at=clock_timestamp()-interval'7 hours'where id='f2000000-0000-4000-8000-000000000011';
 update public.source_events set last_synced_at=clock_timestamp()+interval'10 minutes'where id='f2000000-0000-4000-8000-000000000012';
 perform academic_test.assert(exists(select from public.academic_assignment_rows(u,clock_timestamp())a where a->>'id'='f2000000-0000-4000-8000-000000000008'and a->'verified'='true'),'verified matching WS assignment identity needs no fabricated cmid');
 perform academic_test.assert(not exists(select from public.academic_assignment_rows(u,clock_timestamp())a where a->>'id'='f2000000-0000-4000-8000-000000000013'),'mismatched WS identity cannot establish module provenance');
 perform academic_test.assert((select count(*)=5 from public.academic_candidate_rows(u,clock_timestamp())c where c->>'kind'='assignment'),'fresh incomplete HTML and matching WS eligible alongside three genuine assignments');
 perform academic_test.assert((select count(*)=3 from public.academic_assignment_rows(u,clock_timestamp())a where a->>'id'in('f2000000-0000-4000-8000-000000000010','f2000000-0000-4000-8000-000000000011','f2000000-0000-4000-8000-000000000012')and a->'stale'='true'and a->'verified'='false'),'retained due old row and future row clocks stale despite fresh global LMS');

 perform academic_test.assert(not exists(select from public.academic_assignment_rows(u,clock_timestamp())a where a->>'id'in('f2000000-0000-4000-8000-000000000006','f2000000-0000-4000-8000-000000000007')),'quiz and grade-only metadata cannot invent assign provenance');
 perform academic_test.assert(not exists(select from public.academic_events where user_id=u and record->>'title'in('Synthetic Midterm project upload','Synthetic Exam preparation upload')),'assignment titles do not create university examination events');
 update public.source_events set status='completed',raw_json=jsonb_set(raw_json,'{submission_status}','"submitted"')where user_id=u and id in('f2000000-0000-4000-8000-000000000004','f2000000-0000-4000-8000-000000000005','f2000000-0000-4000-8000-000000000008','f2000000-0000-4000-8000-000000000009');

 select *into j from public.academic_notification_jobs where user_id=u and kind='assignment';
 select *into claim from public.claim_due_reminders(clock_timestamp(),20)where id=j.reminder_id;
 update public.source_events set raw_json=raw_json||'{"parser_warnings":["previous_due_date_retained"],"ingestion_complete":false}'::jsonb where user_id=u and id=assignment_id;
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)is null,'retained due warning after claim blocks send despite fresh global sync');
 perform academic_test.assert((select status='cancelled'and delivery_attempts=0 from public.reminders where id=j.reminder_id),'retained due rejected before external delivery');
 update public.source_events set raw_json=jsonb_set(raw_json,'{parser_warnings}','[]')where user_id=u and id=assignment_id;
 perform academic_test.assert((public.plan_academic_notifications(u)->>'queued')::int=1,'fresh authoritative due can replace canceled zero-attempt retained-data job');
 select *into claim from public.claim_due_reminders(clock_timestamp(),20)where id=j.reminder_id;
 update public.source_events set status='completed',raw_json=jsonb_set(raw_json,'{submission_status}','"submitted"')where user_id=u and id=assignment_id;
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)is null,'submission after preparation prevents delivery');
 perform academic_test.assert((select status='cancelled'and delivery_attempts=0 from public.reminders where id=j.reminder_id),'submitted job cancelled before Telegram boundary');
 perform academic_test.assert((public.plan_academic_notifications(u)->>'queued')::int=0,'confirmed submission stops later pending-submission notices');

 -- A future legacy sync cannot bypass new default-off academic preferences.
 insert into public.reminders(user_id,source_event_id,channel,remind_at,message,metadata_json)values(u,assignment_id,'telegram',clock_timestamp()-interval'1 second','Synthetic legacy assignment','{"provider":"university_platform","notification_kind":"academic_assignment_deadline"}')returning id into event_id;
 select *into claim from public.claim_due_reminders(clock_timestamp(),20)where id=event_id;
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)is null,'unbound legacy source task cannot bypass academic consent');
 insert into public.reminders(user_id,channel,remind_at,message)values(u,'telegram',clock_timestamp()-interval'1 second','Synthetic explicit manual reminder')returning id into event_id;
 select *into claim from public.claim_due_reminders(clock_timestamp(),20)where id=event_id;
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)=700001,'ordinary manual reminder retains established begin behavior');
 perform public.finish_notification_delivery('reminder',u,claim.id,claim.claim_token,'sent','none',43,null);

 -- Campus clocks are Almaty wall times even when the profile travels to Tokyo.
 update public.profiles set timezone='Asia/Tokyo'where user_id=u;
 local_day:=(clock_timestamp()at time zone'Asia/Almaty')::date+1;
 insert into public.course_schedules(id,study_course_id,day_of_week,start_time,end_time,room)values(slot_id,'f1000000-0000-4000-8000-000000000001',lower(to_char(local_day,'FMDay')),'09:00','10:00','C1.3.319'),('f3000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000001',lower(to_char(local_day,'FMDay')),'08:00','09:00','Zoom');
 perform academic_test.assert(not(public.academic_schedule_verification(u,clock_timestamp())->>'current')::boolean,'saved weekly slots alone do not establish current verified schedule');
 perform public.academic_service(u,'verify_schedule',jsonb_build_object('expectedRevision',0,'validFrom',(clock_timestamp()at time zone'Asia/Almaty')::date,'validThrough',local_day+10,'sourceLabel','Synthetic reviewed current timetable','confirmed',true));
 select c into v from public.academic_class_occurrences(u,clock_timestamp())c where c->>'key'='class:'||slot_id||':'||local_day;
 perform academic_test.assert((v->>'startsAt')::timestamptz=(local_day+time'09:00')at time zone'Asia/Almaty','travel profile does not reinterpret campus 09 clock');
 perform academic_test.assert(to_char((v->>'startsAt')::timestamptz at time zone'UTC','HH24:MI')='04:00','Almaty nine is UTC four regardless Tokyo profile');
 select revision into next_revision from public.academic_notification_preferences where user_id=u;
 perform public.academic_service(u,'save_preferences',jsonb_build_object('expectedRevision',next_revision,'preferences',public.academic_default_preferences()||'{"classAlertsEnabled":true,"quietStart":"00:00","quietEnd":"00:00"}'::jsonb));
 perform academic_test.assert(not exists(select from public.academic_candidate_rows(u,(local_day+time'07:50')at time zone'Asia/Almaty')c where c->>'kind'='class'),'explicit Zoom location excluded from physical class alerts');
 select revision into next_revision from public.academic_notification_preferences where user_id=u;
 perform public.academic_service(u,'save_preferences',jsonb_build_object('expectedRevision',next_revision,'preferences',public.academic_default_preferences()||'{"classAlertsEnabled":true,"includeOnlineClasses":true,"quietStart":"00:00","quietEnd":"00:00"}'::jsonb));
 perform academic_test.assert(exists(select from public.academic_candidate_rows(u,(local_day+time'07:50')at time zone'Asia/Almaty')c where c->>'kind'='class'and c->>'room'='Zoom'),'explicit online opt-in allows genuine online class');
 target:=clock_timestamp()+interval'10 minutes';
 insert into public.course_schedules(id,study_course_id,day_of_week,start_time,end_time,room)values('f3000000-0000-4000-8000-000000000003','f1000000-0000-4000-8000-000000000001',lower(to_char(target at time zone'Asia/Almaty','FMDay')),(target at time zone'Asia/Almaty')::time,case when(target at time zone'Asia/Almaty')::time<time'23:59'then(target at time zone'Asia/Almaty')::time+interval'1 minute'else time'24:00'end,'C1.3.319');
 perform public.academic_service(u,'verify_schedule',jsonb_build_object('expectedRevision',(public.academic_schedule_verification(u,clock_timestamp())->>'revision')::int,'validFrom',(clock_timestamp()at time zone'Asia/Almaty')::date,'validThrough',local_day+10,'sourceLabel','Synthetic reviewed occurrence test','confirmed',true));
 perform public.plan_academic_notifications(u);
 select *into j from public.academic_notification_jobs where user_id=u and kind='class'and reference_id='f3000000-0000-4000-8000-000000000003';
 select *into claim from public.claim_due_reminders(clock_timestamp(),20)where id=j.reminder_id;
 update public.course_schedules set room='Synthetic changed room'where id='f3000000-0000-4000-8000-000000000003';
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)is null,'classroom change after preparation prevents old-map delivery');
 perform academic_test.assert((select status='cancelled'and delivery_attempts=0 from public.reminders where id=j.reminder_id),'changed class rejected before Telegram boundary');

 update public.course_schedules set room='C1.2.334'where id=slot_id;
 perform academic_test.assert((public.academic_schedule_verification(u,clock_timestamp())->>'changed')::boolean,'changed classroom invalidates prior timetable verification');
 perform academic_test.assert((select count(*)=0 from public.academic_class_occurrences(u,clock_timestamp())),'unverified changed weekly template yields no class reminders');
 perform public.academic_service(u,'verify_schedule',jsonb_build_object('expectedRevision',(public.academic_schedule_verification(u,clock_timestamp())->>'revision')::int,'validFrom',(clock_timestamp()at time zone'Asia/Almaty')::date,'validThrough',local_day+10,'sourceLabel','Synthetic reviewed changed timetable','confirmed',true));
 payload:=jsonb_build_object('requestId','synthetic-holiday-import','sources',jsonb_build_array((select value->'sources'->2 from academic_test.payloads where key='base')),'events',jsonb_build_array(academic_test.period('synthetic-holiday','holiday',1,local_day,local_day,'holiday')));
 perform public.academic_service(u,'import',payload);
 perform academic_test.assert(not exists(select from public.academic_class_occurrences(u,clock_timestamp())c where c->>'key'='class:'||slot_id||':'||local_day),'confirmed holiday suppresses weekly class occurrence');

 -- Staleness is visible and does not become a claim that no assignments exist.
 update public.user_lms_settings set session_expires_at=clock_timestamp()-interval'1 second',session_state='session_expired'where user_id=u and platform_type='aitu_moodle';
 perform academic_test.assert((public.academic_lms_status(u,clock_timestamp())->>'stale')::boolean,'expired LMS session explicitly stale');
 perform academic_test.assert(exists(select from public.academic_assignment_rows(u,clock_timestamp())a where(a->>'stale')::boolean),'stale assignment records remain available with warnings');
 perform academic_test.assert(not exists(select from public.academic_candidate_rows(u,clock_timestamp())c where c->>'kind'='assignment'),'stale source cannot assert current pending submission');

 -- Prepared jobs cannot survive consent or timezone revocation; acknowledged
 -- sends stay intact. No fixture ever invokes a Telegram HTTP method.
 select revision into next_revision from public.academic_notification_preferences where user_id=u;
 perform public.academic_service(u,'save_preferences',jsonb_build_object('expectedRevision',next_revision,'preferences',public.academic_default_preferences()));
 perform academic_test.assert((select status='sent'and telegram_message_id=42 and delivery_attempts=1 from public.reminders where id=r.id),'revocation preserves acknowledged receipt and attempt count');
 perform academic_test.assert((public.plan_academic_notifications(u)->>'queued')::int=0,'all categories off produces no new jobs');
end;$$;
reset role;

-- Actual grants and RLS, not a mocked owner filter.
select academic_test.assert(not has_function_privilege('anon','public.academic_service(uuid,text,jsonb)','execute'),'anonymous academic RPC execution revoked');
select academic_test.assert(not has_function_privilege('authenticated','public.plan_academic_notifications(uuid)','execute'),'browser planner execution revoked');
select academic_test.assert(not has_table_privilege('authenticated','public.academic_events','select'),'browser direct event read grant absent');
select academic_test.assert(not has_table_privilege('authenticated','public.academic_notification_preferences','update'),'browser direct consent mutation absent');
select academic_test.assert((select bool_and(relrowsecurity and relforcerowsecurity)from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'and c.relname in('academic_sources','academic_events','academic_notification_preferences','academic_notification_jobs')),'all four academic tables force RLS');
grant select on public.academic_events to authenticated;
set role authenticated;
select set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000002',false);
do $$begin if exists(select from public.academic_events)then raise exception 'RLS exposed other owner events';end if;end;$$;
reset role;
revoke select on public.academic_events from authenticated;
select academic_test.assert(true,'real browser role sees no other owner records through RLS');

begin read only;
set local role service_role;
select public.academic_service('f0000000-0000-4000-8000-000000000001','overview');
commit;
select academic_test.assert(true,'academic overview works in a read-only transaction');

-- Explicit personal notification rules: invented owners, no Telegram transport.
do $$
declare u uuid:='f0000000-0000-4000-8000-000000000004';other_u uuid:='f0000000-0000-4000-8000-000000000002';
 d date:=(clock_timestamp()at time zone'Asia/Almaty')::date+2;probe timestamptz;payload jsonb;v jsonb;
 source_id uuid:='f4000000-0000-4000-8000-000000000001';coalesce_id uuid:='f4000000-0000-4000-8000-000000000002';
 fx_id uuid:='f4000000-0000-4000-8000-000000000003';live_id uuid:='f4000000-0000-4000-8000-000000000004';
 personal_id uuid;reminder_id uuid;old_id uuid;claim public.reminders;amount integer;rev integer;
begin
 probe:=(d+time'06:00')at time zone'Asia/Almaty';
 insert into auth.users values(u);
 insert into public.profiles(user_id,status,role,telegram_user_id,timezone)values(u,'active','user',700004,'Asia/Almaty');
 insert into public.study_courses(id,user_id,code,title,status)values('f1000000-0000-4000-8000-000000000004',u,'NEWS101','Synthetic new course','active');
 insert into public.source_events(id,user_id,source_key,event_type,title,location,starts_at,ends_at,status,raw_json)values
 (source_id,u,'manual','academic_event','Файнал · Synthetic new course','AITU, C1.3.319',(d+time'10:00')at time zone'Asia/Almaty',(d+time'11:00')at time zone'Asia/Almaty','active','{"category":"final","timezone":"Asia/Almaty","courseTitle":"Synthetic new course"}'),
 (coalesce_id,u,'manual','academic_event','Файнал · Synthetic early course','AITU, C1.3.323K',(d+time'08:00')at time zone'Asia/Almaty',(d+time'09:00')at time zone'Asia/Almaty','active','{"category":"final","timezone":"Asia/Almaty","courseTitle":"Synthetic early course"}'),
 (fx_id,u,'manual','academic_event','FX · Synthetic reserve (резерв)','AITU, C1.2.233L',(d+time'11:00')at time zone'Asia/Almaty',(d+time'12:00')at time zone'Asia/Almaty','tentative','{"category":"examfx","timezone":"Asia/Almaty","courseTitle":"Synthetic reserve","reserve":true}'),
 ('f4000000-0000-4000-8000-000000000009',other_u,'manual','academic_event','Foreign owner examination','AITU, C1.3.361',(d+time'12:00')at time zone'Asia/Almaty',null,'active','{"category":"final","timezone":"Asia/Almaty"}');
 payload:=jsonb_build_object('requestId','advanced-synthetic-import','sources',jsonb_build_array(
  academic_test.source('advanced-owner','owner_provided'),academic_test.source('advanced-timetable'),academic_test.source('synthetic-calendar','official_calendar')),
  'events',jsonb_build_array(
   academic_test.event('advanced-driving','advanced-owner','personal_exam','Synthetic driving exam',(d+time'16:00')at time zone'Asia/Almaty')||'{"location":"Synthetic city, Road 8"}'::jsonb,
   academic_test.event('advanced-proposal','advanced-owner','personal_exam','Synthetic unconfirmed proposal',(d+time'17:00')at time zone'Asia/Almaty'),
   academic_test.event('advanced-duplicate','advanced-timetable','university_exam','Synthetic new course',(d+time'10:00')at time zone'Asia/Almaty')||'{"courseCode":null}'::jsonb,
   academic_test.event('advanced-unapproved-fx','advanced-timetable','university_exam','Synthetic unapproved FX',(d+time'13:00')at time zone'Asia/Almaty')||'{"courseCode":null,"sourceTypeCode":"examfx"}'::jsonb));
 perform public.academic_service(u,'import',payload);
 select id into personal_id from public.academic_events where user_id=u and event_key='advanced-driving';
 perform public.academic_service(u,'revise_event',jsonb_build_object('id',personal_id,'expectedRevision',1,'confirmed',true,'patch',jsonb_build_object('status','confirmed')));
 perform public.academic_service(u,'save_preferences',jsonb_build_object('expectedRevision',0,'preferences',public.academic_default_preferences()||
  '{"classAlertsEnabled":true,"classOffsetMinutes":60,"examAlertsEnabled":true,"examOffsetsMinutes":[60],"personalAlertsEnabled":true,"personalOffsetsMinutes":[60]}'::jsonb));
 perform academic_test.assert(not exists(select from public.academic_pending_candidates(u,probe)),'advanced rules require explicit separate opt-in');
 insert into public.academic_notification_rules(user_id,morning_exam_enabled)values(u,true);
 perform academic_test.assert((select count(*)=3 from public.academic_notification_exams(u,probe)),'source finals and confirmed personal union with equivalent academic duplicate suppressed');
 perform academic_test.assert((select x->>'room'='C1.3.319' from public.academic_notification_exams(u,probe)x where x->>'id'=source_id::text),'exact saved room normalized without suffix substitution');
 perform academic_test.assert((select x->'endsAt'='null'::jsonb and x->'room'='null'::jsonb from public.academic_notification_exams(u,probe)x where x->>'id'=personal_id::text),'driving unknown end and noncampus address remain unchanged');
 perform academic_test.assert(not exists(select from public.academic_notification_exams(u,probe)x where x->>'title'='Foreign owner examination'),'normalized exam helper is owner scoped');
 perform academic_test.assert((select count(*)=1 from public.academic_pending_candidates(u,probe)x where x->>'kind'='exam_morning'),'one morning group for a day with three eligible exams');
 perform academic_test.assert((select jsonb_array_length(x->'exams')=3 and(x->>'dueAt')::timestamptz=(d+time'07:00')at time zone'Asia/Almaty' from public.academic_pending_candidates(u,probe)x where x->>'kind'='exam_morning'),'missing daily preferences uses seven Astana and includes full group');
 perform academic_test.assert((select count(*)=2 from public.academic_pending_candidates(u,probe)x where x->>'mode'='hour'),'hour at same instant as morning coalesces into single morning message');
 perform academic_test.assert((select x->>'message' like '%10:00–11:00%' and x->>'message' like '%16:00%' and x->>'message' like '%Synthetic city, Road 8%' from public.academic_pending_candidates(u,probe)x where x->>'kind'='exam_morning'),'morning message preserves complete intervals and personal address');
 perform academic_test.assert(not exists(select from public.academic_candidate_rows(u,(d+time'06:59')at time zone'Asia/Almaty')),'future candidates never authorize an early send');
 perform academic_test.assert((select count(*)=1 from public.academic_candidate_rows(u,(d+time'07:00')at time zone'Asia/Almaty')),'morning authorization opens exactly at saved time');
 perform academic_test.assert(not exists(select from public.academic_candidate_rows(u,(d+time'07:05')at time zone'Asia/Almaty')),'expired five-minute morning window fails closed');
 update public.source_events set raw_json=raw_json||'{"fx_grade_received":true}'::jsonb where id=fx_id;
 perform academic_test.assert(not exists(select from public.academic_notification_exams(u,probe)x where x->>'id'=fx_id::text),'FX grade alone cannot enable reserve');
 update public.source_events set raw_json=raw_json||'{"du_application_confirmed":"true"}'::jsonb where id=fx_id;
 perform academic_test.assert(not exists(select from public.academic_notification_exams(u,probe)x where x->>'id'=fx_id::text),'string DU confirmation cannot masquerade as boolean consent');
 update public.source_events set raw_json=raw_json||'{"du_application_confirmed":true}'::jsonb where id=fx_id;
 perform academic_test.assert(exists(select from public.academic_notification_exams(u,probe)x where x->>'id'=fx_id::text),'both explicit FX and DU confirmations enable tentative reserve');
 update public.source_events set raw_json=raw_json||'{"du_application_confirmed":false}'::jsonb where id=fx_id;
 perform academic_test.assert(not exists(select from public.academic_notification_exams(u,probe)x where x->>'id'=fx_id::text),'revoked DU confirmation immediately removes FX');
 insert into public.daily_life_preferences(user_id,preferences)values(u,'{"morningTime":"07:30","morningEnabled":false}');
 perform academic_test.assert((select(x->>'dueAt')::timestamptz=(d+time'07:30')at time zone'Asia/Almaty' from public.academic_pending_candidates(u,probe)x where x->>'kind'='exam_morning'),'exam morning uses saved clock independently of general digest opt-in');
 update public.daily_life_preferences set preferences='{"morningTime":"07:00","morningEnabled":false}' where user_id=u;
 perform public.plan_academic_notifications(u);
 select j.reminder_id into reminder_id from public.academic_notification_jobs j where j.user_id=u and j.reference_key='source:'||source_id::text order by j.due_at desc limit 1;
 perform academic_test.assert(reminder_id is not null and(select status='pending' from public.reminders where id=reminder_id),'future exam hour appears immediately in existing reminder queue');
 perform academic_test.assert(not exists(select from public.reminders r cross join lateral jsonb_array_elements(r.metadata_json->'academic_exams')x cross join lateral jsonb_object_keys(x)k where r.id=reminder_id and k in('id','key','fingerprint','source_kind','description','subject','approvals')),'presentation metadata contains no internal binding IDs or approval data');
 update public.source_events set starts_at=(d+time'12:00')at time zone'Asia/Almaty',ends_at=(d+time'13:00')at time zone'Asia/Almaty' where id=coalesce_id;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select r.status='pending' and r.metadata_json->'academic_exams'->0->>'title'='Файнал · Synthetic new course' from public.reminders r join public.academic_notification_jobs j on j.reminder_id=r.id where j.user_id=u and j.kind='exam_morning'),'morning group refreshes and sorts changed time before delivery');
 update public.source_events set starts_at=(d+time'08:00')at time zone'Asia/Almaty',ends_at=(d+time'09:00')at time zone'Asia/Almaty' where id=coalesce_id;
 perform public.plan_academic_notifications(u);
 update public.source_events set location='AITU, C1.3.361' where id=source_id;
 perform academic_test.assert((select status='cancelled' from public.reminders where id=reminder_id),'room change immediately invalidates prepared source notification');
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select status='pending' and metadata_json->>'academic_room'='C1.3.361' from public.reminders where id=reminder_id),'ordinary poll rebuilds unsent same-time job with new exact room');
 update public.source_events set raw_json=raw_json||'{"unrelated_note":"preserve"}'::jsonb where id=source_id;
 perform academic_test.assert((select status='pending' from public.reminders where id=reminder_id),'unrelated source metadata does not invalidate correct pending job');
 old_id:=reminder_id;
 update public.reminders set status='sent',delivery_attempts=1,telegram_message_id=9004 where id=old_id;
 update public.source_events set starts_at=starts_at+interval'1 hour',ends_at=ends_at+interval'1 hour' where id=source_id;
 perform public.plan_academic_notifications(u);
 select j.reminder_id into reminder_id from public.academic_notification_jobs j where j.user_id=u and j.reference_key='source:'||source_id::text order by j.due_at desc limit 1;
 perform academic_test.assert(reminder_id<>old_id and(select status='sent' and delivery_attempts=1 and telegram_message_id=9004 from public.reminders where id=old_id),'reschedule creates a new due instance while preserving acknowledged receipt');
 update public.reminders set status='unknown',delivery_attempts=1 where id=reminder_id;
 update public.source_events set title='Файнал · Synthetic renamed course' where id=source_id;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select status='unknown' and delivery_attempts=1 from public.reminders where id=reminder_id),'same-time title edits never reopen ambiguous delivery');
 update public.source_events set status='cancelled' where id=source_id;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert(not exists(select from public.academic_pending_candidates(u,probe)x where x->>'referenceKey'='source:'||source_id::text),'cancelled source cannot generate an hour notification');
 -- No old weekly template is trusted without an explicit current verification.
 insert into public.course_schedules(study_course_id,day_of_week,start_time,end_time,room)values
  ('f1000000-0000-4000-8000-000000000004',lower(to_char(d,'FMDay')),'09:00','10:00','C1.3.361');
 perform academic_test.assert(not exists(select from public.academic_pending_candidates(u,probe)x where x->>'kind'='class'),'unverified old weekly schedule produces no class job despite consent');
 perform public.academic_service(u,'import',jsonb_build_object('requestId','advanced-teaching-fixture','sources',jsonb_build_array(academic_test.source('synthetic-calendar','official_calendar')),
  'events',jsonb_build_array(academic_test.period('advanced-teaching','calendar_period',1,d-2,d+10,'teaching'))));
 perform public.academic_service(u,'verify_schedule',jsonb_build_object('expectedRevision',0,'validFrom',d-2,'validThrough',d+1,'sourceLabel','Synthetic disposable current timetable','confirmed',true));
 perform academic_test.assert(exists(select from public.academic_pending_candidates(u,probe)x where x->>'kind'='class' and x->>'offset'='60'),'current reviewed teaching schedule permits saved sixty-minute class offset');
 perform academic_test.assert(not exists(select from public.academic_pending_candidates(u,probe+interval'7 days')x where x->>'kind'='class'),'expired verification blocks recurring class notifications');
 update public.academic_notification_preferences set preferences=preferences||'{"quietStart":"06:00","quietEnd":"08:00"}'::jsonb,revision=revision+1 where user_id=u;
 perform academic_test.assert(exists(select from public.academic_pending_candidates(u,probe)x where x->>'kind'='exam_morning'),'night planning retains visible future morning jobs');
 perform academic_test.assert(not exists(select from public.academic_candidate_rows(u,(d+time'07:00')at time zone'Asia/Almaty')),'final quiet-hour fence refuses delivery without shifting exact times');
 update public.academic_notification_preferences set preferences=preferences||'{"quietStart":"00:00","quietEnd":"00:00"}'::jsonb,revision=revision+1 where user_id=u;
 -- Real queue lease/begin/finish path, with mocked acknowledgement (no HTTP).
 insert into public.source_events(id,user_id,source_key,event_type,title,location,starts_at,status,raw_json)values
  (live_id,u,'manual','academic_event','Synthetic due exam','AITU, C1.3.323K',clock_timestamp()+interval'60 minutes','active','{"category":"final","timezone":"Asia/Almaty"}');
 perform public.plan_academic_notifications(u);
 select j.reminder_id into reminder_id from public.academic_notification_jobs j where j.user_id=u and j.reference_key='source:'||live_id::text order by j.due_at desc limit 1;
 select *into claim from public.claim_due_reminders(clock_timestamp(),100) where id=reminder_id;
 perform academic_test.assert(claim.id is not null,'due advanced source notification uses atomic existing queue claim');
 update public.reminders set metadata_json=jsonb_set(metadata_json,'{academic_exams,0,room}','"C1.3.319"'::jsonb) where id=reminder_id;
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)is null,'tampered room inside full exam metadata fails before external send');
 perform academic_test.assert((select status='cancelled' and delivery_attempts=0 from public.reminders where id=reminder_id),'rejected metadata consumes no delivery attempt');
 perform public.plan_academic_notifications(u);
 select *into claim from public.claim_due_reminders(clock_timestamp(),100) where id=reminder_id;
 perform academic_test.assert(public.begin_notification_delivery('reminder',other_u,claim.id,claim.claim_token)is null,'foreign owner cannot begin another owner advanced delivery');
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)=700004,'valid full metadata passes existing durable send boundary');
 perform academic_test.assert(public.finish_notification_delivery('reminder',u,claim.id,claim.claim_token,'sent','none',9010,null),'advanced send persists acknowledged receipt through existing finish');
 -- Source cancellation and FX revocation after claim are final-send fences.
 insert into public.source_events(id,user_id,source_key,event_type,title,location,starts_at,status,raw_json)values
  ('f4000000-0000-4000-8000-000000000005',u,'manual','academic_event','Synthetic due FX','AITU, C1.3.361',clock_timestamp()+interval'60 minutes','tentative','{"category":"examfx","timezone":"Asia/Almaty","fx_grade_received":true,"du_application_confirmed":true}');
 perform public.plan_academic_notifications(u);
 select j.reminder_id into old_id from public.academic_notification_jobs j where j.user_id=u and j.reference_key='source:f4000000-0000-4000-8000-000000000005' order by j.due_at desc limit 1;
 select *into claim from public.claim_due_reminders(clock_timestamp(),100) where id=old_id;
 perform academic_test.assert(claim.id is not null,'approved FX can enter existing preparation lease');
 update public.source_events set raw_json=raw_json||'{"du_application_confirmed":false}'::jsonb where id='f4000000-0000-4000-8000-000000000005';
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)is null,'DU revocation after claim refuses final FX send');
 perform academic_test.assert((select status='cancelled' and delivery_attempts=0 from public.reminders where id=old_id),'revoked FX retains history without any external attempt');
 insert into public.source_events(id,user_id,source_key,event_type,title,location,starts_at,status,raw_json)values
  ('f4000000-0000-4000-8000-000000000006',u,'manual','academic_event','Synthetic cancelled due exam','AITU, C1.3.361',clock_timestamp()+interval'60 minutes','active','{"category":"final","timezone":"Asia/Almaty"}');
 perform public.plan_academic_notifications(u);
 select j.reminder_id into old_id from public.academic_notification_jobs j where j.user_id=u and j.reference_key='source:f4000000-0000-4000-8000-000000000006' order by j.due_at desc limit 1;
 select *into claim from public.claim_due_reminders(clock_timestamp(),100) where id=old_id;
 perform academic_test.assert(claim.id is not null,'active source exam can enter existing preparation lease');
 update public.source_events set status='cancelled' where id='f4000000-0000-4000-8000-000000000006';
 perform academic_test.assert(public.begin_notification_delivery('reminder',u,claim.id,claim.claim_token)is null,'source cancellation after claim refuses final send');
 perform academic_test.assert((select status='cancelled' and delivery_attempts=0 from public.reminders where id=old_id),'cancelled prepared source consumes no delivery attempt');
 update public.academic_notification_rules set morning_exam_enabled=false where user_id=u;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select status='sent' and delivery_attempts=1 from public.reminders where id=reminder_id),'advanced opt-out preserves acknowledged delivery');
 perform academic_test.assert(not exists(select from public.reminders r join public.academic_notification_jobs j on j.reminder_id=r.id where r.user_id=u and j.kind='exam_morning' and r.status in('pending','processing')),'advanced opt-out removes queued morning groups');
end;
$$;
select academic_test.assert(not has_table_privilege('authenticated','public.academic_notification_rules','select'),'browser cannot read private notification rules');
select academic_test.assert(not has_function_privilege('authenticated','public.academic_notification_exams(uuid,timestamptz)','execute'),'browser cannot call owner-parameterized normalized exam helper');
select academic_test.assert(not has_function_privilege('anon','public.academic_pending_candidates(uuid,timestamptz)','execute'),'anonymous future planning helper is revoked');

-- Reconciliation across dates must recover automatic invalidations while
-- preserving manual cancellation and every attempted/terminal receipt.
do $$
declare u uuid:='f0000000-0000-4000-8000-000000000005';
 d date:=(clock_timestamp()at time zone'Asia/Almaty')::date+3;
 a uuid:='f5000000-0000-4000-8000-000000000001';b uuid:='f5000000-0000-4000-8000-000000000002';
 morning_a uuid;morning_b uuid;hour_b uuid;before_count integer;
begin
 insert into auth.users values(u);
 insert into public.profiles(user_id,status,role,telegram_user_id,timezone)values(u,'active','user',700005,'Asia/Almaty');
 perform public.academic_service(u,'save_preferences',jsonb_build_object('expectedRevision',0,'preferences',
  public.academic_default_preferences()||'{"examAlertsEnabled":true,"examOffsetsMinutes":[60],"quietStart":"00:00","quietEnd":"00:00"}'::jsonb));
 insert into public.academic_notification_rules(user_id,morning_exam_enabled)values(u,true);
 insert into public.source_events(id,user_id,source_key,event_type,title,location,starts_at,status,raw_json)values
  (a,u,'manual','academic_event','Synthetic first date final','AITU, C1.3.323K',(d+time'10:00')at time zone'Asia/Almaty','active','{"category":"final","timezone":"Asia/Almaty"}'),
  (b,u,'manual','academic_event','Synthetic second date final','AITU, C1.3.361',(d+1+time'10:00')at time zone'Asia/Almaty','active','{"category":"final","timezone":"Asia/Almaty"}');
 perform public.plan_academic_notifications(u);
 select reminder_id into morning_a from public.academic_notification_jobs where user_id=u and kind='exam_morning' and reference_key='exams:'||d::text;
 select reminder_id into morning_b from public.academic_notification_jobs where user_id=u and kind='exam_morning' and reference_key='exams:'||(d+1)::text;
 select reminder_id into hour_b from public.academic_notification_jobs where user_id=u and kind='university_exam' and reference_id=b;
 perform academic_test.assert(morning_a is not null and morning_b is not null and morning_a<>morning_b,'two future exam dates have separate original morning bindings');
 select count(*) into before_count from public.reminders where user_id=u;
 update public.source_events set location='AITU, C1.2.233L' where id=a;
 perform academic_test.assert((select status='cancelled' and last_error_code='academic_source_or_consent_changed' from public.reminders where id=morning_b),'source trigger marks unrelated-date morning as automatic invalidation');
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select count(*)=2 and bool_and(r.status='pending') from public.academic_notification_jobs j join public.reminders r on r.id=j.reminder_id where j.user_id=u and j.kind='exam_morning'),'one event change restores both future morning groups on ordinary poll');
 perform academic_test.assert((select reminder_id=morning_b from public.academic_notification_jobs where user_id=u and kind='exam_morning' and reference_key='exams:'||(d+1)::text),'unchanged future morning retains original reminder identity');
 perform academic_test.assert((select count(*)=before_count from public.reminders where user_id=u),'automatic group repair creates no duplicate reminder rows');
 update public.reminders set status='cancelled',last_error_code=null where id=morning_b;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select status='cancelled' and last_error_code is null and delivery_attempts=0 from public.reminders where id=morning_b),'manual unchanged morning cancellation with null reason stays cancelled');
 update public.reminders set status='cancelled',last_error_code=null where id=hour_b;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select status='cancelled' and last_error_code is null and delivery_attempts=0 from public.reminders where id=hour_b),'manual unchanged hour cancellation with null reason stays cancelled');
 update public.reminders set status='cancelled',last_error_code='academic_source_or_consent_changed',delivery_attempts=1 where id=morning_b;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select status='cancelled' and delivery_attempts=1 from public.reminders where id=morning_b),'attempted automatic invalidation is never reopened');
 update public.reminders set status='cancelled',last_error_code='academic_source_or_consent_changed',failure_count=1 where id=hour_b;
 perform public.plan_academic_notifications(u);
 perform academic_test.assert((select status='cancelled' and failure_count=1 and delivery_attempts=0 from public.reminders where id=hour_b),'failed preparation history is never reset by automatic repair');
end;
$$;
