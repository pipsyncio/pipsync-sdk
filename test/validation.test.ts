import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeCreatedReportSchedule,
  decodeHealth,
  decodeSignalPage,
  ResponseModelValidationError,
} from "../src/validation.js";

function rejectsAt(path: string): (error: unknown) => boolean {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ResponseModelValidationError);
    assert.equal(error.path, path);
    return true;
  };
}

test("RFC 3339 validation rejects impossible calendar dates", () => {
  for (const timestamp of [
    "2026-02-29T00:00:00Z",
    "2026-02-31T00:00:00Z",
    "2026-04-31T12:30:00+02:00",
    "2026-01-01T12:34:60Z",
    "2026-12-31T23:59:60+23:59",
  ]) {
    assert.throws(() => decodeHealth({ time: timestamp }), rejectsAt("$.time"));
  }

  assert.equal(decodeHealth({ time: "2024-02-29T23:59:59Z" }).time, "2024-02-29T23:59:59Z");
  assert.equal(decodeHealth({ time: "2026-06-30T23:59:60Z" }).time, "2026-06-30T23:59:60Z");
  assert.equal(
    decodeHealth({ time: "1990-12-31T15:59:60-08:00" }).time,
    "1990-12-31T15:59:60-08:00",
  );
});

test("integer response fields reject values outside JavaScript's safe range", () => {
  const decodedJson: unknown = JSON.parse('{"meta":{"count":9007199254740993}}');

  assert.throws(() => decodeSignalPage(decodedJson), rejectsAt("$.meta.count"));
  assert.equal(
    decodeSignalPage({ meta: { count: Number.MAX_SAFE_INTEGER } }).meta?.count,
    Number.MAX_SAFE_INTEGER,
  );
});

test("JSON response fields reject prototype-pollution keys recursively", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const decodedJson: unknown = JSON.parse(
      `{"data":{"filters":{"nested":{"${key}":{"polluted":true}}}}}`,
    );

    assert.throws(
      () => decodeCreatedReportSchedule(decodedJson),
      rejectsAt(`$.data.filters.nested.${key}`),
    );
  }

  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
});

test("JSON response fields reject inherited values at nested levels", () => {
  const inherited = Object.create({ inherited: "not-json" }) as Record<string, unknown>;
  inherited.own = "safe";

  assert.throws(
    () => decodeCreatedReportSchedule({ data: { filters: { nested: inherited } } }),
    rejectsAt("$.data.filters.nested"),
  );
});

test("JSON response fields reject accessors and cycles instead of executing or recursing", () => {
  let getterCalls = 0;
  const accessor: Record<string, unknown> = {};
  Object.defineProperty(accessor, "secret", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "unexpected";
    },
  });

  assert.throws(
    () => decodeCreatedReportSchedule({ data: { filters: accessor } }),
    rejectsAt("$.data.filters.secret"),
  );
  assert.equal(getterCalls, 0);

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(
    () => decodeCreatedReportSchedule({ data: { filters: cyclic } }),
    rejectsAt("$.data.filters.self"),
  );
});
