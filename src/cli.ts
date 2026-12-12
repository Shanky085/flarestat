#!/usr/bin/env node
// The cfwa entry point: argv in, text and an exit status out.
import process from "node:process";
import {
	command, description, extend, name, option, parse, printErrors, printHelp, printVersion, route, schema, toggle, version,
} from "@bomb.sh/router";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { loadConfig, run, type Env } from "./cloudflare.ts";
import { formatFailure, formatReport } from "./format.ts";
import { isFailure, parseRange, type Failure } from "./query.ts";
import { SECTIONS, type CommandName } from "./report.ts";

// The exit statuses are a promise to scripts and agents. Success, including no rows, is 0.
export const EXIT_STATUS: Record<Failure["code"], number> = {
	api: 1,
	network: 1,
	usage: 2,
	auth: 3,
	range_unreachable: 4,
};

// A Standard Schema from a check that returns the value or an Error with the reason.
function standard<T>(check: (value: unknown) => T | Error): StandardSchemaV1<unknown, T> {
	return {
		"~standard": {
			version: 1,
			vendor: "cfwa",
			validate: (value) => {
				const result = check(value);
				return result instanceof Error ? { issues: [{ message: result.message }] } : { value: result };
			},
		},
	};
}

const optionalText = standard((value) => value === undefined || typeof value === "string" ? value : new Error("expected text"));
const optionalDays = standard((value) => {
	if (value === undefined) return undefined;
	const days = Number(value);
	return Number.isInteger(days) && days > 0 ? days : new Error("expected a whole number of days above 0");
});
const optionalHost = standard((value) => {
	if (value === undefined) return undefined;
	return typeof value === "string" && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(value)
		? value.toLowerCase()
		: new Error("expected a host name such as paulvall.dev");
});

const shared = extend(
	option(name("days"), description("Look back N days from now. The default is 7."), schema(optionalDays)),
	option(name("from"), description("Start date YYYY-MM-DD, or an ISO instant with an offset. Dates are UTC."), schema(optionalText)),
	option(name("to"), description("End date YYYY-MM-DD, which includes that whole day, or an ISO instant. The default is now."), schema(optionalText)),
	option(name("site"), description("Only this host and its subdomains, such as paulvall.dev. The default is the whole account."), schema(optionalHost)),
	toggle(name("bots"), description("Include bot traffic, which is excluded by default.")),
);

export const app = route(
	name("cfwa"),
	description("Read Cloudflare Web Analytics page views and visits. Reads CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID "
		+ "from the environment, or from ~/.config/cf-web-analytics/.env."),
	version("0.0.0"),
	command(name("summary"), description("Totals, and the top 5 paths, referrers, and countries."), shared),
);

export type Output = { status: number; stdout: string; stderr: string };

const failed = (failure: Failure): Output => ({ status: EXIT_STATUS[failure.code], stdout: "", stderr: formatFailure(failure) });

export async function main(argv: string[], env: Env, fetchImpl: typeof fetch, now: Date): Promise<Output> {
	const result = parse(app, { argv });
	if (!result.ok) {
		// A bare cfwa asks for nothing, so it gets the help.
		if (result.code === "method-not-allowed" && result.route === "/") return main(["--help"], env, fetchImpl, now);
		return failed({ code: "usage", message: printErrors(result), hint: "Run cfwa --help to see the commands and options." });
	}
	if (result.method === "help") return { status: 0, stdout: `${printHelp(result)}\n`, stderr: "" };
	if (result.method === "version") return { status: 0, stdout: `${printVersion(result)}\n`, stderr: "" };

	const commandName: CommandName = "summary";
	const { days, from, to, site, bots } = result.model;
	const range = parseRange({ days, from, to }, now);
	if (isFailure(range)) return failed(range);
	const config = loadConfig(env);
	if (isFailure(config)) return failed(config);
	const report = await run({ range, site: site ?? null, path: null, bots, sections: SECTIONS[commandName] }, config, fetchImpl);
	if (isFailure(report)) return failed(report);
	return { status: 0, stdout: formatReport(commandName, report), stderr: "" };
}

if (import.meta.main) {
	const output = await main(process.argv.slice(2), process.env, fetch, new Date());
	process.stdout.write(output.stdout);
	process.stderr.write(output.stderr);
	process.exitCode = output.status;
}
