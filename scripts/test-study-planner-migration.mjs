/** Isolated PostgreSQL/WASM migration check. Never connects to a configured DB. */
import { readFile } from "node:fs/promises";
const { PGlite } = await import(
  process.env.LIFEOS_PGLITE_MODULE || "@electric-sql/pglite"
);
const db = new PGlite();
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to authenticated;
    create table public.profiles(user_id uuid primary key references auth.users(id),status text not null);`);
  await db.exec(
    await readFile(
      new URL(
        "../supabase/migrations/20261128161436_adaptive_study_planner.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await db.exec(`insert into auth.users values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
    insert into public.profiles select id,'active' from auth.users;
    insert into public.study_planner_states select id,1,'{}',now() from auth.users;
    insert into public.study_planner_credentials(user_id,token_hash,expires_at) values('00000000-0000-0000-0000-000000000001',repeat('a',64),now()+interval '1 day');
    set role authenticated; set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
    do $$ begin
      if (select count(*) from public.study_planner_states)<>1 then raise exception 'owner leak'; end if;
      begin perform * from public.study_planner_credentials; raise exception 'token hashes exposed'; exception when insufficient_privilege then null; end;
      begin update public.study_planner_states set revision=2; raise exception 'browser write allowed'; exception when insufficient_privilege then null; end;
    end $$;
    reset role; set role anon;
    do $$ begin begin perform * from public.study_planner_states; raise exception 'anonymous read allowed'; exception when insufficient_privilege then null; end; end $$;
    reset role;
    update public.profiles set status='blocked' where user_id='00000000-0000-0000-0000-000000000001';
    update public.profiles set status='active' where user_id='00000000-0000-0000-0000-000000000001';
    do $$ begin if exists(select from public.study_planner_credentials where revoked_at is null) then raise exception 'credential revived'; end if; end $$;
    set role service_role;
    update public.study_planner_states set revision=2 where user_id='00000000-0000-0000-0000-000000000001' and revision=1;
    do $$ begin
      if (select count(*) from public.study_planner_states)<>2 then raise exception 'service role cannot read'; end if;
      if (select revision from public.study_planner_states where user_id='00000000-0000-0000-0000-000000000002')<>1 then raise exception 'other owner changed'; end if;
    end $$; reset role;`);
  console.log(
    "Study planner migration: PostgreSQL DDL, owner RLS, anonymous denial, credential secrecy, revocation and scoped CAS passed.",
  );
} finally {
  await db.close();
}
