from __future__ import annotations

import hashlib
import hmac
import unittest

from pipsync import WebhookVerificationError, verify_webhook

SECRET = b"whsec_synthetic_not_a_live_secret"
TIMESTAMP = 1_800_000_000
RAW_BODY = b'{"id":"evt_synthetic","type":"signal.received"}'


def signature(body: bytes = RAW_BODY, timestamp: int = TIMESTAMP) -> str:
    return hmac.new(SECRET, str(timestamp).encode() + b"." + body, hashlib.sha256).hexdigest()


class WebhookTests(unittest.TestCase):
    def test_verifies_exact_bytes_and_returns_replay_key(self) -> None:
        digest = signature()
        result = verify_webhook(
            RAW_BODY,
            f"t={TIMESTAMP},v1={digest}",
            SECRET,
            now=TIMESTAMP,
        )
        self.assertEqual(result.timestamp, TIMESTAMP)
        replay_key = hashlib.sha256(f"{TIMESTAMP}:{digest}".encode()).hexdigest()
        self.assertEqual(result.replay_key, replay_key)

    def test_accepts_matching_signature_during_rotation(self) -> None:
        digest = signature()
        result = verify_webhook(
            RAW_BODY,
            f"t={TIMESTAMP},v1={'0' * 64},v1={digest}",
            SECRET,
            now=TIMESTAMP,
        )
        self.assertEqual(result.signature, digest)

    def test_rejects_stale_delivery(self) -> None:
        with self.assertRaises(WebhookVerificationError) as caught:
            verify_webhook(
                RAW_BODY,
                f"t={TIMESTAMP},v1={signature()}",
                SECRET,
                now=TIMESTAMP + 301,
            )
        self.assertEqual(caught.exception.code, "timestamp_outside_tolerance")

    def test_rejects_modified_body(self) -> None:
        with self.assertRaises(WebhookVerificationError) as caught:
            verify_webhook(
                RAW_BODY + b"\n",
                f"t={TIMESTAMP},v1={signature()}",
                SECRET,
                now=TIMESTAMP,
            )
        self.assertEqual(caught.exception.code, "invalid_signature")

    def test_replay_claim_occurs_after_authenticity(self) -> None:
        claims: list[str] = []
        digest = signature()
        verify_webhook(
            RAW_BODY,
            f"t={TIMESTAMP},v1={digest}",
            SECRET,
            now=TIMESTAMP,
            claim_replay_key=lambda key, _timestamp: not claims.append(key),
        )
        replay_key = hashlib.sha256(f"{TIMESTAMP}:{digest}".encode()).hexdigest()
        self.assertEqual(claims, [replay_key])

        with self.assertRaises(WebhookVerificationError) as caught:
            verify_webhook(
                RAW_BODY,
                f"t={TIMESTAMP},v1={digest}",
                SECRET,
                now=TIMESTAMP,
                claim_replay_key=lambda _key, _timestamp: False,
            )
        self.assertEqual(caught.exception.code, "replayed_delivery")


if __name__ == "__main__":
    unittest.main()
