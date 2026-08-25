import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_BASE_URL,
  PipSyncClient,
  PipSyncConfigurationError,
  PipSyncRateLimitError,
  PipSyncResponseError,
} from "../src/index.js";

function asFetch(
  implementation: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>,
): typeof globalThis.fetch {
  return implementation as typeof globalThis.fetch;
}

test("defaults to a loopback mock URL and permits unauthenticated health", async () => {
  let requested = "";
  const client = new PipSyncClient({
    fetch: asFetch(async (input) => {
      requested = String(input);
      return Response.json({ status: "ok", version: "v1", time: "2026-01-01T00:00:00Z" });
    }),
  });

  assert.equal(client.baseUrl, DEFAULT_BASE_URL);
  assert.equal((await client.health()).status, "ok");
  assert.equal(requested, `${DEFAULT_BASE_URL}/health`);
});

test("does not read credentials implicitly", async () => {
  const client = new PipSyncClient({ fetch: asFetch(async () => Response.json({})) });
  await assert.rejects(client.getMe(), PipSyncConfigurationError);
});

test("rejects non-TLS remote base URLs", () => {
  assert.throws(
    () => new PipSyncClient({ baseUrl: "http://api.example.test/v1" }),
    PipSyncConfigurationError,
  );
});

test("sends explicit bearer auth and encodes list parameters", async () => {
  let authorization: string | null = null;
  let requestedQuery = "";
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    fetch: asFetch(async (input, init) => {
      requestedQuery = new URL(String(input)).search;
      authorization = new Headers(init?.headers).get("authorization");
      return Response.json({ data: [], meta: { count: 0, limit: 20 } });
    }),
  });

  await client.listSignals({ limit: 20, since: new Date("2026-02-03T04:05:06Z") });
  assert.equal(authorization, "Bearer synthetic_test_key");
  const searchParams = new URLSearchParams(requestedQuery);
  assert.equal(searchParams.get("limit"), "20");
  assert.equal(searchParams.get("since"), "2026-02-03T04:05:06.000Z");
});

test("retries safe reads on 429 and captures rate-limit headers", async () => {
  let calls = 0;
  const delays: number[] = [];
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    maxRetries: 1,
    sleep: async (milliseconds) => {
      delays.push(milliseconds);
    },
    fetch: asFetch(async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json(
          { type: "about:blank", title: "Too Many Requests", status: 429 },
          {
            status: 429,
            headers: {
              "Retry-After": "2",
              "X-RateLimit-Limit": "60",
              "X-RateLimit-Remaining": "0",
              "X-RateLimit-Reset": "2026-02-03T04:06:00Z",
            },
          },
        );
      }
      return Response.json({ data: [], meta: { count: 0, limit: 50 } });
    }),
  });

  await client.listTrades();
  assert.equal(calls, 2);
  assert.deepEqual(delays, [2_000]);
  assert.equal(client.lastRateLimit?.remaining, null);
});

test("never retries report schedule creation automatically", async () => {
  let calls = 0;
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    maxRetries: 5,
    fetch: asFetch(async () => {
      calls += 1;
      return Response.json(
        { type: "about:blank", title: "Too Many Requests", status: 429, detail: "Try later" },
        { status: 429, headers: { "Retry-After": "4" } },
      );
    }),
  });

  await assert.rejects(
    client.createReportSchedule({ frequency: "weekly", targetEmail: "dev@example.test" }),
    (error: unknown) => {
      assert.ok(error instanceof PipSyncRateLimitError);
      assert.equal(error.retryAfterSeconds, 4);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test("serializes the documented report schedule payload", async () => {
  let body: unknown;
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    fetch: asFetch(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json(
        {
          format: "pipsync.reports.schedule.created.v1",
          data: {
            id: "00000000-0000-4000-8000-000000000001",
            reportType: "trades",
            frequency: "monthly",
            format: "pdf",
            targetEmail: "reports@example.test",
            timezone: "Europe/Berlin",
            filters: {},
            nextRunAt: "2026-09-01T08:00:00.000Z",
            lastRunAt: null,
            isActive: true,
          },
        },
        { status: 201 },
      );
    }),
  });

  const result = await client.createReportSchedule({
    frequency: "monthly",
    targetEmail: "reports@example.test",
    format: "pdf",
    timezone: "Europe/Berlin",
    filters: {},
    nextRunAt: new Date("2026-09-01T08:00:00Z"),
  });

  assert.deepEqual(body, {
    frequency: "monthly",
    targetEmail: "reports@example.test",
    format: "pdf",
    timezone: "Europe/Berlin",
    filters: {},
    nextRunAt: "2026-09-01T08:00:00.000Z",
  });
  assert.equal(result.data?.isActive, true);
});

test("keeps omitted optional fields absent instead of inventing business values", async () => {
  const responses = [
    { data: [{}], meta: {} },
    { data: [{}], meta: {} },
    {},
  ];
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    fetch: asFetch(async () => Response.json(responses.shift())),
  });

  const signal = (await client.listSignals()).data?.[0];
  assert.ok(signal !== undefined);
  assert.equal(signal.direction, undefined);
  assert.equal(Object.hasOwn(signal, "direction"), false);
  assert.equal((await client.listReportSchedules()).data?.[0]?.frequency, undefined);
  assert.equal((await client.getAccountUsage()).tier, undefined);
});

test("rejects a present response field with an invalid type or enum", async () => {
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    fetch: asFetch(async () => Response.json({ data: [{ direction: "HOLD" }] })),
  });

  await assert.rejects(client.listSignals(), (error: unknown) => {
    assert.ok(error instanceof PipSyncResponseError);
    assert.match(error.message, /\$\.data\[0\]\.direction/u);
    return true;
  });
});

test("rejects and redacts malformed populated response models", async () => {
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    fetch: asFetch(async () => Response.json({ data: [{ isActive: "false", targetEmail: "sensitive@example.test" }] })),
  });

  await assert.rejects(client.listReportSchedules(), (error: unknown) => {
    assert.ok(error instanceof PipSyncResponseError);
    assert.match(error.message, /\$\.data\[0\]\.isActive/u);
    assert.doesNotMatch(error.message, /sensitive@example\.test/u);
    return true;
  });
});

test("honors Retry-After beyond the exponential backoff cap", async () => {
  let calls = 0;
  const delays: number[] = [];
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    maxRetries: 1,
    retryMaxDelayMs: 10_000,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    fetch: asFetch(async () => {
      calls += 1;
      return calls === 1
        ? Response.json({ title: "wait" }, { status: 429, headers: { "Retry-After": "60" } })
        : Response.json({ data: [], meta: {} });
    }),
  });

  await client.listTrades();
  assert.equal(calls, 2);
  assert.deepEqual(delays, [60_000]);
});

test("does not retry before an excessive Retry-After duration", async () => {
  let calls = 0;
  const delays: number[] = [];
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    maxRetries: 2,
    maxRetryAfterMs: 300_000,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    fetch: asFetch(async () => {
      calls += 1;
      return Response.json({ title: "wait" }, { status: 429, headers: { "Retry-After": "600" } });
    }),
  });

  await assert.rejects(client.listTrades(), (error: unknown) => {
    assert.ok(error instanceof PipSyncRateLimitError);
    assert.equal(error.retryAfterSeconds, 600);
    return true;
  });
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
});

test("does not retry early for malformed Retry-After syntax", async () => {
  let calls = 0;
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    maxRetries: 2,
    fetch: asFetch(async () => {
      calls += 1;
      return Response.json({ title: "wait" }, { status: 429, headers: { "Retry-After": "1.5" } });
    }),
  });

  await assert.rejects(client.listTrades(), (error: unknown) => {
    assert.ok(error instanceof PipSyncRateLimitError);
    assert.equal(error.retryAfterSeconds, null);
    return true;
  });
  assert.equal(calls, 1);
});

test("rejects a non-object successful JSON response", async () => {
  const client = new PipSyncClient({
    fetch: asFetch(async () => Response.json([])),
  });
  await assert.rejects(client.health(), PipSyncResponseError);
});

test("rejects a present response value that violates an OpenAPI format", async () => {
  const client = new PipSyncClient({ fetch: asFetch(async () => Response.json({ time: "not-a-date" })) });
  await assert.rejects(client.health(), (error: unknown) => {
    assert.ok(error instanceof PipSyncResponseError);
    assert.match(error.message, /\$\.time/u);
    return true;
  });
});

test("returns report downloads as bytes with safe metadata", async () => {
  const client = new PipSyncClient({
    apiKey: "synthetic_test_key",
    baseUrl: "https://api.example.test/v1",
    fetch: asFetch(async () =>
      new Response("instrument,pnl\nEURUSD,10\n", {
        headers: {
          "Content-Type": "text/csv",
          "Content-Disposition": 'attachment; filename="trade-report.csv"',
          "X-Request-ID": "req_synthetic",
        },
      }),
    ),
  });

  const file = await client.downloadTradeReport("csv");
  assert.equal(new TextDecoder().decode(file.data), "instrument,pnl\nEURUSD,10\n");
  assert.equal(file.filename, "trade-report.csv");
  assert.equal(file.requestId, "req_synthetic");
});
