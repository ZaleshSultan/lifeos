begin;

-- This short-lived cache and credit ledger stores only normalized public research.
-- Provider keys, private metrics, research queries and journal entries are never stored here.
create table public.creator_research_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  cache_key text not null check (cache_key ~ '^[a-f0-9]{64}$'),
  started_at timestamptz not null,
  credits integer not null check (credits >= 0),
  finished_at timestamptz,
  items jsonb check (jsonb_typeof(items) = 'array' and octet_length(items::text) <= 65536),
  primary key (user_id, request_id)
);
create index creator_research_day_idx on public.creator_research_attempts(user_id, started_at);
create index creator_research_cache_idx on public.creator_research_attempts(user_id, cache_key, started_at desc);
alter table public.creator_research_attempts enable row level security;
revoke all on public.creator_research_attempts from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.creator_research_attempts to service_role;

create function public.reserve_creator_research(
  p_user_id uuid, p_request_id uuid, p_cache_key text, p_daily_limit integer
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_now timestamptz;
  v_day timestamptz;
  v_prior public.creator_research_attempts%rowtype;
begin
  if p_user_id is null or p_request_id is null or p_cache_key is null or p_cache_key !~ '^[a-f0-9]{64}$'
      or p_daily_limit is null or p_daily_limit not between 0 and 1000 then
    raise exception 'invalid_creator_research_reservation';
  end if;
  -- Serialize reservations and settlements across bot processes for this owner.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 25122026));
  perform 1 from public.profiles where user_id = p_user_id and status = 'active' for share;
  if not found then return jsonb_build_object('state', 'inactive'); end if;
  v_now := clock_timestamp();
  v_day := date_trunc('day', v_now at time zone 'UTC') at time zone 'UTC';
  delete from public.creator_research_attempts where user_id = p_user_id and started_at < v_now - interval '2 days';
  select * into v_prior from public.creator_research_attempts
    where user_id = p_user_id and cache_key = p_cache_key order by started_at desc limit 1;
  if found then
    if v_prior.items is not null and v_prior.finished_at + interval '6 hours' > v_now then
      return jsonb_build_object('state', 'cached', 'items', v_prior.items,
        'fetchedAt', v_prior.finished_at, 'expiresAt', v_prior.finished_at + interval '6 hours');
    end if;
    -- Includes a crashed process or ambiguous provider failure. No implicit retry.
    if v_prior.items is null and (v_prior.finished_at is null or v_prior.credits > 0)
        and v_prior.started_at + interval '2 minutes' > v_now then
      return jsonb_build_object('state', 'busy');
    end if;
  end if;
  if (select coalesce(sum(credits), 0) from public.creator_research_attempts
      where user_id = p_user_id and started_at >= v_day) + 5 > p_daily_limit then
    return jsonb_build_object('state', 'limited');
  end if;
  insert into public.creator_research_attempts(user_id, request_id, cache_key, started_at, credits)
    values (p_user_id, p_request_id, p_cache_key, v_now, 5);
  return jsonb_build_object('state', 'reserved');
end;
$$;

create function public.finish_creator_research(
  p_user_id uuid, p_request_id uuid, p_credits integer, p_items jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_fetched_at timestamptz;
begin
  if p_credits < 0 or (p_items is not null and jsonb_typeof(p_items) <> 'array') then
    raise exception 'invalid_creator_research_receipt';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 25122026));
  update public.creator_research_attempts
    set finished_at = clock_timestamp(), credits = coalesce(p_credits, credits), items = p_items
    where user_id = p_user_id and request_id = p_request_id and finished_at is null
    returning finished_at into strict v_fetched_at;
  return jsonb_build_object('fetchedAt', v_fetched_at, 'expiresAt', v_fetched_at + interval '6 hours');
end;
$$;

revoke all on function public.reserve_creator_research(uuid, uuid, text, integer),
  public.finish_creator_research(uuid, uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.reserve_creator_research(uuid, uuid, text, integer),
  public.finish_creator_research(uuid, uuid, integer, jsonb) to service_role;
commit;
