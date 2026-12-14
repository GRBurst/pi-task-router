#!/usr/bin/env bash
# Create one GitHub issue per docs/local-mode/issue-*.md. The docs are the
# source; the issues are where the work is tracked, so a doc does not have to
# wait for a merge to be seen.
#
#   scripts/github-issues.sh              create what is missing
#   scripts/github-issues.sh --dry-run    show what would be created
#   scripts/github-issues.sh --repo OWNER/REPO
#   scripts/github-issues.sh --dir DIR    another directory of issue docs
#   scripts/github-issues.sh --label L    a label on every issue created (repeatable)
#
# An issue whose title already equals a doc's title is skipped, in any state, so
# the script is safe to run again. To change an issue afterwards, edit the doc
# and run: gh issue edit <number> --repo OWNER/REPO --body-file <doc>.
#
# Needs gh, signed in (`gh auth status`); the repository comes from the `origin`
# remote when it is a GitHub one.
set -euo pipefail

usage() { sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; }

dry=0 repo="" dir="" labels=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1; shift ;;
    --repo) repo="${2:?--repo needs OWNER/REPO}"; shift 2 ;;
    --dir) dir="${2:?--dir needs a directory}"; shift 2 ;;
    --label) labels+=("${2:?--label needs a name}"); shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

root="$(cd "$(dirname "$0")/.." && pwd)"
dir="${dir:-$root/docs/local-mode}"
[ -d "$dir" ] || { printf 'no such directory: %s\n' "$dir" >&2; exit 1; }

if [ -z "$repo" ]; then
  # An SSH or HTTPS origin of the form github.com:OWNER/REPO or
  # github.com/OWNER/REPO, with or without a .git suffix.
  repo="$(git -C "$root" remote get-url origin 2>/dev/null |
    sed -n 's#^.*github\.com[:/]\([^/]*\)/\([^/]*\)$#\1/\2#p')"
  repo="${repo%.git}"
fi
[ -n "$repo" ] || { printf 'cannot take the repository from origin; pass --repo OWNER/REPO\n' >&2; exit 1; }

command -v gh >/dev/null 2>&1 || { printf 'gh is not installed\n' >&2; exit 1; }
gh auth status >/dev/null 2>&1 ||
  { printf 'gh is not signed in: run "gh auth login", or set GH_TOKEN\n' >&2; exit 1; }

titles="$(mktemp)" existing="$(mktemp)" body="$(mktemp)"
trap 'rm -f "$titles" "$existing" "$body"' EXIT
gh issue list --repo "$repo" --state all --limit 1000 \
  --json number,title --jq '.[] | "\(.number)\t\(.title)"' >"$titles"

sha="$(git -C "$root" rev-parse --short HEAD 2>/dev/null || printf 'unknown')"
made=0 skipped=0 planned=0
for f in "$dir"/issue-*.md; do
  [ -e "$f" ] || continue
  # The title is the doc's first heading without its "Issue:" prefix; the body is
  # the doc without that heading, plus where it came from.
  title="$(awk '/^# /{sub(/^#[[:space:]]*/,""); sub(/^Issue:[[:space:]]*/,""); print; exit}' "$f")"
  [ -n "$title" ] || { printf 'skip  %s: no heading\n' "$(basename "$f")" >&2; continue; }
  number="$(awk -F'\t' -v t="$title" '$2 == t {print $1; exit}' "$titles")"
  if [ -n "$number" ]; then
    printf 'skip  #%s  %s\n' "$number" "$title"; skipped=$((skipped + 1)); continue
  fi
  if [ "$dry" = 1 ]; then
    printf 'would create  %s  (%s)\n' "$title" "$(basename "$f")"; planned=$((planned + 1)); continue
  fi
  awk 'done_ {print} !done_ && /^# /{done_ = 1}' "$f" >"$body"
  # shellcheck disable=SC2016  # the backticks are markdown, not a command
  printf '\n---\nImported from `%s` at %s.\n' "${f#"$root"/}" "$sha" >>"$body"
  args=(--repo "$repo" --title "$title" --body-file "$body")
  if [ "${#labels[@]}" -gt 0 ]; then
    for l in "${labels[@]}"; do args+=(--label "$l"); done
  fi
  url="$(gh issue create "${args[@]}")"
  printf 'created  %s  %s\n' "$url" "$title"; made=$((made + 1))
done

printf '\n%s\n' "repository $repo: $made created, $planned planned, $skipped already had an issue"
