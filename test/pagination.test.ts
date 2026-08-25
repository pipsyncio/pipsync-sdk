import assert from "node:assert/strict";
import test from "node:test";
import { collectPages, paginate } from "../src/index.js";

test("collectPages follows caller-supplied continuation state", async () => {
  const result = await collectPages({
    initial: 0,
    fetchPage: async (offset) => ({ items: [offset, offset + 1], offset }),
    next: (page) => (page.offset >= 2 ? null : page.offset + 2),
    items: (page) => page.items,
  });
  assert.deepEqual(result, [0, 1, 2, 3]);
});

test("paginate enforces its maximum page guard", async () => {
  const seen: number[] = [];
  for await (const page of paginate({
    initial: 0,
    fetchPage: async (state) => state,
    next: (_page, state) => state + 1,
    maxPages: 3,
  })) {
    seen.push(page);
  }
  assert.deepEqual(seen, [0, 1, 2]);
});
