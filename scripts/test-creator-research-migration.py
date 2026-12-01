"""Run on a disposable loopback PostgreSQL cluster. Requires initdb, pg_ctl and psql on PATH."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
from tempfile import TemporaryDirectory
from uuid import uuid4


ROOT = Path(__file__).resolve().parent.parent
OWNER = "00000000-0000-4000-8000-000000000001"
OTHER = "00000000-0000-4000-8000-000000000002"
MIGRATION = ROOT / "supabase/migrations/20261201170108_creator_vidiq_research.sql"


def verify(env):
    def sql(statement):
        proc = subprocess.run(
            ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1"],
            input=statement, capture_output=True, text=True, env=env,
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr)
        return proc.stdout.strip()

    def reserve(owner, cache_key, limit):
        request_id = str(uuid4())
        value = sql(f"""set role service_role;
            select reserve_creator_research('{owner}', '{request_id}', '{cache_key}', {limit});""")
        return request_id, json.loads(value)

    sql((ROOT / "scripts/ideal-human-test-fixtures/setup.sql").read_text(encoding="utf-8"))
    previous = sql("select md5(settings::text) from user_settings order by user_id;")
    sql(MIGRATION.read_text(encoding="utf-8"))
    for role in ("anon", "authenticated"):
        assert sql(f"""select has_table_privilege('{role}', 'creator_research_attempts', 'select')
            or has_table_privilege('{role}', 'creator_research_attempts', 'insert')
            or has_function_privilege('{role}', 'reserve_creator_research(uuid,uuid,text,integer)', 'execute')
            or has_function_privilege('{role}', 'finish_creator_research(uuid,uuid,integer,jsonb)', 'execute');""") == "f"
    assert sql("select relrowsecurity from pg_class where oid='creator_research_attempts'::regclass;") == "t"
    key = "a" * 64
    with ThreadPoolExecutor(max_workers=6) as pool:
        attempts = list(pool.map(lambda _: reserve(OWNER, key, 5), range(6)))
    winners = [rid for rid, result in attempts if result["state"] == "reserved"]
    assert len(winners) == 1
    assert sum(result["state"] == "busy" for _, result in attempts) == 5
    assert reserve(OWNER, "b" * 64, 5)[1]["state"] == "limited"
    sql(f"""set role service_role;
        select finish_creator_research('{OWNER}', '{winners[0]}', 5, '[{{"title":"Fixture"}}]');""")
    cached = reserve(OWNER, key, 5)[1]
    assert cached["state"] == "cached" and cached["items"] == [{"title": "Fixture"}]
    # The same query from another owner has its own cache and spending cap.
    assert reserve(OTHER, key, 5)[1]["state"] == "reserved"
    assert reserve(OTHER, "b" * 64, 5)[1]["state"] == "limited"
    sql(f"update profiles set status='blocked' where user_id='{OTHER}';")
    assert reserve(OTHER, key, 5)[1]["state"] == "inactive"
    # An expired hit needs a fresh reservation. Yesterday's spend does not consume today's limit.
    sql(f"""update creator_research_attempts set started_at=now()-interval '26 hours',
        finished_at=now()-interval '25 hours' where user_id='{OWNER}';""")
    with ThreadPoolExecutor(max_workers=5) as pool:
        different = list(pool.map(lambda char: reserve(OWNER, char * 64, 10), "abcde"))
    assert sum(result["state"] == "reserved" for _, result in different) == 2
    assert sum(result["state"] == "limited" for _, result in different) == 3
    assert previous == sql("select md5(settings::text) from user_settings order by user_id;")


def main():
    with TemporaryDirectory(prefix="lifeos-creator-") as tmp:
        root = Path(tmp)
        data = str(root / "pgdata")
        password = secrets.token_hex(32)
        pwfile = root / "init-password"
        pwfile.write_text(password, encoding="ascii")
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        env.update(PGHOST="127.0.0.1", PGPORT=str(port), PGDATABASE="postgres",
                   PGUSER="creator_test", PGPASSWORD=password, PGCLIENTENCODING="UTF8")
        subprocess.run(["initdb", "-D", data, "-U", env["PGUSER"], "-A", "scram-sha-256",
                        "--pwfile", str(pwfile), "--no-locale", "-E", "UTF8"], check=True,
                       stdout=subprocess.DEVNULL, env=env)
        pwfile.unlink()
        with (Path(data) / "postgresql.conf").open("a", encoding="utf-8") as config:
            config.write("\nunix_socket_directories = ''\n")
        subprocess.run(["pg_ctl", "-D", data, "-l", str(root / "server.log"), "-w", "start",
                        "-o", f"-h 127.0.0.1 -p {port}"], check=True, env=env)
        try:
            verify(env)
            print("PASS: PostgreSQL privileges, cache, isolation, concurrent reservations, UTC limit and existing settings")
        finally:
            subprocess.run(["pg_ctl", "-D", data, "-w", "-m", "fast", "stop"], check=True, env=env)


if __name__ == "__main__":
    main()
