import assert from "node:assert/strict";
import test from "node:test";
import {
  PipSyncClient,
  PipSyncConfigurationError,
  type JsonObject,
} from "../src/index.js";

test("the POST body rejects non-finite and cyclic JSON before transport", async () => {
  let requests = 0;
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    fetch: async () => {
      requests += 1;
      return Response.json({}, { status: 201 });
    },
  });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;

  for (const filters of [
    { nested: { threshold: Number.NaN } },
    { nested: { threshold: Number.POSITIVE_INFINITY } },
    cyclic,
  ]) {
    await assert.rejects(
      client.createReportSchedule({
        frequency: "daily",
        targetEmail: "reports@example.test",
        filters: filters as JsonObject,
      }),
      (error: unknown) => {
        assert.ok(error instanceof PipSyncConfigurationError);
        assert.equal(error.code, "configuration_error");
        return true;
      },
    );
  }
  assert.equal(requests, 0);
});

test("the POST body permits repeated acyclic references and preserves finite numbers", async () => {
  let body: unknown;
  const shared = { threshold: 1.25 };
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    fetch: async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({}, { status: 201 });
    },
  });

  await client.createReportSchedule({
    frequency: "daily",
    targetEmail: "reports@example.test",
    filters: { first: shared, second: shared },
  });

  assert.deepEqual(body, {
    frequency: "daily",
    targetEmail: "reports@example.test",
    filters: {
      first: { threshold: 1.25 },
      second: { threshold: 1.25 },
    },
  });
});
