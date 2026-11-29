"""Capture only grades displayed by Moodle's own student overview."""
from __future__ import annotations

import json
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from common.lifeos_sync import SyncError


def display_grade(text):
    value = str(text).strip()
    if not re.fullmatch(r"\d{1,5}(?:[.,]\d{1,6})?", value):
        return None
    return float(value.replace(",", "."))


def html_overview(soup, user_id, site):
    tables = soup.select("table#overview-grade")
    if len(tables) != 1 or not user_id:
        raise SyncError("Owner grade overview unavailable")
    entries = {}
    for row in tables[0].select("tr"):
        cells = row.find_all(["th", "td"], recursive=False)
        if len(cells) < 2 or cells[1].name != "td":
            continue
        link = cells[0].select_one("a[href]")
        if not link:
            continue
        url = urlsplit(link["href"])
        if url.netloc and (url.scheme != "https" or url.netloc != site):
            continue
        query = parse_qs(url.query)
        if url.path == "/grade/report/user/index.php":
            learner = query.get("userid")
        elif url.path == "/course/user.php" and query.get("mode") == ["grade"]:
            learner = query.get("user")
        else:
            continue
        ids = query.get("id", [])
        if len(ids) != 1 or not re.fullmatch(r"[1-9]\d{0,15}", ids[0]) or learner != [str(user_id)]:
            continue
        if ids[0] in entries:
            raise SyncError("Duplicate overview course")
        hidden = any(e.has_attr("hidden") or e.get("aria-hidden") == "true" or
                     re.search(r"display\s*:\s*none|visibility\s*:\s*hidden", e.get("style", ""), re.I) or
                     bool(set(e.get("class", [])) & {"hidden", "dimmed", "gradehidden"})
                     for e in (row, cells[1], *cells[1].find_all()))
        entries[ids[0]] = None if hidden else display_grade(cells[1].get_text(" ", strip=True))
    return entries


def ws_overview(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("grades"), list) or payload.get("warnings"):
        raise SyncError("Incomplete Moodle overview response")
    entries = {}
    for row in payload["grades"]:
        cid = str(row.get("courseid")) if isinstance(row, dict) else ""
        if not re.fullmatch(r"[1-9]\d{0,15}", cid) or cid in entries:
            raise SyncError("Invalid overview course")
        entries[cid] = display_grade(row.get("grade"))
    return entries


def overview_owner():
    grant_file = Path(os.environ.get("LIFEOS_AGATA_GRANT_FILE", Path.home() / ".config/lifeos/agata/active-grant.json"))
    try:
        grant = json.loads(grant_file.read_text("utf8"))
        if ("course_reports" in grant["scopes"] and
                datetime.fromisoformat(grant["expiresAt"].replace("Z", "+00:00")) > datetime.now(timezone.utc)):
            return grant["userId"]
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def save_overview(owner, grades):
    if not owner or owner != overview_owner():
        raise SyncError("Overview owner grant unavailable")
    if len(grades) > 1000:
        raise SyncError("Oversized overview")
    folder = Path.home() / ".local/state/lifeos-course-reports"
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    stamp = datetime.now(timezone.utc).isoformat()
    payload = {"version": 1, "source": "moodle_grade_overview", "owner": owner, "observedAt": stamp, "grades": grades}
    with tempfile.NamedTemporaryFile("w", encoding="utf8", dir=folder, delete=False) as output:
        name = Path(output.name)
        try:
            json.dump(payload, output, allow_nan=False)
            output.flush()
            os.fsync(output.fileno())
        except BaseException:
            output.close()
            name.unlink(missing_ok=True)
            raise
    try:
        os.replace(name, folder / "grade-overview.json")
    finally:
        name.unlink(missing_ok=True)
