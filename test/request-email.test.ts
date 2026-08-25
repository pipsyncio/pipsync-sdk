import assert from "node:assert/strict";
import test from "node:test";
import {
  PipSyncClient,
  PipSyncConfigurationError,
  PipSyncResponseError,
} from "../src/index.js";

function asFetch(
  implementation: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>,
): typeof globalThis.fetch {
  return implementation as typeof globalThis.fetch;
}

test("schedule email matches the published format on request and response boundaries", async () => {
  const invalidValues = ["a@-b", "a..b@example.com", "a@b-"];

  for (const targetEmail of invalidValues) {
    let requests = 0;
    const requestClient = new PipSyncClient({
      apiKey: "synthetic_test_key",
      fetch: asFetch(async () => {
        requests += 1;
        return Response.json({}, { status: 201 });
      }),
    });
    await assert.rejects(
      requestClient.createReportSchedule({ frequency: "daily", targetEmail }),
      PipSyncConfigurationError,
    );
    assert.equal(requests, 0);

    const responseClient = new PipSyncClient({
      apiKey: "synthetic_test_key",
      fetch: asFetch(async () => Response.json({ data: [{ targetEmail }] })),
    });
    await assert.rejects(responseClient.listReportSchedules(), PipSyncResponseError);
  }
});
