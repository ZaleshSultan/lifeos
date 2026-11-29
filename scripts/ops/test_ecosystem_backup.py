import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from ecosystem_backup import FUNCTIONS, MIGRATION, TABLES, archive_evidence
from lifeos_backup import predeploy
from ops_common import OpsError


def listing():
    objects = ["SCHEMA - ecosystem_private", *("FUNCTION public " + f for f in FUNCTIONS)]
    for table in TABLES:
        objects += [f"TABLE ecosystem_private {table}", f"TABLE DATA ecosystem_private {table}"]
    return "\n".join(f"{i}; 123 456 {obj} db_owner" for i, obj in enumerate(objects, 1))


def copy(schema_table, columns, rows):
    return f"COPY {schema_table} ({columns}) FROM stdin;\n" + "".join(row + "\n" for row in rows) + "\\.\n"


class EcosystemArchiveTests(unittest.TestCase):
    def test_before_migration_and_installed_empty(self):
        self.assertEqual(archive_evidence("", copy("supabase_migrations.schema_migrations", "version", ["123"])),
                         {"installed": False})
        sql = copy("ecosystem_private.links", "installation", []) + copy("ecosystem_private.events", "event_id", [])
        result = archive_evidence(listing(), sql)
        self.assertTrue(result["installed"])
        self.assertEqual((result["links"], result["events"]), (0, 0))

    def test_missing_migrated_schema_partial_copy_and_missing_routine(self):
        ledger = copy("supabase_migrations.schema_migrations", "version", [MIGRATION])
        links = copy("ecosystem_private.links", "installation", [])
        events = copy("ecosystem_private.events", "event_id", [])
        for toc, sql in [("", ledger), (listing(), links), (listing().replace(FUNCTIONS[1], "different"), links+events)]:
            with self.subTest(toc=toc, sql=sql), self.assertRaisesRegex(OpsError, "archive_incomplete"):
                archive_evidence(toc, sql)

    def test_aggregate_detects_changed_key_or_receipt_with_same_counts(self):
        def evidence(links, events):
            sql = copy("ecosystem_private.links", "installation, token_hash", links)
            sql += copy("ecosystem_private.events", "event_id, received_at, event", events)
            return archive_evidence(listing(), sql)
        links = ["a\tsynthetic", "b\t\\N"]
        event = 'one\t2026-11-29 12:00:00+00\t{"receipt":1}'
        base = evidence(links, [event])
        self.assertEqual(base, evidence(list(reversed(links)), [event.replace("12:00:00+00","17:00:00+05")]))
        self.assertNotEqual(base, evidence(["a\t\\N", links[1]], [event]))
        self.assertNotEqual(base, evidence(links, [event.replace('"receipt":1','"receipt":2')]))
        self.assertEqual(set(base), {"installed", "links", "events", "content_sha256"})

    def test_exact_release_manifest_matches_drill_on_both_sides_of_migration(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "named.manifest.json"
            now = datetime.now(timezone.utc).isoformat()
            expected = "a" * 64
            target.write_text(json.dumps({"cipher_sha256": expected, "migration_count": 45}))
            config = {"state_dir": tmp}
            for installed in (False, True):
                verified = {"created_at_utc": now, "cipher_sha256": expected, "ecosystem": {"installed": installed}}
                drill = {"success": True, "finished_at_utc": now, "migration_count": 45,
                         "ecosystem_privileges_verified": installed}
                current = {"ecosystem_schema": installed, "migration_count": 45}
                with self.subTest(installed=installed), patch("lifeos_backup.Management"), \
                        patch("lifeos_backup.source_preflight", return_value=current), \
                        patch("lifeos_backup.verify_backup", return_value=verified) as check:
                    marker = root / "last-restore-success.json"
                    marker.write_text(json.dumps({**drill, "source_backup_sha256": "b"*64}))
                    with self.assertRaisesRegex(OpsError, "exact_manifest_restore_required"):
                        predeploy(config, target)
                    marker.write_text(json.dumps({**drill, "source_backup_sha256": expected}))
                    self.assertEqual(predeploy(config, target)["source_backup_sha256"], expected)
                    check.assert_called_with(config, target)
