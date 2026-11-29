-- Run as a LifeOS administrator in the same database as public.profiles.
begin;
create schema if not exists ecosystem_private;
revoke all on schema ecosystem_private from public, anon, authenticated;
grant usage on schema ecosystem_private to service_role;
create table if not exists ecosystem_private.links (
  installation uuid primary key,
  owner_id uuid not null references public.profiles(user_id) on delete cascade,
  receiver uuid not null unique default gen_random_uuid(),
  token_hash text check(token_hash is null or token_hash ~ '^[a-f0-9]{64}$')
);
create table if not exists ecosystem_private.events (
  receiver uuid references ecosystem_private.links(receiver) on delete cascade,
  event_id text not null,
  event jsonb not null,
  received_at timestamptz not null default now(),
  primary key(receiver,event_id)
);
-- A revision identifies one immutable source snapshot. Delayed events may be stored
-- for history, while the planner reads the highest revision per linked installation.
create unique index if not exists ecosystem_snapshot_revision
on ecosystem_private.events(receiver, ((event #>> '{payload,revision}')::bigint) desc)
where event->>'kind'='study.plan.updated';

alter table ecosystem_private.links enable row level security;
alter table ecosystem_private.events enable row level security;
revoke all on all tables in schema ecosystem_private from public, anon, authenticated;
grant select,insert,update on ecosystem_private.links to service_role;
grant select,insert on ecosystem_private.events to service_role;

-- Only the trusted LifeOS server can execute this function. It supplies owner
-- from the existing active-profile boundary, never from a peer request body.
create or replace function public.ecosystem_bridge_v1(
  p_op text, p_install uuid, p_owner text, p_hash text, p_event jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  link ecosystem_private.links%rowtype;
  saved jsonb;
  inserted_count integer;
begin
  if p_op='issue' then
    insert into ecosystem_private.links(installation,owner_id,token_hash)
    values (p_install,p_owner::uuid,p_hash)
    on conflict (installation) do update set token_hash=excluded.token_hash
    where ecosystem_private.links.owner_id=excluded.owner_id
    returning * into link;
    if not found then return null; end if;
    return to_jsonb(link.receiver);
  elsif p_op='revoke' then
    update ecosystem_private.links set token_hash=null where installation=p_install and owner_id=p_owner::uuid;
    return to_jsonb(found);
  elsif p_op='status' then
    select to_jsonb(case when l.token_hash is null then 'revoked'::text else 'active'::text end) into saved
      from ecosystem_private.links l where l.installation=p_install and l.owner_id=p_owner::uuid;
    return coalesce(saved,to_jsonb('unlinked'::text));
  elsif p_op='summary' then
    select jsonb_agg(s.event order by s.received_at desc, s.event_id) into saved from (
      select e.event,e.event_id,e.received_at from ecosystem_private.events e
      join ecosystem_private.links l using(receiver)
      where l.owner_id=p_owner::uuid and l.installation=p_install order by e.received_at desc limit 30
    ) s;
    return coalesce(saved,'[]'::jsonb);
  end if;
  select l.* into link from ecosystem_private.links l join public.profiles p on l.owner_id=p.user_id
  where l.installation=p_install and l.token_hash=p_hash and p.status='active'
  for share of l,p;
  if not found then return null; end if;
  if p_op='binding' then
    return jsonb_build_object('ownerId',link.owner_id,'receiver',link.receiver);
  elsif p_op='event' then
    insert into ecosystem_private.events(receiver,event_id,event) values(link.receiver,p_event->>'id',p_event)
    on conflict do nothing;
    get diagnostics inserted_count = row_count;
    select event into saved from ecosystem_private.events where receiver=link.receiver and event_id=p_event->>'id';
    if saved is distinct from p_event then return jsonb_build_object('status','conflict'); end if;
    return jsonb_build_object('receiver',link.receiver,'status',case when inserted_count=1 then 'stored' else 'duplicate' end);
  end if;
  return null;
end $$;
revoke all on function public.ecosystem_bridge_v1(text,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.ecosystem_bridge_v1(text,uuid,text,text,jsonb) to service_role;
create or replace function public.ecosystem_plan_inputs_v1(p_owner uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('receiver', l.receiver, 'payload', s.event->'payload',
    -- A lesson change does not create another pending review. A zero-card
    -- revision separates successive review cycles even if the counts match.
    'reviewCycle', coalesce((select max((z.event #>> '{payload,revision}')::bigint)
      from ecosystem_private.events z where z.receiver=l.receiver
      and z.event->>'kind'='study.plan.updated' and z.event #>> '{payload,dueCards}'='0'), 0)) order by l.receiver),'[]'::jsonb)
  from ecosystem_private.links l join public.profiles p on p.user_id=l.owner_id
  cross join lateral (
    select e.event from ecosystem_private.events e
    where e.receiver=l.receiver and e.event->>'kind'='study.plan.updated'
    order by ((e.event #>> '{payload,revision}')::bigint) desc limit 1
  ) s where l.owner_id=p_owner and p.status='active' and l.token_hash is not null;
$$;
revoke all on function public.ecosystem_plan_inputs_v1(uuid) from public, anon, authenticated;
grant execute on function public.ecosystem_plan_inputs_v1(uuid) to service_role;
commit;
