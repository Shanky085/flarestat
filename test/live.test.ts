// Live checks against the real API. Run with FLARESTAT_LIVE=1. The token comes from loadConfig, never from argv.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { loadConfig, run, type Config } from "../src/cloudflare.ts";
import { isFailure, parseRange, type Failure, type Query, type Report, type Section } from "../src/query.ts";

const live = process.env.FLARESTAT_LIVE === "1";
const PROBE = join(import.meta.dirname, "..", "scripts", "probe.sh");

function config(): Config {
	const result = loadConfig(process.env);
	if (isFailure(result)) assert.fail(result.message);
	return result;
}

// Wraps fetch so a test can count the HTTP requests a report costs.
function counted() {
	let requests = 0;
	const fetchImpl: typeof fetch = (input, init) => {
		requests += 1;
		return fetch(input, init);
	};
	return { fetchImpl, requests: () => requests };
}

function query(from: string, to: string, sections: Section[]): Query {
	const range = parseRange({ from, to }, new Date());
	if (isFailure(range)) assert.fail(range.message);
	return { range, site: null, path: null, bots: false, sections };
}

function report(result: Report | Failure): Report {
	if (isFailure(result)) assert.fail(`expected a report, got ${JSON.stringify(result)}`);
	return result;
}

// The probe's interval format: two decimals with trailing zeros dropped.
const interval = (value: number | null) => (value === null ? "-" : value.toFixed(2).replace(/\.?0+$/, ""));

const TOTALS: Section = { name: "totals", groupBy: null, limit: 1 };

test("live: totals and the top 3 paths for 21 to 22 September from one request", { skip: !live }, async (t) => {
	const { fetchImpl, requests } = counted();
	const result = report(
		await run(
			query("2026-09-21", "2026-09-22", [TOTALS, { name: "paths", groupBy: "path", limit: 3 }]),
			config(),
			fetchImpl,
		),
	);
	const [totals, paths] = result.sections;
	const row = totals!.rows[0]!;
	t.diagnostic(
		`totals ${row.views} views, ${row.visits} visits, interval ${interval(row.sampleInterval)}, ${totals!.sampling}, ${requests()} HTTP request(s)`,
	);
	t.diagnostic(`paths ${paths!.rows.map((r) => `${r.key} ${r.views}`).join(", ")}`);
	assert.equal(row.views, 580);
	assert.equal(row.visits, 70);
	assert.equal(interval(row.sampleInterval), "16.57");
	assert.equal(totals!.sampling, "sampled");
	assert.deepEqual(
		paths!.rows.map((r) => r.views),
		[520, 40, 20],
	);
	assert.equal(requests(), 1);
});

test("live: totals for the 7 days that end at the current hour equal the raw probe", { skip: !live }, async (t) => {
	const end = new Date();
	end.setUTCMinutes(0, 0, 0);
	const from = new Date(end.getTime() - 7 * 86_400_000).toISOString();
	const to = end.toISOString();
	const once = async () => {
		const result = report(await run(query(from, to, [TOTALS]), config(), fetch));
		const row = result.sections[0]!.rows[0];
		const tool = row === undefined ? "" : `- ${row.views} ${row.visits} ${interval(row.sampleInterval)}`;
		const { stdout } = await promisify(execFile)(PROBE, [from, to]);
		return { tool, probe: stdout.trim() };
	};
	const runs = [await once()];
	if (runs[0]!.tool !== runs[0]!.probe) runs.push(await once());
	for (const [i, r] of runs.entries())
		t.diagnostic(`run ${i + 1} ${from} to ${to}: flarestat "${r.tool}", probe "${r.probe}"`);
	const last = runs.at(-1)!;
	assert.equal(last.tool, last.probe);
});

test(
	"live: the December reference is 35 views, 34 visits, exact",
	{ skip: !live || Date.now() >= Date.parse("2026-12-13T16:00:00Z") },
	async (t) => {
		const result = report(await run(query("2026-12-05T07:00:00Z", "2026-12-12T07:00:00Z", [TOTALS]), config(), fetch));
		const totals = result.sections[0]!;
		t.diagnostic(`totals ${totals.rows[0]?.views} views, ${totals.rows[0]?.visits} visits, ${totals.sampling}`);
		assert.equal(totals.rows[0]!.views, 35);
		assert.equal(totals.rows[0]!.visits, 34);
		assert.equal(totals.sampling, "exact");
	},
);

test("live: a made-up token fails with auth", { skip: !live }, async (t) => {
	const result = await run(query("2026-09-21", "2026-09-22", [TOTALS]), { ...config(), token: "made-up" }, fetch);
	assert.ok(isFailure(result));
	t.diagnostic(`failure ${result.code}: ${result.message}`);
	assert.equal(result.code, "auth");
});

test("live perf: a four-section report of 21 to 22 September is one request", { skip: !live }, async (t) => {
	const sections: Section[] = [
		TOTALS,
		{ name: "paths", groupBy: "path", limit: 5 },
		{ name: "referrers", groupBy: "referrer", limit: 5 },
		{ name: "countries", groupBy: "country", limit: 5 },
	];
	const q = query("2026-09-21", "2026-09-22", sections);
	const cfg = config();
	report(await run(q, cfg, fetch)); // warm-up
	const times: number[] = [];
	const counts: number[] = [];
	for (let i = 0; i < 7; i++) {
		const { fetchImpl, requests } = counted();
		const start = performance.now();
		report(await run(q, cfg, fetchImpl));
		times.push(performance.now() - start);
		counts.push(requests());
	}
	const sorted = times.toSorted((a, b) => a - b);
	const median = sorted[3]!;
	t.diagnostic(
		`requests per report ${counts.join(",")}; median ${median.toFixed(0)} ms, range ${sorted[0]!.toFixed(0)} to ${sorted[6]!.toFixed(0)} ms over 7 runs`,
	);
	assert.ok(counts.every((n) => n === 1));
	assert.ok(median <= 750, `median ${median.toFixed(0)} ms is over 750 ms`);
});

const AUG_NOV: [string, string] = ["2026-08-01T00:00:00Z", "2026-11-30T00:00:00Z"];

test("live: 1 August to 30 November merges two requests into 2140 views", { skip: !live }, async (t) => {
	const { fetchImpl, requests } = counted();
	const result = report(
		await run(query(...AUG_NOV, [TOTALS, { name: "paths", groupBy: "path", limit: 3 }]), config(), fetchImpl),
	);
	const [totals, paths] = result.sections;
	const row = totals!.rows[0]!;
	t.diagnostic(
		`totals ${row.views} views, ${row.visits} visits, interval ${interval(row.sampleInterval)}, ${requests()} HTTP request(s)`,
	);
	t.diagnostic(`paths ${paths!.rows.map((r) => `${r.key} ${r.views}`).join(", ")}`);
	assert.equal(row.views, 2140);
	assert.equal(row.visits, 970);
	assert.equal(interval(row.sampleInterval), "11.51");
	assert.deepEqual(
		paths!.rows.map((r) => [r.key, r.views]),
		[
			["/", 900],
			["/posts/we-need-time-to-assimilate/", 670],
			["/posts/josephus-problem/", 130],
		],
	);
	assert.equal(requests(), 2);
});

test("live: March 2026 is refused before any request", { skip: !live }, (t) => {
	const { requests } = counted();
	const result = parseRange({ from: "2026-03-01", to: "2026-03-10" }, new Date());
	assert.ok(isFailure(result));
	t.diagnostic(`failure ${result.code}: ${result.message} ${result.hint}; ${requests()} HTTP request(s)`);
	assert.equal(result.code, "range_unreachable");
	assert.match(result.message, /earliest reachable instant is \d{4}-\d{2}-\d{2}T/);
	assert.equal(requests(), 0);
});

test("live perf: totals for 1 August to 30 November cost two requests", { skip: !live }, async (t) => {
	const q = query(...AUG_NOV, [TOTALS]);
	const cfg = config();
	report(await run(q, cfg, fetch)); // warm-up
	const times: number[] = [];
	const counts: number[] = [];
	for (let i = 0; i < 7; i++) {
		const { fetchImpl, requests } = counted();
		const start = performance.now();
		report(await run(q, cfg, fetchImpl));
		times.push(performance.now() - start);
		counts.push(requests());
	}
	const sorted = times.toSorted((a, b) => a - b);
	const median = sorted[3]!;
	t.diagnostic(
		`requests per report ${counts.join(",")}; median ${median.toFixed(0)} ms, range ${sorted[0]!.toFixed(0)} to ${sorted[6]!.toFixed(0)} ms over 7 runs`,
	);
	assert.ok(counts.every((n) => n === 2));
	assert.ok(median <= 1200, `median ${median.toFixed(0)} ms is over 1200 ms`);
});
