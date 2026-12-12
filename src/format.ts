// Renders a Report or a Failure as plain text for a person. No colour, no escape sequences.
import type { Failure, Report, Row, SectionResult } from "./query.ts";

const instant = (date: Date) => date.toISOString().replace(".000Z", "Z");

function samplingWords(section: SectionResult): string {
	if (section.sampling === "none") return "no rows returned";
	if (section.sampling === "exact") return "exact, every page view recorded";
	return `sampled, about 1 in ${Math.round(recordedInterval(section.rows))} page views recorded`;
}

// The interval of the section as a whole: total views over the number of recorded events.
function recordedInterval(rows: Row[]): number {
	const views = rows.reduce((sum, row) => sum + row.views, 0);
	const recorded = rows.reduce((sum, row) => sum + row.views / (row.sampleInterval ?? 1), 0);
	return recorded === 0 ? 1 : views / recorded;
}

function table(section: SectionResult): string[] {
	const header = [section.name, "views", "visits"];
	const body = section.rows.map((row) => [row.key === null || row.key === "" ? "(none)" : row.key, String(row.views), String(row.visits)]);
	const widths = header.map((cell, i) => Math.max(cell.length, ...body.map((r) => r[i]!.length)));
	const line = (cells: string[]) =>
		cells.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join("  ").trimEnd();
	return [`${line(header)}    ${samplingWords(section)}`, ...body.map(line)];
}

export function formatReport(command: string, report: Report): string {
	const { query } = report;
	const lines = [
		`cfwa ${command}  ${instant(query.range.from)} to ${instant(query.range.to)} UTC  site: ${query.site ?? "all"}  bots: ${query.bots ? "included" : "excluded"}`,
	];
	for (const section of report.sections) {
		lines.push("");
		if (section.groupBy === null) {
			const totals = section.rows[0];
			// An empty answer is not zero traffic, so it never prints as 0.
			lines.push(totals === undefined
				? "no rows returned, see the warning below"
				: `${totals.views} page views, ${totals.visits} visits    ${samplingWords(section)}`);
		} else {
			lines.push(...table(section));
		}
	}
	if (report.warnings.length > 0) lines.push("");
	for (const warning of report.warnings) lines.push(`warning: ${warning.message}`);
	return `${lines.join("\n")}\n`;
}

export function formatFailure(failure: Failure): string {
	return `error: ${failure.message}\n${failure.hint === undefined ? "" : `hint: ${failure.hint}\n`}`;
}
