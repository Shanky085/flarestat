import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, run, type Config } from "../src/cloudflare.ts";
import { isFailure, parseRange, type Failure, type Query, type Report, type Section } from "../src/query.ts";

const NOW = new Date("2026-12-12T10:00:00.000Z");
const TOKEN = "test-token-7f3a9c";
const CONFIG: Config = { token: TOKEN, accountTag: "account-tag-under-test" };

// Rows recorded from the live API for 2026-09-21T00:00Z to 2026-09-23T00:00Z, bots excluded.
const SEPTEMBER = {
	totals: [{ avg: { sampleInterval: 16.571428571428573 }, count: 580, sum: { visits: 70 } }],
	paths: [
		{
			avg: { sampleInterval: 17.93103448275862 },
			count: 520,
			dimensions: { key: "/posts/we-need-time-to-assimilate/" },
			sum: { visits: 40 },
		},
		{ avg: { sampleInterval: 10 }, count: 40, dimensions: { key: "/" }, sum: { visits: 20 } },
		{ avg: { sampleInterval: 10 }, count: 20, dimensions: { key: "/posts/josephus-problem/" }, sum: { visits: 10 } },
	],
};

type Call = {
	url: string;
	headers: Headers;
	query: string;
	variables: { accountTag: string; filter: Record<string, unknown> };
};

// A stand-in for Cloudflare: records each request and answers with the given function.
function fake(respond: (call: Call) => Response | Promise<Response>) {
	const calls: Call[] = [];
	const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		const call: Call = {
			url: String(url),
			headers: new Headers(init?.headers),
			query: body.query,
			variables: body.variables,
		};
		calls.push(call);
		return respond(call);
	}) as typeof fetch;
	return { fetchImpl, calls };
}

// Answers each aliased selection in the request, in order, with the given rows.
function rows(...perSection: unknown[][]) {
	return (call: Call) => {
		const aliases = [...call.query.matchAll(/(\w+): rumPageloadEventsAdaptiveGroups/g)].map((m) => m[1]!);
		const account = Object.fromEntries(aliases.map((alias, i) => [alias, perSection[i] ?? []]));
		return Response.json({ data: { viewer: { accounts: [account] } }, errors: null });
	};
}

const TOTALS: Section = { name: "totals", groupBy: null, limit: 1 };
const PATHS: Section = { name: "paths", groupBy: "path", limit: 3 };

function query(overrides: Partial<Query> = {}): Query {
	const range = parseRange({ from: "2026-09-21", to: "2026-09-22" }, NOW);
	if (isFailure(range)) throw new Error(range.message);
	return { range, site: null, path: null, bots: false, sections: [TOTALS, PATHS], ...overrides };
}

function report(result: Report | Failure): Report {
	if (isFailure(result)) assert.fail(`expected a report, got ${JSON.stringify(result)}`);
	return result;
}

function failure(result: Report | Failure): Failure {
	if (!isFailure(result)) assert.fail("expected a failure, got a report");
	return result;
}

test("a query with two sections sends one POST with the account, the instants, and bot 0", async () => {
	const { fetchImpl, calls } = fake(rows(SEPTEMBER.totals, SEPTEMBER.paths));
	report(await run(query(), CONFIG, fetchImpl));
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.url, "https://api.cloudflare.com/client/v4/graphql");
	assert.equal(calls[0]!.variables.accountTag, "account-tag-under-test");
	assert.deepEqual(calls[0]!.variables.filter, {
		datetime_geq: "2026-09-21T00:00:00.000Z",
		datetime_lt: "2026-09-23T00:00:00.000Z",
		bot: 0,
	});
});

test("bots true sends a filter without a bot key", async () => {
	const { fetchImpl, calls } = fake(rows(SEPTEMBER.totals, SEPTEMBER.paths));
	report(await run(query({ bots: true }), CONFIG, fetchImpl));
	assert.equal("bot" in calls[0]!.variables.filter, false);
});

test("a site sends the OR of the exact host and its subdomains", async () => {
	const { fetchImpl, calls } = fake(rows(SEPTEMBER.totals, SEPTEMBER.paths));
	report(await run(query({ site: "paulvall.dev" }), CONFIG, fetchImpl));
	assert.deepEqual(calls[0]!.variables.filter.OR, [
		{ requestHost: "paulvall.dev" },
		{ requestHost_like: "%.paulvall.dev" },
	]);
});

test("a path with a quote travels unchanged as data, never in the query text", async () => {
	const path = `/a"b') { viewer }`;
	const { fetchImpl, calls } = fake(rows([], []));
	report(await run(query({ path }), CONFIG, fetchImpl));
	assert.equal(calls[0]!.variables.filter.requestPath, path);
	assert.equal(calls[0]!.query.includes(path), false);
	assert.equal(calls[0]!.query.includes(`a"b`), false);
});

test("the recorded September response gives 580 views, 70 visits, interval 16.57, sampled", async () => {
	const { fetchImpl } = fake(rows(SEPTEMBER.totals, SEPTEMBER.paths));
	const result = report(await run(query(), CONFIG, fetchImpl));
	const [totals, paths] = result.sections;
	assert.equal(totals!.sampling, "sampled");
	assert.equal(totals!.rows[0]!.views, 580);
	assert.equal(totals!.rows[0]!.visits, 70);
	assert.equal(totals!.rows[0]!.key, null);
	assert.equal(Math.round(totals!.rows[0]!.sampleInterval! * 100) / 100, 16.57);
	assert.deepEqual(
		paths!.rows.map((row) => [row.key, row.views]),
		[
			["/posts/we-need-time-to-assimilate/", 520],
			["/", 40],
			["/posts/josephus-problem/", 20],
		],
	);
	assert.deepEqual(
		result.warnings.map((w) => w.code),
		["sampled"],
	);
});

test("an interval of 1 everywhere is exact and carries no warning", async () => {
	const exact = [{ avg: { sampleInterval: 1 }, count: 35, sum: { visits: 34 } }];
	const { fetchImpl } = fake(rows(exact, []));
	const result = report(await run(query(), CONFIG, fetchImpl));
	assert.equal(result.sections[0]!.sampling, "exact");
	assert.deepEqual(result.warnings, []);
});

test("an empty list gives sampling none and a no_rows warning that does not claim zero traffic", async () => {
	const { fetchImpl } = fake(rows([], []));
	const result = report(await run(query(), CONFIG, fetchImpl));
	assert.equal(result.sections[0]!.sampling, "none");
	assert.deepEqual(result.sections[0]!.rows, []);
	const noRows = result.warnings.find((w) => w.code === "no_rows");
	assert.ok(noRows);
	assert.match(noRows.message, /retry/i);
});

test("an interval of 100 gives a coarse_sample warning", async () => {
	const coarse = [{ avg: { sampleInterval: 100 }, count: 200, sum: { visits: 100 } }];
	const { fetchImpl } = fake(rows(coarse, []));
	const result = report(await run(query(), CONFIG, fetchImpl));
	assert.deepEqual(
		result.warnings.map((w) => w.code),
		["sampled", "coarse_sample"],
	);
});

const FAILURES: Array<[string, () => Response | never, Failure["code"]]> = [
	[
		"HTTP 401 for an unknown token",
		() =>
			Response.json(
				{ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null },
				{ status: 401 },
			),
		"auth",
	],
	[
		"HTTP 400 for a malformed token",
		() =>
			Response.json(
				{
					success: false,
					errors: [{ code: 9106, message: "Authentication failed (status: 400)" }],
					messages: [],
					result: null,
				},
				{ status: 400 },
			),
		"auth",
	],
	[
		"GraphQL authz for a wrong account tag",
		() =>
			Response.json({
				data: null,
				errors: [{ message: "Account not found", path: null, extensions: { code: "authz" } }],
			}),
		"auth",
	],
	[
		"GraphQL quota for an old range",
		() =>
			Response.json({
				data: null,
				errors: [
					{
						message: 'account "x" cannot request data older than 26w2d, but your query requests data from 40w6d ago',
						path: ["viewer", "accounts", "0", "s0"],
						extensions: { code: "quota" },
					},
				],
			}),
		"range_unreachable",
	],
	["a body without data", () => Response.json({ errors: null }), "api"],
	["a body that is not JSON", () => new Response("<html>bad gateway</html>", { status: 502 }), "api"],
	[
		"a thrown fetch",
		() => {
			throw new TypeError("fetch failed");
		},
		"network",
	],
];

for (const [name, respond, code] of FAILURES) {
	test(`${name} gives the failure code ${code} without the token in its text`, async () => {
		const { fetchImpl } = fake(respond);
		const result = failure(await run(query(), CONFIG, fetchImpl));
		assert.equal(result.code, code);
		assert.equal(JSON.stringify(result).includes(TOKEN), false);
	});
}

test("the request carries the token in the Authorization header", async () => {
	const { fetchImpl, calls } = fake(rows([], []));
	await run(query(), CONFIG, fetchImpl);
	assert.equal(calls[0]!.headers.get("authorization"), `Bearer ${TOKEN}`);
	assert.equal(calls[0]!.query.includes(TOKEN), false);
	assert.equal(JSON.stringify(calls[0]!.variables).includes(TOKEN), false);
});

// An XDG_CONFIG_HOME in a temporary directory, with an optional flarestat/.env inside.
function configHome(envFile?: string): string {
	const dir = mkdtempSync(join(tmpdir(), "flarestat-test-"));
	if (envFile !== undefined) {
		mkdirSync(join(dir, "flarestat"));
		writeFileSync(join(dir, "flarestat", ".env"), envFile);
	}
	return dir;
}

test("with no token in the environment and no file, loadConfig fails with auth and names the variable and the file", () => {
	const home = configHome();
	const result = loadConfig({ XDG_CONFIG_HOME: home, CLOUDFLARE_ACCOUNT_ID: "acct" });
	assert.ok(isFailure(result));
	assert.equal(result.code, "auth");
	assert.match(result.message, /CLOUDFLARE_API_TOKEN/);
	assert.match(result.hint ?? "", new RegExp(join(home, "flarestat", ".env")));
});

test("loadConfig fills a missing variable from the file and lets the environment win", () => {
	const home = configHome("CLOUDFLARE_API_TOKEN=from-file\nCLOUDFLARE_ACCOUNT_ID=acct-from-file\n");
	assert.deepEqual(loadConfig({ XDG_CONFIG_HOME: home }), { token: "from-file", accountTag: "acct-from-file" });
	assert.deepEqual(loadConfig({ XDG_CONFIG_HOME: home, CLOUDFLARE_API_TOKEN: "from-env" }), {
		token: "from-env",
		accountTag: "acct-from-file",
	});
});

test("a missing account id fails with auth and names CLOUDFLARE_ACCOUNT_ID", () => {
	const result = loadConfig({ XDG_CONFIG_HOME: configHome("CLOUDFLARE_API_TOKEN=from-file\n") });
	assert.ok(isFailure(result));
	assert.equal(result.code, "auth");
	assert.match(result.message, /CLOUDFLARE_ACCOUNT_ID/);
});
