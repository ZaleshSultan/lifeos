-- psql -X -v ON_ERROR_STOP=1 -f test-storage.sql on an EMPTY, disposable Postgres cluster.
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.profiles(user_id uuid primary key,status text not null);
grant select,update(status) on public.profiles to service_role;
\ir ../../supabase/migrations/20261129190000_ecosystem_study_events.sql
insert into public.profiles values ('bfbce09f-2863-4dbc-aedf-d34eb7b5bd91','active'),('a7467540-5cec-4318-8eb3-c9e81d012a68','active');
set role service_role;
do $$
declare
  owner_a text := 'bfbce09f-2863-4dbc-aedf-d34eb7b5bd91';
  owner_b text := 'a7467540-5cec-4318-8eb3-c9e81d012a68';
  install uuid := '1e124571-5db1-4aab-932b-c673004d8410';
  data jsonb := '{"id":"x","kind":"lesson.completed","payload":{"title":"Урок"}}';
  result jsonb;
begin
  if has_function_privilege('anon','public.ecosystem_bridge_v1(text,uuid,text,text,jsonb)','execute') then raise exception 'anon RPC'; end if;
  if has_function_privilege('authenticated','public.ecosystem_bridge_v1(text,uuid,text,text,jsonb)','execute') then raise exception 'authenticated RPC'; end if;
  if public.ecosystem_bridge_v1('issue',install,owner_a,repeat('a',64),null) is null then raise exception 'issue'; end if;
  if public.ecosystem_bridge_v1('status',install,owner_a,'',null) <> '"active"'::jsonb or public.ecosystem_bridge_v1('status',install,owner_b,'',null) <> '"unlinked"'::jsonb then raise exception 'owner status'; end if;
  if public.ecosystem_bridge_v1('issue',install,owner_b,repeat('b',64),null) is not null then raise exception 'account theft'; end if;
  if public.ecosystem_bridge_v1('binding',install,'','wrong',null) is not null then raise exception 'bad grant'; end if;
  if public.ecosystem_bridge_v1('binding',install,'',repeat('a',64),null)->>'ownerId' is distinct from owner_a then raise exception 'binding'; end if;
  if public.ecosystem_bridge_v1('event',install,'',repeat('a',64),data)->>'status' is distinct from 'stored' then raise exception 'insert'; end if;
  if public.ecosystem_bridge_v1('event',install,'',repeat('a',64),data)->>'status' is distinct from 'duplicate' then raise exception 'replay'; end if;
  if public.ecosystem_bridge_v1('event',install,'',repeat('a',64),data||'{"kind":"quiz.graded"}')->>'status' is distinct from 'conflict' then raise exception 'conflict'; end if;
  if public.ecosystem_bridge_v1('summary',install,owner_a,'',null) is distinct from jsonb_build_array(data) then raise exception 'projection'; end if;
  if public.ecosystem_bridge_v1('summary',install,owner_b,'',null) is distinct from '[]'::jsonb then raise exception 'leak'; end if;
  update public.profiles set status='blocked' where user_id=owner_a::uuid;
  if public.ecosystem_bridge_v1('event',install,'',repeat('a',64),data) is not null then raise exception 'blocked'; end if;
  update public.profiles set status='active' where user_id=owner_a::uuid;
  data := '{"id":"plan2","kind":"study.plan.updated","payload":{"revision":2,"courseId":"a","nextLesson":null,"dueCards":2}}'::jsonb;
  perform public.ecosystem_bridge_v1('event',install,'',repeat('a',64),data);
  if public.ecosystem_bridge_v1('event',install,'',repeat('a',64),data||'{"id":"other"}')->>'status'<>'conflict' then raise exception 'revision collision'; end if;
  perform public.ecosystem_bridge_v1('event',install,'',repeat('a',64),jsonb_set(data||'{"id":"plan1"}','{payload,revision}','1'));
  if public.ecosystem_plan_inputs_v1(owner_a::uuid)#>>'{0,payload,revision}' is distinct from '2' then raise exception 'delayed plan'; end if;
  if public.ecosystem_plan_inputs_v1(owner_b::uuid)<>'[]'::jsonb then raise exception 'plan owner'; end if;
  if has_function_privilege('authenticated','public.ecosystem_plan_inputs_v1(uuid)','execute') then raise exception 'public plan inputs'; end if;
  perform public.ecosystem_bridge_v1('event',install,'',repeat('a',64),jsonb_set(jsonb_set(data||'{"id":"clear"}','{payload,revision}','3'),'{payload,dueCards}','0'));
  perform public.ecosystem_bridge_v1('event',install,'',repeat('a',64),jsonb_set(data||'{"id":"new-review"}','{payload,revision}','4'));
  if public.ecosystem_plan_inputs_v1(owner_a::uuid)#>>'{0,reviewCycle}' is distinct from '3' then raise exception 'review cycle'; end if;
  result := public.ecosystem_bridge_v1('revoke',install,owner_a,'',null);
  if public.ecosystem_bridge_v1('binding',install,'',repeat('a',64),null) is not null then raise exception 'revoke'; end if;
  if public.ecosystem_bridge_v1('status',install,owner_a,'',null) <> '"revoked"'::jsonb then raise exception 'revocation status'; end if;
  if public.ecosystem_plan_inputs_v1(owner_a::uuid)<>'[]'::jsonb then raise exception 'revoked plan'; end if;
  if (select count(*) from ecosystem_private.events where event_id='x')<>1 then raise exception 'double count'; end if;
end $$;
reset role;
