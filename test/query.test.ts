import assert from "node:assert/strict";
import { test } from "node:test";
import { isFailure, parseRange, type Failure, type Range } from "../src/query.ts";

const NOW = new Date("2026-12-12T10:00:00.000Z");

function instants(result: Range | Failure): [string, string] {
	if (isFailure(result)) assert.fail(`expected a range, got ${JSON.stringify(result)}`);
	return [result.from.toISOString(), result.to.toISOString()];
}

function code(result: Range | Failure): string {
	if (!isFailure(result)) assert.fail("expected a failure, got a range");
	return result.code;
}

test("no input means the 7 days that end now", () => {
	assert.deepEqual(instants(parseRange({}, NOW)), ["2026-12-05T10:00:00.000Z", "2026-12-12T10:00:00.000Z"]);
});

test("--days N starts N times 24 hours before now", () => {
	assert.deepEqual(instants(parseRange({ days: 3 }, NOW)), ["2026-12-09T10:00:00.000Z", "2026-12-12T10:00:00.000Z"]);
});

test("a date-only --to includes that whole UTC day", () => {
	assert.deepEqual(instants(parseRange({ from: "2026-09-21", to: "2026-09-22" }, NOW)), ["2026-09-21T00:00:00.000Z", "2026-09-23T00:00:00.000Z"]);
});

test("instants with an offset are kept as instants", () => {
	assert.deepEqual(instants(parseRange({ from: "2026-12-05T07:00:00Z", to: "2026-12-11T23:00:00-08:00" }, NOW)),
		["2026-12-05T07:00:00.000Z", "2026-12-12T07:00:00.000Z"]);
});

test("--from without --to ends now", () => {
	assert.deepEqual(instants(parseRange({ from: "2026-12-10" }, NOW)), ["2026-12-10T00:00:00.000Z", "2026-12-12T10:00:00.000Z"]);
});

test("--days with --from or --to is a usage failure", () => {
	assert.equal(code(parseRange({ days: 3, from: "2026-09-21" }, NOW)), "usage");
	assert.equal(code(parseRange({ days: 3, to: "2026-09-21" }, NOW)), "usage");
});

test("a bad date, an instant without an offset, and an impossible day are usage failures", () => {
	assert.equal(code(parseRange({ from: "yesterday" }, NOW)), "usage");
	assert.equal(code(parseRange({ from: "2026-09-21T00:00:00" }, NOW)), "usage");
	assert.equal(code(parseRange({ from: "2026-02-30" }, NOW)), "usage");
});

test("a range that ends before it starts is a usage failure", () => {
	assert.equal(code(parseRange({ from: "2026-09-22", to: "2026-09-20" }, NOW)), "usage");
	assert.equal(code(parseRange({ from: "2026-09-21T00:00:00Z", to: "2026-09-21T00:00:00Z" }, NOW)), "usage");
});
