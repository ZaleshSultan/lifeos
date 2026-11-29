-- Preparation is separate from LMS submission and from observed study sessions.
-- All writes go through the authenticated LifeOS backend with revision checks.
create table public.study_planner_states (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision integer not null check (revision > 0),
  state jsonb not null check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 1048576),
  updated_at timestamptz not null default now()
);
alter table public.study_planner_states enable row level security;
revoke all on public.study_planner_states from public, anon, authenticated;
grant select on public.study_planner_states to authenticated;
grant all on public.study_planner_states to service_role;
create policy study_planner_owner_read on public.study_planner_states
  for select to authenticated using ((select auth.uid()) = user_id);

-- Only a hash of a random dedicated read token is stored; issue replaces/revokes
-- the previous credential. Never expose this table to browser auth roles.
create table public.study_planner_credentials (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  scope text not null default 'study_plan:read' check (scope = 'study_plan:read'),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.study_planner_credentials enable row level security;
revoke all on public.study_planner_credentials from public, anon, authenticated;
grant all on public.study_planner_credentials to service_role;

-- Blocking an owner must not revive an old integration token on reapproval.
create function public.revoke_inactive_study_planner_credential()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.status is distinct from old.status and new.status <> 'active' then
    update public.study_planner_credentials set revoked_at = now()
      where user_id = new.user_id and revoked_at is null;
  end if;
  return new;
end;
$$;
revoke all on function public.revoke_inactive_study_planner_credential() from public, anon, authenticated;
grant execute on function public.revoke_inactive_study_planner_credential() to service_role;
create trigger revoke_inactive_study_planner_credential
  after update of status on public.profiles
  for each row execute function public.revoke_inactive_study_planner_credential();
