// Each command is one base query plus a list of sections. A new command is a row here, not new query code.
import type { Section } from "./query.ts";

export type CommandName = "summary";

export const SECTIONS: Record<CommandName, Section[]> = {
	summary: [
		{ name: "totals", groupBy: null, limit: 1 },
		{ name: "paths", groupBy: "path", limit: 5 },
		{ name: "referrers", groupBy: "referrer", limit: 5 },
		{ name: "countries", groupBy: "country", limit: 5 },
	],
};
