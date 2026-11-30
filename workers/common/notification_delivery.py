"""Fenced PostgreSQL delivery transitions and conservative Telegram outcomes."""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
import uuid
from typing import Any


class WorkerError(RuntimeError):
    """Fixed diagnostic, safe to display without third-party response content."""


class TelegramDeliveryError(WorkerError):
    def __init__(
        self, outcome: str, reason: str, retry_after_seconds: int | None = None
    ):
        super().__init__(reason)
        self.outcome = outcome
        self.reason = reason
        self.retry_after_seconds = retry_after_seconds


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class TelegramApiClient:
    def __init__(self, bot_token: str, *, opener=None) -> None:
        self.api_url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
        self._open = opener or urllib.request.build_opener(_NoRedirect()).open

    def send_message(
        self,
        chat_id: str,
        text: str,
        reply_markup: dict | None = None,
        *,
        parse_mode: str | None = None,
    ) -> int:
        payload: dict[str, Any] = {
            "chat_id": chat_id,
            "text": text,
            "disable_web_page_preview": True,
        }
        if parse_mode is not None:
            payload["parse_mode"] = parse_mode
        if reply_markup is not None:
            payload["reply_markup"] = reply_markup
        return self._send_payload(self.api_url, payload)

    def send_photo(self, chat_id: str, photo_url: str, caption: str) -> int:
        # Only reviewed public campus PNGs; never a user-controlled image URL.
        self._validate_photo(photo_url, caption)
        return self._send_payload(
            self.api_url.rsplit("/", 1)[0] + "/sendPhoto",
            {"chat_id": chat_id, "photo": photo_url, "caption": caption},
        )

    @staticmethod
    def _validate_photo(photo_url: str, caption: str) -> None:
        if not isinstance(photo_url, str) or re.fullmatch(
            r"https://lifeos\.zalewko\.me/tma/campus-maps/028869ba9f6b03627d7bef64511491101adf2ace/C1\.[123]\.[123][0-9]{2}[KLP]?\.png",
            photo_url,
        ) is None or not isinstance(caption, str) or len(caption.encode("utf-16-le")) > 2048:
            raise WorkerError("academic_photo_invalid")

    def send_media_group(self, chat_id: str, photo_urls: list[str], caption: str) -> int:
        """One album request shares one durable delivery attempt and receipt."""
        if not isinstance(photo_urls, list) or not 2 <= len(photo_urls) <= 10:
            raise WorkerError("academic_media_invalid")
        for url in photo_urls:
            self._validate_photo(url, caption)
        media = [{"type": "photo", "media": url} for url in photo_urls]
        media[0]["caption"] = caption
        return self._send_payload(
            self.api_url.rsplit("/", 1)[0] + "/sendMediaGroup",
            {"chat_id": chat_id, "media": media},
            media_count=len(media),
        )

    def send_photo_upload(self, chat_id: str, asset: dict, caption: str) -> int:
        body, content_type = self._multipart_photo({"chat_id": str(chat_id), "caption": caption}, [("photo", asset)])
        return self._send_payload(self.api_url.rsplit("/", 1)[0] + "/sendPhoto", {}, raw_body=body, content_type=content_type)

    def send_media_group_upload(self, chat_id: str, assets: list[dict], caption: str) -> int:
        if not isinstance(assets, list) or not 2 <= len(assets) <= 10:
            raise WorkerError("academic_media_invalid")
        media = [{"type": "photo", "media": f"attach://room{index}"} for index in range(len(assets))]
        media[0]["caption"] = caption
        body, content_type = self._multipart_photo({"chat_id": str(chat_id), "media": json.dumps(media)}, [(f"room{index}", asset) for index, asset in enumerate(assets)], caption=caption)
        return self._send_payload(self.api_url.rsplit("/", 1)[0] + "/sendMediaGroup", {}, media_count=len(assets), raw_body=body, content_type=content_type)

    @staticmethod
    def _multipart_photo(fields: dict[str, str], files: list[tuple[str, dict]], *, caption: str | None = None) -> tuple[bytes, str]:
        caption = fields.get("caption") if caption is None else caption
        if not isinstance(caption, str) or len(caption.encode("utf-16-le")) > 2048 or not 1 <= len(files) <= 10:
            raise WorkerError("academic_photo_invalid")
        for name, asset in files:
            if (re.fullmatch(r"[a-z0-9]+", name) is None or not isinstance(asset, dict)
                    or not isinstance(asset.get("filename"), str)
                    or re.fullmatch(r"C1\.[123]\.[123][0-9]{2}[KLP]?\.png", asset["filename"]) is None
                    or not isinstance(asset.get("bytes"), bytes)
                    or not 8 <= len(asset["bytes"]) <= 2 * 1024 * 1024
                    or not asset["bytes"].startswith(b"\x89PNG\r\n\x1a\n")):
                raise WorkerError("academic_photo_invalid")
        if sum(len(asset["bytes"]) for _, asset in files) > 20 * 1024 * 1024:
            raise WorkerError("academic_media_invalid")
        boundary = "lifeos" + uuid.uuid4().hex
        parts = []
        for name, value in fields.items():
            parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n').encode())
        for name, asset in files:
            parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{asset["filename"]}"\r\nContent-Type: image/png\r\n\r\n').encode())
            parts.extend([asset["bytes"], b"\r\n"])
        parts.append(f"--{boundary}--\r\n".encode())
        body = b"".join(parts)
        if len(body) > 20 * 1024 * 1024:
            raise WorkerError("academic_media_invalid")
        return body, "multipart/form-data; boundary=" + boundary

    def _send_payload(self, api_url: str, payload: dict[str, Any], *, media_count: int | None = None, raw_body: bytes | None = None, content_type: str = "application/json") -> int:
        request = urllib.request.Request(
            api_url,
            data=json.dumps(payload).encode() if raw_body is None else raw_body,
            headers={"content-type": content_type},
            method="POST",
        )
        try:
            with self._open(request, timeout=30) as response:
                result = json.loads(response.read(65537).decode())
        except urllib.error.HTTPError as exc:
            # Only an explicit Bot API rejection establishes that no message was sent.
            try:
                result = json.loads(exc.read(65537).decode())
            except Exception:
                raise TelegramDeliveryError(
                    "unknown", "telegram_unverified_response"
                ) from None
            if (
                not isinstance(result, dict)
                or result.get("ok") is not False
                or result.get("error_code") != exc.code
            ):
                raise TelegramDeliveryError(
                    "unknown", "telegram_unverified_response"
                ) from None
            self._rejected(result)
            raise TelegramDeliveryError("unknown", "telegram_http_unknown") from None
        except Exception:
            # A network error may occur after Telegram accepted the request.
            raise TelegramDeliveryError(
                "unknown", "telegram_transport_unknown"
            ) from None
        if not isinstance(result, dict):
            raise TelegramDeliveryError("unknown", "telegram_unverified_response")
        if result.get("ok") is False:
            self._rejected(result)
        message = result.get("result")
        if media_count is not None:
            if (not isinstance(message, list) or len(message) != media_count
                    or any(not isinstance(item, dict) or type(item.get("message_id")) is not int or item["message_id"] <= 0 for item in message)):
                raise TelegramDeliveryError("unknown", "telegram_unverified_response")
            message = message[0]
        message_id = message.get("message_id") if isinstance(message, dict) else None
        if (
            result.get("ok") is not True
            or type(message_id) is not int
            or message_id <= 0
        ):
            raise TelegramDeliveryError("unknown", "telegram_unverified_response")
        return message_id

    @staticmethod
    def _rejected(result: dict) -> None:
        code = result.get("error_code")
        if code == 429:
            params = result.get("parameters")
            wait = params.get("retry_after") if isinstance(params, dict) else None
            wait = wait if type(wait) is int and wait > 0 else 60
            raise TelegramDeliveryError("retry", "telegram_rate_limited", wait)
        if type(code) is int and 400 <= code < 500:
            raise TelegramDeliveryError("permanent", "telegram_rejected")
        raise TelegramDeliveryError("unknown", "telegram_server_unknown")


class DeliveryStore:
    """Mixin for existing worker REST clients; no independent connection/config."""

    def _delivery_rpc(self, name: str, body: dict | None = None):
        try:
            return self.request("POST", f"rpc/{name}", body=body or {})
        except Exception:
            raise WorkerError("notification_state_unavailable") from None

    def recover_deliveries(self, kind: str) -> dict:
        return (
            self._delivery_rpc("recover_notification_deliveries", {"p_kind": kind})
            or {}
        )

    def claim_digest(self, user_id: str, local_date: str) -> dict | None:
        rows = self._delivery_rpc(
            "claim_daily_digest", {"p_user_id": user_id, "p_local_date": local_date}
        )
        return rows[0] if rows else None

    @staticmethod
    def _claim_args(kind: str, claim: dict) -> dict:
        if not all(claim.get(key) for key in ("id", "user_id", "claim_token")):
            raise WorkerError("notification_claim_invalid")
        return {
            "p_kind": kind,
            "p_user_id": claim["user_id"],
            "p_id": claim["id"],
            "p_claim_token": claim["claim_token"],
        }

    def begin_delivery(self, kind: str, claim: dict) -> str | None:
        chat = self._delivery_rpc(
            "begin_notification_delivery", self._claim_args(kind, claim)
        )
        if chat is None:
            return None
        if type(chat) is not int or chat == 0:
            raise WorkerError("notification_recipient_invalid")
        return str(chat)

    def finish_delivery(
        self,
        kind: str,
        claim: dict,
        outcome: str,
        reason: str = "none",
        message_id: int | None = None,
        retry_after_seconds: int | None = None,
    ) -> bool:
        args = self._claim_args(kind, claim)
        args.update(
            p_outcome=outcome,
            p_reason=reason,
            p_message_id=message_id,
            p_retry_after_seconds=retry_after_seconds,
        )
        return self._delivery_rpc("finish_notification_delivery", args) is True

    def defer_reminder_delivery(self, claim: dict, not_before: str) -> bool:
        args = self._claim_args("reminder", claim)
        del args["p_kind"]
        args["p_not_before"] = not_before
        return self._delivery_rpc("defer_reminder_delivery", args) is True

    def queue_health(self) -> dict:
        return self._delivery_rpc("notification_queue_health") or {}
