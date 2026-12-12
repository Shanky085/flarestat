// Pure query model: the types every command shares, range parsing, and the GraphQL document.
// Nothing here touches the environment, the clock, or the network.

export const DIMENSIONS = {
	date: "date", path: "requestPath", referrer: "refererHost", country: "countryName",
	host: "requestHost", device: "deviceType", browser: "userAgentBrowser",
} as const;
export type Dimension = keyof typeof DIMENSIONS;

export const MAX_CHUNK_DAYS = 93;
export const DEFAULT_DAYS = 7;
const DAY_MS = 86_400_000;

// Half-open [from, to) in UTC. Only parseRange returns a Range. Only splitRange returns a Chunk.
export type Range = { readonly from: Date; readonly to: Date } & { readonly __brand: "Range" };
export type Chunk = { readonly from: Date; readonly to: Date } & { readonly __brand: "Chunk" };

export type Section = { name: string; groupBy: Dimension | null; limit: number };
export type Query = {
	range: Range;
	site: string | null; // a host and its subdomains
	path: string | null; // exact requestPath
	bots: boolean; // false adds bot: 0
	sections: Section[];
};

export type Row = { key: string | null; views: number; visits: number; sampleInterval: number | null };
export type Sampling = "exact" | "sampled" | "none";
export type SectionResult = { name: string; groupBy: Dimension | null; sampling: Sampling; rows: Row[] };
export type Warning = { code: "sampled" | "coarse_sample" | "no_rows"; message: string };
export type Report = { query: Query; sections: SectionResult[]; warnings: Warning[] };

export type Failure = {
	code: "usage" | "auth" | "range_unreachable" | "api" | "network";
	message: string;
	hint?: string;
};

export function isFailure(value: object): value is Failure {
	return "code" in value;
}

export type RangeInput = { days?: number | undefined; from?: string | undefined; to?: string | undefined };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// A date-only --to includes that whole UTC day, so it ends at the next midnight.
function parseInstant(text: string, flag: "--from" | "--to"): Date | Failure {
	if (DATE_ONLY.test(text)) {
		const day = new Date(`${text}T00:00:00.000Z`);
		if (!Number.isNaN(day.getTime()) && day.toISOString().startsWith(text)) {
			return flag === "--to" ? new Date(day.getTime() + DAY_MS) : day;
		}
	} else if (INSTANT.test(text)) {
		const instant = new Date(text);
		if (!Number.isNaN(instant.getTime())) return instant;
	}
	return {
		code: "usage",
		message: `${flag}: "${text}" is not a date.`,
		hint: "Use YYYY-MM-DD or an ISO instant with an offset, such as 2026-09-21T07:00:00Z.",
	};
}

export function parseRange(input: RangeInput, now: Date): Range | Failure {
	if (input.days !== undefined && (input.from !== undefined || input.to !== undefined)) {
		return { code: "usage", message: "--days cannot be combined with --from or --to." };
	}
	const to = input.to === undefined ? now : parseInstant(input.to, "--to");
	if (isFailure(to)) return to;
	const from = input.from === undefined
		? new Date(to.getTime() - (input.days ?? DEFAULT_DAYS) * DAY_MS)
		: parseInstant(input.from, "--from");
	if (isFailure(from)) return from;
	if (from.getTime() >= to.getTime()) {
		return { code: "usage", message: `The range ends before it starts: ${from.toISOString()} to ${to.toISOString()}.` };
	}
	return { from, to } as Range;
}

export function splitRange(range: Range): Chunk[] | Failure {
	if (range.to.getTime() - range.from.getTime() > MAX_CHUNK_DAYS * DAY_MS) {
		return { code: "range_unreachable", message: `One request covers at most ${MAX_CHUNK_DAYS} days.` };
	}
	return [{ from: range.from, to: range.to } as Chunk];
}

type Filter = {
	datetime_geq: string;
	datetime_lt: string;
	bot?: 0;
	requestPath?: string;
	OR?: [{ requestHost: string }, { requestHost_like: string }];
};
export type GraphQLRequest = { query: string; variables: { accountTag: string; filter: Filter } };

// The response key that holds section i.
export const alias = (i: number) => `s${i}`;

// User text travels only in variables. The document holds dimension names from DIMENSIONS and integers.
export function compile(query: Query, chunk: Chunk, accountTag: string): GraphQLRequest {
	const selections = query.sections.map((section, i) => {
		if (section.groupBy === null) {
			return `${alias(i)}: rumPageloadEventsAdaptiveGroups(limit: ${section.limit}, filter: $filter) { count sum { visits } avg { sampleInterval } }`;
		}
		const order = section.groupBy === "date" ? "date_ASC" : "count_DESC";
		return `${alias(i)}: rumPageloadEventsAdaptiveGroups(limit: ${section.limit}, filter: $filter, orderBy: [${order}]) `
			+ `{ count sum { visits } avg { sampleInterval } dimensions { key: ${DIMENSIONS[section.groupBy]} } }`;
	});
	const filter: Filter = { datetime_geq: chunk.from.toISOString(), datetime_lt: chunk.to.toISOString() };
	if (!query.bots) filter.bot = 0;
	if (query.path !== null) filter.requestPath = query.path;
	if (query.site !== null) filter.OR = [{ requestHost: query.site }, { requestHost_like: `%.${query.site}` }];
	return {
		query: `query ($accountTag: String!, $filter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject) `
			+ `{ viewer { accounts(filter: { accountTag: $accountTag }) { ${selections.join(" ")} } } }`,
		variables: { accountTag, filter },
	};
}

function samplingOf(rows: Row[]): Sampling {
	if (rows.length === 0) return "none";
	return rows.every((row) => row.sampleInterval === 1) ? "exact" : "sampled";
}

export function toSectionResults(sections: Section[], rows: Row[][]): SectionResult[] {
	return sections.map((section, i) => {
		const sectionRows = rows[i] ?? [];
		return { name: section.name, groupBy: section.groupBy, sampling: samplingOf(sectionRows), rows: sectionRows };
	});
}

const COARSE_INTERVAL = 100;

export function warningsFor(results: SectionResult[]): Warning[] {
	const warnings: Warning[] = [];
	if (results.some((result) => result.sampling === "sampled")) {
		warnings.push({ code: "sampled", message: "Numbers are estimates from a sample of recorded page views." });
	}
	const coarsest = Math.max(0, ...results.flatMap((result) => result.rows.map((row) => row.sampleInterval ?? 0)));
	if (coarsest >= COARSE_INTERVAL) {
		warnings.push({
			code: "coarse_sample",
			message: `Some numbers come from a coarse sample, about 1 in ${Math.round(coarsest)} page views recorded, and can be far off. Retry in a few minutes.`,
		});
	}
	if (results.some((result) => result.groupBy === null && result.rows.length === 0)) {
		warnings.push({
			code: "no_rows",
			message: "The API returned no rows. This is not proof of zero traffic: a coarse sample can return nothing "
				+ "for a range that has traffic. Retry in a few minutes before reporting zero.",
		});
	}
	return warnings;
}
