import assert from "node:assert/strict";
import { test } from "node:test";
import { runnerReads } from "./runner-reads.ts";

test("a screenshot request carries scale and format to the runner, and neither when the caller sent none", async () => {
  const queries: unknown[] = [];
  const reads = runnerReads(async (_user, _id, _path, _init, query) => { queries.push(query); return new Response(); });
  await reads.screenshot(1, "p");
  await reads.screenshot(1, "p", 0.5, "cs");
  await reads.screenshot(1, "p", undefined, "cs", "webp");
  await reads.screenshot(1, "p", 0.5, "cs", "webp");
  assert.deepEqual(queries, [undefined, { scale: "0.5" }, { format: "webp" }, { scale: "0.5", format: "webp" }]);
});
