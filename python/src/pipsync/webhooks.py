"""Verification for PipSync's t=<unix>,v1=<hex-hmac> webhook signatures."""

from __future__ import annotations

import hashlib
import hmac
import time
from collections.abc import Callable
from dataclasses import dataclass


class WebhookVerificationError(Exception):
    def __init__(self, message: str, *, code: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class VerifiedWebhook:
    timestamp: int
    signature: str
    replay_key: str


def _parse_header(header: str) -> tuple[str, list[str]]:
    timestamps: list[str] = []
    signatures: list[str] = []
    for component in header.split(","):
        key, separator, value = component.partition("=")
        if not separator:
            continue
        key, value = key.strip(), value.strip()
        if key == "t" and value:
            timestamps.append(value)
        if key == "v1" and value:
            signatures.append(value.lower())
    if len(timestamps) != 1 or not signatures:
        raise WebhookVerificationError(
            "X-PipSync-Signature must contain one t value and at least one v1 value",
            code="invalid_header",
        )
    return timestamps[0], signatures


def verify_webhook(
    raw_body: str | bytes,
    signature_header: str,
    secret: str | bytes,
    *,
    tolerance_seconds: int = 300,
    now: int | None = None,
    claim_replay_key: Callable[[str, int], bool] | None = None,
) -> VerifiedWebhook:
    """Verify authenticity, timestamp freshness, then atomically claim replay state."""

    if (
        isinstance(tolerance_seconds, bool)
        or not isinstance(tolerance_seconds, int)
        or tolerance_seconds < 0
    ):
        raise ValueError("tolerance_seconds must be a non-negative integer")
    secret_bytes = secret.encode("utf-8") if isinstance(secret, str) else secret
    if not secret_bytes:
        raise WebhookVerificationError("Webhook secret must not be empty", code="invalid_signature")
    timestamp_text, signatures = _parse_header(signature_header)
    if not timestamp_text.isascii() or not timestamp_text.isdigit():
        raise WebhookVerificationError("Webhook timestamp is invalid", code="invalid_timestamp")
    timestamp = int(timestamp_text)
    current = int(time.time()) if now is None else int(now)
    if abs(current - timestamp) > tolerance_seconds:
        raise WebhookVerificationError(
            "Webhook timestamp is outside the allowed tolerance",
            code="timestamp_outside_tolerance",
        )

    body_bytes = raw_body.encode("utf-8") if isinstance(raw_body, str) else raw_body
    expected = hmac.new(
        secret_bytes,
        timestamp_text.encode("ascii") + b"." + body_bytes,
        hashlib.sha256,
    ).hexdigest()
    matching = next(
        (
            candidate
            for candidate in signatures
            if len(candidate) == 64
            and all(character in "0123456789abcdef" for character in candidate)
            and hmac.compare_digest(expected, candidate)
        ),
        None,
    )
    if matching is None:
        raise WebhookVerificationError(
            "Webhook signature does not match", code="invalid_signature"
        )

    replay_key = hashlib.sha256(f"{timestamp_text}:{matching}".encode()).hexdigest()
    if claim_replay_key is not None and not claim_replay_key(replay_key, timestamp):
        raise WebhookVerificationError(
            "Webhook delivery was already processed", code="replayed_delivery"
        )
    return VerifiedWebhook(timestamp, matching, replay_key)
