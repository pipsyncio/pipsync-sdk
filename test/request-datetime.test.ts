import assert from "node:assert/strict";
import test from "node:test";
import {
  PipSyncClient,
  PipSyncConfigurationError,
} from "../src/index.js";

function asFetch(
  implementation: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>,
): typeof globalThis.fetch {
  return implementation as typeof globalThis.fetch;
}

test("request date-time fields reject invalid strings and Invalid Date with typed errors", async () => {
  let requests = 0;
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    fetch: asFetch(async () => {
      requests += 1;
      return Response.json({});
    }),
  });
  const invalidDate = new Date(Number.NaN);
  const calls: Array<[string, () => Promise<unknown>]> = [
    ["since", () => client.listSignals({ since: "2026-02-31T00:00:00Z" })],
    ["since", () => client.listSignals({ since: "2026-01-01T12:34:60Z" })],
    ["from", () => client.getTradeReport({ from: invalidDate })],
    ["to", () => client.getTradeReport({ to: "not-a-date" })],
    ["to", () => client.getTradeReport({ to: "2026-12-31T23:59:60+23:59" })],
    ["from", () => client.downloadTradeReport("csv", { from: "2026-04-31T00:00:00Z" })],
    ["to", () => client.downloadTradeReport("pdf", { to: invalidDate })],
    ["nextRunAt", () => client.createReportSchedule({
      frequency: "daily",
      targetEmail: "reports@example.test",
      nextRunAt: "2026-02-29T00:00:00Z",
    })],
  ];

  for (const [field, call] of calls) {
    await assert.rejects(call(), (error: unknown) => {
      assert.ok(error instanceof PipSyncConfigurationError);
      assert.equal(error.code, "configuration_error");
      assert.match(error.message, new RegExp(`^${field} must be a valid RFC 3339 date-time$`, "u"));
      assert.equal(error instanceof RangeError, false);
      return true;
    });
  }
  assert.equal(requests, 0);
});

test("all request date-time fields serialize valid RFC 3339 values", async () => {
  const requests: Array<{ url: URL; init: RequestInit | undefined }> = [];
  const responses = [
    Response.json({ data: [], meta: {} }),
    Response.json({}),
    new Response("instrument,pnl\n"),
    Response.json({}, { status: 201 }),
  ];
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    fetch: asFetch(async (input, init) => {
      requests.push({ url: new URL(String(input)), init });
      return responses.shift()!;
    }),
  });

  await client.listSignals({ since: "2026-02-03T04:05:06+01:30" });
  await client.getTradeReport({
    from: new Date("2026-02-03T04:05:06Z"),
    to: "2026-03-04T05:06:07-02:00",
  });
  await client.downloadTradeReport("csv", {
    from: "2026-04-05t06:07:08z",
    to: new Date("2026-05-06T07:08:09Z"),
  });
  await client.createReportSchedule({
    frequency: "weekly",
    targetEmail: "reports@example.test",
    nextRunAt: new Date("2026-06-07T08:09:10Z"),
  });

  assert.equal(requests[0]?.url.searchParams.get("since"), "2026-02-03T04:05:06+01:30");
  assert.equal(requests[1]?.url.searchParams.get("from"), "2026-02-03T04:05:06.000Z");
  assert.equal(requests[1]?.url.searchParams.get("to"), "2026-03-04T05:06:07-02:00");
  assert.equal(requests[2]?.url.searchParams.get("from"), "2026-04-05t06:07:08z");
  assert.equal(requests[2]?.url.searchParams.get("to"), "2026-05-06T07:08:09.000Z");
  assert.deepEqual(JSON.parse(String(requests[3]?.init?.body)), {
    frequency: "weekly",
    targetEmail: "reports@example.test",
    nextRunAt: "2026-06-07T08:09:10.000Z",
  });
});
