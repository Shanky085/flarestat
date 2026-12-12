![flarestat: page views from the terminal, for you and your agents](./.github/assets/banner.svg)

# flarestat

`flarestat` reads page views and visits for a Cloudflare Web Analytics site from the GraphQL Analytics API. It prints a plain table for a person and one JSON document for a coding agent. It labels every number as exact or sampled, and it refuses a range that Cloudflare no longer holds instead of printing zero.

## Install

`flarestat` needs Node 24 or later. Node runs the TypeScript sources directly, so there is no build step. Run these commands in a clone of this repository:

```sh
npm install
npm link
```

`npm link` puts the `flarestat` command on your `PATH`. It links to the clone, so a `git pull` updates the command.

## Configuration

`flarestat` reads two environment variables.

| Variable                | Value                                                          |
| ----------------------- | -------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | An API token with the Account Analytics: Read permission.      |
| `CLOUDFLARE_ACCOUNT_ID` | The 32-character account id from the Cloudflare dashboard URL. |

When a variable is missing from the environment, `flarestat` reads it from `${XDG_CONFIG_HOME:-~/.config}/flarestat/.env`. A variable in the environment wins over the file. Keep the file at mode 600. The token is never a command-line option, so it stays out of shell history and the process list.

```sh
CLOUDFLARE_API_TOKEN=<token>
CLOUDFLARE_ACCOUNT_ID=<account id>
```

## Commands

| Command                                 | Output                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| `flarestat summary`                     | Totals, and the top 5 paths, referrers, and countries.                       |
| `flarestat views [--by day\|week]`      | Totals, and one row per UTC day or ISO week. Days with no page views show 0. |
| `flarestat top <dimension> [--limit N]` | Totals, and the top values of one dimension. The default limit is 10.        |
| `flarestat page <path>`                 | Totals, views per day, and the top 10 referrers and countries for one path.  |
| `flarestat sites`                       | Totals, and the top 50 hosts that send data.                                 |

The dimensions for `flarestat top` are `paths`, `referrers`, `countries`, `devices`, and `browsers`. A week in `flarestat views --by week` starts on Monday, and its key is the date of that Monday.

Every command accepts these options.

| Option        | Meaning                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--days N`    | Look back N days from now. The default is 7.                                                                                             |
| `--from DATE` | Start of the range.                                                                                                                      |
| `--to DATE`   | End of the range. The default is now.                                                                                                    |
| `--site HOST` | Only this host and its subdomains. `--site paulvall.dev` covers `paulvall.dev` and `www.paulvall.dev`. The default is the whole account. |
| `--bots`      | Include bot traffic. Bots are excluded by default, as in the dashboard.                                                                  |
| `--json`      | Print one JSON document on stdout and nothing on stderr.                                                                                 |
| `--help`      | Print help for `flarestat` or for one command.                                                                                           |

Examples:

```sh
flarestat summary --from 2026-09-21 --to 2026-09-22
flarestat top referrers --days 30
flarestat page /posts/josephus-problem/ --from 2026-09-01
flarestat views --by week --from 2026-09-14 --to 2026-09-27 --json
```

## Dates

- All dates are UTC.
- `--from` and `--to` take `YYYY-MM-DD` or an ISO instant with an offset, such as `2026-09-21T07:00:00Z`.
- A date-only `--to` includes that whole day. `--from 2026-09-21 --to 2026-09-22` covers 48 hours.
- `--from` without `--to` ends now.
- An end after now becomes now.
- `--days` together with `--from` or `--to` is a usage failure.

## JSON output

With `--json`, stdout holds exactly one JSON document on one line, and stderr is empty. A success looks like this:

```json
{
	"ok": true,
	"command": "top",
	"range": { "from": "2026-09-21T00:00:00.000Z", "to": "2026-09-23T00:00:00.000Z" },
	"site": null,
	"path": null,
	"bots": false,
	"sections": [
		{
			"name": "totals",
			"groupBy": null,
			"sampling": "sampled",
			"rows": [{ "key": null, "views": 580, "visits": 70, "sampleInterval": 16.571428571428573 }]
		},
		{
			"name": "paths",
			"groupBy": "path",
			"sampling": "sampled",
			"rows": [
				{ "key": "/posts/we-need-time-to-assimilate/", "views": 520, "visits": 40, "sampleInterval": 17.93103448275862 }
			]
		}
	],
	"warnings": [{ "code": "sampled", "message": "Numbers are estimates from a sample of recorded page views." }]
}
```

- `range` is half-open. It includes `from` and excludes `to`.
- The first section is always `totals`, with `groupBy` equal to `null` and at most one row.
- `sampling` is `exact` when every row has `sampleInterval` 1, `sampled` otherwise, and `none` when the API returned no rows.
- `sampleInterval` is the number of page views that each recorded event stands for. It is `null` on a day that `flarestat views` filled with zeros.
- `warnings` holds zero or more of `sampled`, `coarse_sample`, and `no_rows`.

A failure looks like this:

```json
{
	"ok": false,
	"error": {
		"code": "range_unreachable",
		"message": "Cloudflare keeps 184 days. The earliest reachable instant is 2026-06-11T16:00:00.000Z.",
		"hint": "Use a --from on or after 2026-06-12."
	}
}
```

`error.hint` is present only when `flarestat` has a next step to suggest.

## Exit statuses

| Exit | `error.code`        | When                                                                      |
| ---- | ------------------- | ------------------------------------------------------------------------- |
| 0    | none                | Success, including a result with no rows.                                 |
| 1    | `api`, `network`    | The API returned an error or an unknown shape, or the request failed.     |
| 2    | `usage`             | Bad arguments, a bad date, or a range that ends before it starts.         |
| 3    | `auth`              | The token or the account id is missing, or Cloudflare rejected them.      |
| 4    | `range_unreachable` | The range starts more than 184 days ago, or Cloudflare refused the range. |

## Limits

- Cloudflare keeps 184 days of history. A range that starts earlier fails with exit 4 before `flarestat` sends a request.
- Most numbers are estimates. Cloudflare records every page view for about the last week and a sample of about 1 in 10 before that. The server picks the sample rate for each query, so the same days can come back exact in a narrow range and sampled in a wide one.
- A coarse sample can return no rows for a range that has traffic. `flarestat` then prints the `no_rows` warning, not zero.
- `flarestat page` matches the path exactly. `/posts/josephus-problem` and `/posts/josephus-problem/` are different paths. Run `flarestat top paths` to see the recorded paths.
- Cloudflare answers at most 93 days per request. `flarestat` splits a longer range into requests of 93 days or fewer and merges the results.
- Each grouped section returns at most 10000 groups per 93 days. A dimension with more groups is cut off.

## Use from a coding agent

- Pass `--json` and parse stdout as one JSON document.
- Run each `flarestat` command on its own, with no `;`, `&&`, or pipe, and branch on `ok` and `error.code`. `range_unreachable` means the data is out of reach, not zero.
- Read `sampling` and `warnings` before you quote a number. Say "about" for a `sampled` number.
- Treat a `no_rows` warning as unknown. Retry a few minutes later before you report zero traffic.
- A visit is a page view whose referrer is another site. Page views that a visitor reaches from inside the site have 0 visits.

The skill in `skills/flarestat/SKILL.md` gives an agent the same rules.

## Reference probe

`scripts/probe.sh <from> <to> [graphql-dimension]` sends one raw GraphQL request with `curl` and prints one line per row. Use it to check `flarestat` against the API, for example `scripts/probe.sh 2026-09-21T00:00:00Z 2026-09-23T00:00:00Z requestPath`.
