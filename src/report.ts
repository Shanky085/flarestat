// Each command is one base query plus a list of sections. A new command is a row here, not new query code.
import { ALL_ROWS, type Dimension, type Section } from "./query.ts";

// The dimensions that `cfwa top` accepts, by the plural word a person types.
export const TOP_DIMENSIONS = {
	paths: "path", referrers: "referrer", countries: "country", devices: "device", browsers: "browser",
} as const satisfies Record<string, Dimension>;
export type TopDimension = keyof typeof TOP_DIMENSIONS;

export type Command =
	| { name: "summary" }
	| { name: "top"; dimension: TopDimension; limit: number }
	| { name: "page"; path: string }
	| { name: "sites" };

const totals: Section = { name: "totals", groupBy: null, limit: 1 };

export function sectionsFor(command: Command): Section[] {
	switch (command.name) {
		case "summary":
			return [
				totals,
				{ name: "paths", groupBy: "path", limit: 5 },
				{ name: "referrers", groupBy: "referrer", limit: 5 },
				{ name: "countries", groupBy: "country", limit: 5 },
			];
		case "top":
			return [totals, { name: command.dimension, groupBy: TOP_DIMENSIONS[command.dimension], limit: command.limit }];
		case "page":
			return [
				totals,
				{ name: "days", groupBy: "date", limit: ALL_ROWS },
				{ name: "referrers", groupBy: "referrer", limit: 10 },
				{ name: "countries", groupBy: "country", limit: 10 },
			];
		case "sites":
			return [totals, { name: "hosts", groupBy: "host", limit: 50 }];
	}
}

// The line that ends the table when the totals come back empty.
export function emptyHint(command: Command): string {
	switch (command.name) {
		case "page":
			return `No page views matched the path ${command.path} exactly. The path must match exactly, including a trailing slash. `
				+ "Run cfwa top paths to see the recorded paths.";
		case "sites":
			return "Try a wider range with --days or --from.";
		default:
			return "Check the range and --site. Run cfwa sites to see the hosts that send data.";
	}
}
