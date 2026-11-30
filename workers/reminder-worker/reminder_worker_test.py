from __future__ import annotations
import importlib.util
import sys
import unittest
from copy import deepcopy
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "reminder_worker", Path(__file__).with_name("reminder_worker.py")
)
rw = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = rw
SPEC.loader.exec_module(rw)
NOW = datetime(2026, 5, 18, 12, tzinfo=timezone.utc)
SETTINGS = rw.Settings(
    "https://example.invalid", "synthetic-service", "synthetic-bot", 30, 20
)


class FakeDB:
    def __init__(self, count=1):
        self.rows = [
            dict(
                id=f"reminder-{i}",
                user_id=f"user-{i}",
                claim_token=f"token-{i}",
                message="private synthetic note",
                remind_at="2026-05-18T10:00:00Z",
                status="processing",
                metadata_json={},
                delivery_attempts=0,
            )
            for i in range(count)
        ]
        self.profiles = {
            r["user_id"]: dict(
                user_id=r["user_id"],
                telegram_user_id=str(i + 100),
                timezone="UTC",
                status="active",
            )
            for i, r in enumerate(self.rows)
        }
        self.claimed_ids = set()
        self.fail_prepare = False
        self.fail_begin = False
        self.fail_finish = False
        self.deferrals = []
        self.transitions = []

    def recover_deliveries(self, kind):
        return {"stale": 0}

    def claim_due_reminders(self, before, limit):
        rows = [
            deepcopy(r)
            for r in self.rows
            if r["status"] == "processing" and r["id"] not in self.claimed_ids
        ][:limit]
        self.claimed_ids.update(r["id"] for r in rows)
        return rows

    def resolve_reminder_recipient(self, row):
        return self.profiles.get(row["user_id"])

    def fetch_reminder_context(self, row):
        if self.fail_prepare:
            raise RuntimeError("private content Bearer credential")
        return {}

    def begin_delivery(self, kind, row):
        if self.fail_begin:
            raise OSError("sensitive DB error")
        actual = next(r for r in self.rows if r["id"] == row["id"])
        if (
            actual["status"] != "processing"
            or actual["claim_token"] != row["claim_token"]
        ):
            return None
        profile = self.profiles.get(row["user_id"])
        if not profile:
            return None
        actual["status"] = "sending"
        actual["delivery_attempts"] += 1
        return profile["telegram_user_id"]

    def finish_delivery(
        self,
        kind,
        row,
        outcome,
        reason="none",
        message_id=None,
        retry_after_seconds=None,
    ):
        self.transitions.append(
            (row["id"], outcome, reason, message_id, retry_after_seconds)
        )
        if self.fail_finish:
            raise OSError("private message in raw DB error")
        actual = next(r for r in self.rows if r["id"] == row["id"])
        if actual["claim_token"] != row["claim_token"] or actual["status"] not in (
            "processing",
            "sending",
        ):
            return False
        actual["status"] = {"retry": "pending", "permanent": "failed"}.get(
            outcome, outcome
        )
        return True

    def defer_reminder_delivery(self, row, not_before):
        self.deferrals.append((row["id"], not_before))
        self.rows[0]["status"] = "pending"
        return True


class Telegram:
    def __init__(self, error=None):
        self.calls = []
        self.error = error

    def send_message(self, chat, text):
        self.calls.append((chat, text))
        if self.error:
            raise self.error
        return 42


class ReminderWorkerTest(unittest.TestCase):
    def test_success_uses_owner_ack_and_idempotent_poll(self):
        db = FakeDB(2)
        telegram = Telegram()
        summary = rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(summary.sent, 2)
        self.assertEqual([c[0] for c in telegram.calls], ["100", "101"])
        self.assertTrue(all(t[1] == "sent" and t[3] == 42 for t in db.transitions))
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(len(telegram.calls), 2)

    def test_inactive_owner_is_cancelled_without_request(self):
        db = FakeDB()
        db.profiles = {}
        telegram = Telegram()
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(telegram.calls, [])
        self.assertEqual(db.rows[0]["status"], "cancelled")

    def test_preparation_failure_is_retry_without_sending(self):
        db = FakeDB()
        db.fail_prepare = True
        telegram = Telegram()
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(telegram.calls, [])
        self.assertEqual(db.rows[0]["status"], "pending")
        self.assertEqual(db.rows[0]["delivery_attempts"], 0)

    def test_begin_database_response_loss_never_sends_or_resets_claim(self):
        db = FakeDB()
        db.fail_begin = True
        telegram = Telegram()
        summary = rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(telegram.calls, [])
        self.assertEqual(db.transitions, [])
        self.assertEqual(summary.mark_failed, 1)

    def test_cancelled_claim_cannot_send(self):
        db = FakeDB()
        telegram = Telegram()
        original = db.fetch_reminder_context

        def cancel(row):
            db.rows[0]["status"] = "cancelled"
            return original(row)

        db.fetch_reminder_context = cancel
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(telegram.calls, [])

    def test_profile_revoked_during_preparation_cannot_send(self):
        db = FakeDB()
        telegram = Telegram()

        def block(row):
            db.profiles = {}
            return {}

        db.fetch_reminder_context = block
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(telegram.calls, [])

    def test_old_claim_token_is_fenced_before_send(self):
        db = FakeDB()
        telegram = Telegram()

        def supersede(row):
            db.rows[0]["claim_token"] = "new-token"
            return {}

        db.fetch_reminder_context = supersede
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(telegram.calls, [])

    def test_explicit_transient_and_permanent_rejections(self):
        for outcome, expected in [("retry", "pending"), ("permanent", "failed")]:
            with self.subTest(outcome=outcome):
                db = FakeDB()
                telegram = Telegram(
                    rw.TelegramDeliveryError(outcome, "telegram_rejected", 120)
                )
                rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
                self.assertEqual(db.rows[0]["status"], expected)
                self.assertEqual(db.transitions[0][4], 120)

    def test_timeout_unknown_never_blindly_resends(self):
        db = FakeDB()
        telegram = Telegram(
            rw.TelegramDeliveryError("unknown", "telegram_transport_unknown")
        )
        summary = rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(summary.unknown, 1)
        self.assertEqual(db.rows[0]["status"], "unknown")
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(len(telegram.calls), 1)

    def test_ack_then_database_failure_never_releases_or_retries(self):
        db = FakeDB()
        db.fail_finish = True
        telegram = Telegram()
        summary = rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(summary.sent, 1)
        self.assertEqual(summary.mark_failed, 1)
        self.assertEqual(db.rows[0]["status"], "sending")
        self.assertEqual([t[1] for t in db.transitions], ["sent"])
        rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(len(telegram.calls), 1)

    def test_one_failure_does_not_block_other_recipient(self):
        db = FakeDB(2)
        telegram = Telegram()
        original = telegram.send_message

        def send(chat, text):
            if chat == "100":
                raise TimeoutError("sensitive payload")
            return original(chat, text)

        telegram.send_message = send
        result = rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(result.sent, 1)
        self.assertEqual(db.rows[0]["status"], "unknown")
        self.assertEqual(db.rows[1]["status"], "sent")

    def test_claim_database_outage_does_not_send(self):
        db = FakeDB()
        telegram = Telegram()
        db.claim_due_reminders = lambda *args: (_ for _ in ()).throw(OSError("lost"))
        with self.assertRaises(OSError):
            rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertEqual(telegram.calls, [])

    def test_logs_contain_no_content_credentials_or_raw_exception(self):
        db = FakeDB()
        db.fail_finish = True
        telegram = Telegram(TimeoutError("Bearer secret medical-content"))
        with self.assertLogs(level="INFO") as logs:
            rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        text = "\n".join(logs.output)
        for sensitive in [
            "private synthetic note",
            "Bearer",
            "secret",
            "medical-content",
            "raw DB error",
        ]:
            self.assertNotIn(sensitive, text)
        self.assertIn("unknown", text)
        self.assertIn("duration_ms", text)

    def test_context_queries_scope_owner_and_do_not_leak_foreign_records(self):
        client = rw.SupabaseRestClient("https://invalid", "synthetic")
        calls = []
        client.request = (
            lambda method, table, query=None, body=None, prefer=None: calls.append(
                query
            )
            or []
        )
        client.fetch_reminder_context(
            dict(
                id="x", user_id="a", life_entity_id="foreign", source_event_id="foreign"
            )
        )
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(c["user_id"] == "eq.a" for c in calls))

    def test_recipient_profile_query_is_active_and_owner_scoped(self):
        client = rw.SupabaseRestClient("https://invalid", "synthetic")
        calls = []
        client.request = (
            lambda method, table, query=None, body=None, prefer=None: calls.append(
                query
            )
            or []
        )
        client.resolve_reminder_recipient({"user_id": "a"})
        self.assertEqual(calls[0]["status"], "eq.active")
        self.assertEqual(calls[0]["user_id"], "eq.a")
        self.assertIn("timezone", calls[0]["select"])

    def test_distinct_recipient_timezones_and_event_time_in_message(self):
        for zone, expected in [
            ("Asia/Almaty", "15:00"),
            ("Asia/Qyzylorda", "15:00"),
            ("Europe/London", "11:00"),
            ("America/New_York", "06:00"),
        ]:
            db = FakeDB()
            db.profiles["user-0"]["timezone"] = zone
            telegram = Telegram()
            rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
            self.assertIn(expected, telegram.calls[0][1])
            self.assertIn(zone, telegram.calls[0][1])

    def test_quiet_hours_use_recipient_not_global_timezone(self):
        db = FakeDB()
        db.rows[0]["remind_at"] = "2026-05-19T12:00:00Z"
        db.profiles["user-0"]["timezone"] = "Asia/Almaty"
        telegram = Telegram()
        instant = datetime(2026, 5, 18, 19, tzinfo=timezone.utc)
        result = rw.process_due_reminders(SETTINGS, db, telegram, now=instant)
        self.assertEqual(result.deferred, 1)
        self.assertEqual(telegram.calls, [])
        self.assertEqual(db.deferrals[0][1], "2026-05-19T03:00:00Z")
        self.assertEqual(db.rows[0]["remind_at"], "2026-05-19T12:00:00Z")

    def test_priority_exceptions_are_preserved(self):
        instant = datetime(2026, 5, 18, 23, tzinfo=timezone.utc)
        for metadata in [
            {"notification_kind": "instant_academic"},
            {"reminder_mode": "war"},
            {"reminder_mode": "duolingo"},
        ]:
            db = FakeDB()
            db.rows[0]["metadata_json"] = {
                **metadata,
                "event_at": "2026-05-20T12:00:00Z",
            }
            telegram = Telegram()
            rw.process_due_reminders(SETTINGS, db, telegram, now=instant)
            self.assertEqual(len(telegram.calls), 1)

    def test_near_event_never_postponed_and_morning_deadline_capped(self):
        setting = rw.replace(SETTINGS, local_timezone="Europe/London")
        now = datetime(2026, 5, 18, 23, tzinfo=timezone.utc)
        self.assertIsNone(
            rw.quiet_hour_deferral({"remind_at": "2026-05-18T23:30:00Z"}, setting, now)
        )
        self.assertEqual(
            rw.quiet_hour_deferral({"remind_at": "2026-05-19T06:30:00Z"}, setting, now),
            "2026-05-19T05:30:00Z",
        )

    def test_preparation_crossing_quiet_boundary_defers_before_send(self):
        db = FakeDB()
        db.rows[0]["metadata_json"] = {"event_at": "2026-05-20T12:00:00Z"}

        class Clock(datetime):
            value = datetime(2026, 5, 18, 22, 59, tzinfo=timezone.utc)

            @classmethod
            def now(cls, tz=None):
                return cls.value

        def prepare(row):
            Clock.value = datetime(2026, 5, 18, 23, 1, tzinfo=timezone.utc)
            return {}

        db.fetch_reminder_context = prepare
        telegram = Telegram()
        with patch.object(rw, "datetime", Clock):
            summary = rw.process_due_reminders(SETTINGS, db, telegram)
        self.assertEqual(telegram.calls, [])
        self.assertEqual(summary.deferred, 1)

    def test_invalid_profile_timezone_path_falls_back_to_utc(self):
        for zone in ["/etc/passwd", "../invalid", "Not/AZone"]:
            db = FakeDB()
            db.profiles["user-0"]["timezone"] = zone
            telegram = Telegram()
            rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
            self.assertIn("10:00 (UTC)", telegram.calls[0][1])

    def test_assignment_format_keeps_original_event_and_grade(self):
        reminder = {
            "message": "Lab 1",
            "remind_at": "2029-12-31T22:00:00Z",
            "metadata_json": {
                "notification_kind": "academic_assignment_deadline",
                "course_title": "Algorithms",
                "event_at": "2030-01-01T00:00:00Z",
                "grade_info": {"score": 8.0, "max_score": 10.0},
            },
        }
        text = rw.format_telegram_message(reminder, {}, "Asia/Qyzylorda")
        self.assertIn("Сдать до 2030-01-01 05:00 (Asia/Qyzylorda)", text)
        self.assertIn("8/10 (80%)", text)

    def test_instant_academic_body_unchanged(self):
        message = "Оценка по «Алгоритмы»: Задание 1 — 0/10"
        self.assertEqual(
            rw.format_telegram_message(
                {
                    "message": message,
                    "metadata_json": {"notification_kind": "instant_academic"},
                },
                {},
            ),
            message,
        )


class AcademicReminderWorkerTest(unittest.TestCase):
    def fixture(self):
        db = FakeDB()
        db.rows[0]["message"] = "📚 Synthetic class\nНачало: 10:00 (Asia/Almaty)\nАудитория: C1.3.319\nКарта: https://yuujiso.github.io/aitumap/"
        db.rows[0]["metadata_json"] = {"academic_concierge_kind": "class", "academic_room": "C1.3.319", "academic_title": "Synthetic class", "academic_start": "2026-05-18T05:00:00Z"}
        return db

    def test_master_flag_defaults_off_and_cancels_bound_jobs_without_planning(self):
        db = self.fixture(); telegram = Telegram()
        with patch.object(rw, "plan_notifications") as plan:
            summary = rw.process_due_reminders(SETTINGS, db, telegram, now=NOW)
        self.assertFalse(SETTINGS.academic_notifications_enabled)
        plan.assert_not_called(); self.assertEqual(summary.sent, 0); self.assertEqual(telegram.calls, [])
        self.assertEqual(db.transitions[0][1:3], ("cancelled", "academic_operator_disabled"))

    def test_verified_cached_room_uses_one_photo_under_existing_receipt(self):
        db = self.fixture()
        class PhotoTelegram(Telegram):
            def __init__(self): super().__init__(); self.photos = []
            def send_photo_upload(self, chat, url, caption): self.photos.append((chat, url, caption)); return 84
        telegram = PhotoTelegram()
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}), patch.object(rw, "room_photo_asset", return_value={"filename":"C1.3.319.png","bytes":b"\x89PNG\r\n\x1a\nsynthetic"}):
            result = rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(result.sent, 1); self.assertEqual(telegram.calls, []); self.assertEqual(len(telegram.photos), 1)
        self.assertIn("10:00 (Asia/Almaty)", telegram.photos[0][2]); self.assertIn("C1.3.319", telegram.photos[0][2])
        self.assertEqual(db.transitions[0][1:4], ("sent", "none", 84))

    def test_missing_cache_sends_only_text_and_interactive_fallback(self):
        db = self.fixture(); telegram = Telegram()
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}):
            result = rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(result.sent, 1); self.assertEqual(len(telegram.calls), 1)
        self.assertIn("https://yuujiso.github.io/aitumap/", telegram.calls[0][1])

    def test_photo_timeout_is_unknown_and_never_falls_back_or_repeats(self):
        db = self.fixture()
        class PhotoTelegram(Telegram):
            def __init__(self): super().__init__(); self.photos = []
            def send_photo_upload(self, chat, url, caption):
                self.photos.append((chat, url)); raise rw.TelegramDeliveryError("unknown", "telegram_transport_unknown")
        telegram = PhotoTelegram(); enabled = replace(SETTINGS, academic_notifications_enabled=True)
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}), patch.object(rw, "room_photo_asset", return_value={"filename":"C1.3.319.png","bytes":b"\x89PNG\r\n\x1a\nsynthetic"}):
            first = rw.process_due_reminders(enabled, db, telegram, now=NOW)
            rw.process_due_reminders(enabled, db, telegram, now=NOW)
        self.assertEqual(first.unknown, 1); self.assertEqual(len(telegram.photos), 1); self.assertEqual(telegram.calls, [])
        self.assertEqual(db.rows[0]["status"], "unknown")

    def test_revocation_during_photo_preparation_is_fenced_before_send(self):
        db = self.fixture(); telegram = Telegram()
        telegram.send_photo_upload = lambda *args: self.fail("revoked preparation sent photo")
        def revoked(*args): db.rows[0]["status"] = "cancelled"; return {"filename":"C1.3.319.png","bytes":b"\x89PNG\r\n\x1a\nsynthetic"}
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}), patch.object(rw, "room_photo_asset", side_effect=revoked):
            result = rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(result.sent, 0); self.assertEqual(telegram.calls, [])

    def test_academic_planning_failure_preserves_ordinary_manual_reminders(self):
        db = FakeDB(); telegram = Telegram()
        with patch.object(rw, "plan_notifications", side_effect=RuntimeError("raw private failure")):
            result = rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(result.academic_planning_failed, 1); self.assertEqual(result.sent, 1)

    def test_personal_event_clock_is_not_rewritten_using_travel_profile(self):
        db = self.fixture(); db.profiles["user-0"]["timezone"] = "Asia/Tokyo"
        db.rows[0]["message"] = "Личный экзамен: 16:00 (Asia/Almaty)\nМесто: Synthetic location"
        db.rows[0]["metadata_json"]["academic_concierge_kind"] = "personal_exam"
        telegram = Telegram()
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}):
            rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertIn("16:00 (Asia/Almaty)", telegram.calls[0][1]); self.assertNotIn("Asia/Tokyo", telegram.calls[0][1])

    def test_morning_album_preserves_all_exams_and_one_delivery_receipt(self):
        db = self.fixture()
        db.rows[0]["message"] = "Сегодня экзамены:\n10:00 Synthetic Networks — C1.3.323K\n14:00 Synthetic Systems — C1.2.233L\n16:00 Экзамен по вождению — Synthetic address, 8"
        db.rows[0]["metadata_json"].update(academic_mode="morning", academic_exams=[
            {"kind": "university_exam", "title": "Synthetic Networks", "room": "C1.3.323K", "location": "AITU, C1.3.323K"},
            {"kind": "university_exam", "title": "Synthetic Systems", "room": "C1.2.233L", "location": "AITU, C1.2.233L"},
            {"kind": "personal_exam", "title": "Экзамен по вождению", "room": None, "location": "Synthetic address, 8"}])
        class AlbumTelegram(Telegram):
            def __init__(self): super().__init__(); self.albums = []
            def send_photo_upload(self, *args): raise AssertionError("album sent separately")
            def send_media_group_upload(self, chat, urls, caption): self.albums.append((chat, urls, caption)); return 84
        telegram = AlbumTelegram()
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}):
            result = rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(result.sent, 1); self.assertEqual(telegram.calls, []); self.assertEqual(len(telegram.albums), 1)
        _, urls, caption = telegram.albums[0]
        self.assertEqual([asset["filename"] for asset in urls], ["C1.3.323K.png", "C1.2.233L.png"])
        self.assertIn(db.rows[0]["message"], caption); self.assertIn("query=Synthetic%20address%2C%208", caption)
        self.assertEqual(db.transitions[0][1:4], ("sent", "none", 84))

    def test_hour_photo_keeps_friendly_saved_text_and_full_suffix(self):
        db = self.fixture()
        message = "Через час, в 10:00, у тебя файнал по Synthetic Systems в C1.2.233L. Удачи тебе!"
        db.rows[0]["message"] = message
        db.rows[0]["metadata_json"].update(academic_mode="hour", academic_exams=[{"kind": "university_exam", "room": "C1.2.233L", "location": "AITU, C1.2.233L"}])
        class PhotoTelegram(Telegram):
            def __init__(self): super().__init__(); self.photos = []
            def send_photo_upload(self, chat, url, caption): self.photos.append((url, caption)); return 84
        telegram = PhotoTelegram()
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}):
            rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(len(telegram.photos), 1); self.assertEqual(telegram.photos[0][0]["filename"], "C1.2.233L.png")
        self.assertIn(message, telegram.photos[0][1])

    def test_missing_full_suffix_room_never_attaches_its_alias(self):
        db = self.fixture(); telegram = Telegram()
        telegram.send_photo_upload = lambda *args: self.fail("319P substituted for319")
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}):
            rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(len(telegram.calls), 1); self.assertIn("C1.3.319", telegram.calls[0][1])

    def test_oversized_photo_caption_keeps_complete_text_without_partial_sends(self):
        db = self.fixture()
        db.rows[0]["message"] = "Все экзамены и подробности: " + "x" * 1100
        db.rows[0]["metadata_json"].update(academic_exams=[{"kind": "university_exam", "room": "C1.3.323K", "location": "AITU, C1.3.323K"}])
        telegram = Telegram(); telegram.send_photo_upload = lambda *args: self.fail("oversized caption sent")
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}):
            rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual(len(telegram.calls), 1); self.assertIn(db.rows[0]["message"], telegram.calls[0][1])

    def test_album_timeout_never_falls_back_to_a_second_send(self):
        db = self.fixture()
        db.rows[0]["metadata_json"].update(academic_mode="morning", academic_exams=[{"kind": "university_exam", "room": room, "location": "AITU, " + room} for room in ["C1.3.323K", "C1.2.233L"]])
        class AlbumTelegram(Telegram):
            def __init__(self): super().__init__(); self.albums = 0
            def send_photo_upload(self, *args): raise AssertionError("album split")
            def send_media_group_upload(self, *args):
                self.albums += 1
                raise rw.TelegramDeliveryError("unknown", "telegram_transport_unknown")
        telegram = AlbumTelegram()
        with patch.object(rw, "plan_notifications", return_value={"queued": 0, "cancelled": 0, "failed": 0}):
            result = rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
            rw.process_due_reminders(replace(SETTINGS, academic_notifications_enabled=True), db, telegram, now=NOW)
        self.assertEqual((result.unknown, telegram.albums), (1, 1)); self.assertEqual(telegram.calls, [])


if __name__ == "__main__":
    unittest.main()
