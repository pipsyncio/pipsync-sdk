import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { verifyWebhook, WebhookVerificationError } from "../src/index.js";

const secret = "whsec_synthetic_not_a_live_secret";
const timestamp = 1_800_000_000;
const rawBody = '{"id":"evt_synthetic","type":"signal.received"}';

function signature(body = rawBody, time = timestamp): string {
  return createHmac("sha256", secret).update(`${time}.${body}`).digest("hex");
}

test("verifies the exact raw body and returns a stable replay key", async () => {
  const digest = signature();
  const verified = await verifyWebhook(rawBody, `t=${timestamp},v1=${digest}`, secret, {
    now: timestamp,
  });
  assert.equal(verified.timestamp, timestamp);
  assert.equal(verified.signature, digest);
  assert.equal(
    verified.replayKey,
    createHash("sha256").update(`${timestamp}:${digest}`).digest("hex"),
  );
});

test("accepts any matching v1 signature during secret rotation", async () => {
  const digest = signature();
  const result = await verifyWebhook(
    rawBody,
    `t=${timestamp},v1=${"0".repeat(64)},v1=${digest}`,
    secret,
    { now: timestamp },
  );
  assert.equal(result.signature, digest);
});

test("rejects stale or future-dated deliveries", async () => {
  await assert.rejects(
    verifyWebhook(rawBody, `t=${timestamp},v1=${signature()}`, secret, {
      now: timestamp + 301,
      toleranceSeconds: 300,
    }),
    (error: unknown) => {
      assert.ok(error instanceof WebhookVerificationError);
      assert.equal(error.code, "timestamp_outside_tolerance");
      return true;
    },
  );
});

test("rejects modified payloads", async () => {
  await assert.rejects(
    verifyWebhook(`${rawBody}\n`, `t=${timestamp},v1=${signature()}`, secret, { now: timestamp }),
    (error: unknown) => {
      assert.ok(error instanceof WebhookVerificationError);
      assert.equal(error.code, "invalid_signature");
      return true;
    },
  );
});

test("calls the replay claim only after signature verification", async () => {
  const claimed: string[] = [];
  const header = `t=${timestamp},v1=${signature()}`;
  await verifyWebhook(rawBody, header, secret, {
    now: timestamp,
    claimReplayKey: (key) => {
      claimed.push(key);
      return true;
    },
  });
  assert.equal(claimed.length, 1);

  await assert.rejects(
    verifyWebhook(rawBody, header, secret, {
      now: timestamp,
      claimReplayKey: () => false,
    }),
    (error: unknown) => {
      assert.ok(error instanceof WebhookVerificationError);
      assert.equal(error.code, "replayed_delivery");
      return true;
    },
  );
});
