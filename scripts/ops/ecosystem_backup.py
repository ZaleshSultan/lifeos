"""Evidence from the encrypted database archive and disposable restore, never individual rows."""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone

from ops_common import OpsError


MIGRATION = "20261129190000"
TABLES = ("links", "events")
FUNCTIONS = ("ecosystem_bridge_v1(text, uuid, text, text, jsonb)", "ecosystem_plan_inputs_v1(uuid)")
SCHEMA = "ecosystem_private"
LEDGER = "supabase_migrations.schema_migrations"
ABSENT = {"installed": False}


def archive_evidence(listing: str, sql: str) -> dict:
    # pg_restore --list has numeric object addresses followed by type, schema,
    # object identity and owner. Check the definition as well as its data entry.
    objects = set()
    for line in listing.splitlines():
        entry = re.match(r"^\d+;\s+\d+\s+\d+\s+(.+)\s+\S+$", line)
        if entry:
            objects.add(entry[1])
    expected = {"SCHEMA - " + SCHEMA}
    expected.update(f"{kind} {SCHEMA} {table}" for table in TABLES for kind in ("TABLE", "TABLE DATA"))
    expected.update("FUNCTION public " + name for name in FUNCTIONS)

    table = None
    columns = []
    rows = {}
    private_tables = {f"{SCHEMA}.{name}" for name in TABLES}
    migration = False
    for line in sql.split("\n"):
        match = re.fullmatch(r'COPY "?([a-z_]+)"?\."?([a-z_]+)"? \((.*?)\) FROM stdin;', line)
        if match:
            table = f"{match[1]}.{match[2]}"
            columns = [column.strip().strip('"') for column in match[3].split(",")]
            if table in private_tables:
                rows[table] = []
            continue
        if line == "\\.":
            table = None
        elif table == LEDGER:
            if line.split("\t")[columns.index("version")] == MIGRATION:
                migration = True
        elif table in rows:
            # Hash private COPY bytes only in memory. Sorting makes heap and restore
            # insertion order irrelevant. Include all columns, revoked hashes, and receipts.
            values = dict(zip(columns, line.split("\t"), strict=True))
            if "received_at" in values:
                stamp = datetime.fromisoformat(values["received_at"])
                if stamp.tzinfo is None:
                    raise OpsError("ecosystem_receipt_timestamp_invalid")
                values["received_at"] = stamp.astimezone(timezone.utc).isoformat()
            row = json.dumps(values, sort_keys=True, separators=(",", ":"))
            rows[table].append(hashlib.sha256(row.encode()).digest())
    if not (objects & expected or rows or migration):
        return ABSENT.copy()
    if not expected <= objects or set(rows) != private_tables:
        raise OpsError("ecosystem_archive_incomplete")
    result = {"installed": True}
    digest = hashlib.sha256()
    for name in TABLES:
        fingerprints = sorted(rows[f"{SCHEMA}.{name}"])
        result[name] = len(fingerprints)
        digest.update(name.encode() + len(fingerprints).to_bytes(8, "big"))
        for fingerprint in fingerprints:
            digest.update(fingerprint)
    result["content_sha256"] = digest.hexdigest()
    return result


# Read-only check against the restored catalog. Missing objects fail the command.
PRIVILEGES_SQL = """
select
 (select count(*)=2 and bool_and(relrowsecurity) from pg_class
  where oid in ('ecosystem_private.links'::regclass,'ecosystem_private.events'::regclass))
 and (select count(*)=2 and bool_and(not prosecdef) from pg_proc
  where oid in ('public.ecosystem_bridge_v1(text,uuid,text,text,jsonb)'::regprocedure,
                'public.ecosystem_plan_inputs_v1(uuid)'::regprocedure))
 and not exists (select 1 from (values ('anon'),('authenticated')) r(role)
  where has_schema_privilege(r.role,'ecosystem_private','USAGE, CREATE')
     or has_table_privilege(r.role,'ecosystem_private.links','SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
     or has_table_privilege(r.role,'ecosystem_private.events','SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
     or has_function_privilege(r.role,'public.ecosystem_bridge_v1(text,uuid,text,text,jsonb)','EXECUTE')
     or has_function_privilege(r.role,'public.ecosystem_plan_inputs_v1(uuid)','EXECUTE'))
 and not has_table_privilege('service_role','ecosystem_private.links','DELETE, TRUNCATE')
 and not has_table_privilege('service_role','ecosystem_private.events','UPDATE, DELETE, TRUNCATE')
 and has_schema_privilege('service_role','ecosystem_private','USAGE')
 and has_table_privilege('service_role','ecosystem_private.links','SELECT')
 and has_table_privilege('service_role','ecosystem_private.links','INSERT')
 and has_table_privilege('service_role','ecosystem_private.links','UPDATE')
 and has_table_privilege('service_role','ecosystem_private.events','SELECT')
 and has_table_privilege('service_role','ecosystem_private.events','INSERT')
 and has_function_privilege('service_role','public.ecosystem_bridge_v1(text,uuid,text,text,jsonb)','EXECUTE')
 and has_function_privilege('service_role','public.ecosystem_plan_inputs_v1(uuid)','EXECUTE');
"""
