#!/usr/bin/env bash
# Interleaved cold wall time: the raw probe against a command, for the same instants.
# Usage: scripts/bench.sh <rounds> <from> <to> -- <command...>
# Each round runs the probe, then the command, each as a fresh process with output discarded.
# A nonzero exit counts as an error.
{ set +x; } 2>/dev/null # never trace: the probe expands the token
set -euo pipefail

usage() { echo "usage: $0 <rounds> <from> <to> -- <command...>" >&2; exit 2; }
[[ $# -ge 5 && $1 =~ ^[1-9][0-9]*$ && $4 == "--" ]] || usage
rounds=$1 from=$2 to=$3
shift 4
probe="$(cd "$(dirname "$0")" && pwd)/probe.sh"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

# Prints "<seconds> <0|1>" for one run of the given argv.
timeit() {
  perl -MTime::HiRes=time -e '
    open(my $report, ">&", \*STDOUT) or die;
    open(STDOUT, ">", "/dev/null") or die;
    open(STDERR, ">", "/dev/null") or die;
    my $t = time;
    my $rc = system(@ARGV);
    printf $report "%.3f %d\n", time - $t, $rc == 0 ? 0 : 1;
  ' -- "$@"
}

for ((i = 0; i < rounds; i++)); do
  timeit "$probe" "$from" "$to" >> "$out/probe"
  timeit "$@" >> "$out/command"
done

median() { sort -n "$1" | awk '{ t[NR] = $1 } END { print NR % 2 ? t[(NR + 1) / 2] : (t[NR / 2] + t[NR / 2 + 1]) / 2 }'; }
summary() { # $1 = label, $2 = file of "<seconds> <error>" lines
  sort -n "$2" | awk -v label="$1" -v median="$(median "$2")" '
    { t[NR] = $1; errors += $2 }
    END { printf "%-8s median %.3f s  range %.3f to %.3f s  errors %d/%d\n", label, median, t[1], t[NR], errors, NR }'
}
echo "command: $*"
summary probe "$out/probe"
summary command "$out/command"
awk -v p="$(median "$out/probe")" -v c="$(median "$out/command")" 'BEGIN { printf "gap      %+.3f s (command median minus probe median)\n", c - p }'
uptime
