---
title: Cheatsheet
parent: The failure pipeline
grand_parent: Features
nav_order: 2
---

# Failure pipeline cheatsheet

## The chain

| Flag | Needs | Writes or does |
| --- | --- | --- |
| `Find Issue` | nothing | `found-issue/MM-DD-YYYY/found-issue.md` |
| `Resolve Issue` | Find Issue | `proposed-solution/MM-DD-YYYY/proposed-solution.prompt.md` |
| `Commit Solution` | Resolve Issue, Local Repository | a worktree and the branch `resolve-issue-<alias>` |
| `Local Commit` | Commit Solution | the commit |
| `Remote Push` | Local Commit | `git push origin refs/heads/<branch>:refs/heads/<branch>` |
| `Make PR` | Remote Push | `gh pr create` against the upstream base |

## Commands

| Line | What it does |
| --- | --- |
| `auto-check resolve --propose` | Ask the assistant for the plan. |
| `auto-check resolve --issue` | Apply it on a branch, in a worktree, and commit. |
| `auto-check resolve --issue --push` | And push the branch to your fork. |
| `auto-check resolve --pr` | Open the pull request, or write the text to open it later. |
| `auto-check resolve --pr --push` | Push first, then open it. |
| `auto-check resolve <step> --dry-run` | Print every command, change nothing. |
| `auto-check resolve --tool-issue` | Ask whether the newest run that did not pass failed because of auto-check, and report it when `toolIssues.report` is on. |
| `auto-check resolve --tool-issue --result <run folder>` | The same, for another run: a path, or a folder name under `results/`. |
| `auto-check resolve --tool-issue --dry-run` | Write the prompt only. |
| `auto-check tool-issues [<number>] [--open] [--lines] [--json]` | The tool issues this machine reported. |
| `auto-check` | Show whether a failure is open. |

## When the cause is auto-check itself

| Asked when | All of these |
| --- | --- |
| Started by | the schedule (`run --scheduled`) |
| Outcome | `fail` or `error`, not simulated |
| Repeat | no |
| Setting | `toolIssues.report` true |
| Skipped | the newest record names an open issue, with the same failing checks: `still #<n>` |

| Owner | The fix belongs in |
| --- | --- |
| `auto-check` | auto-check: the kit, the runner, or a prompt, template, or skill checks follow. Wins over `check`. |
| `check` | the test folder alone |
| `subject` | the code under test |
| `machine` | this machine or the host app |
| `unknown` | nobody can tell |

| Line | Means |
| --- | --- |
| `Tool issue: opened #<n> <url>` | a new issue |
| `Tool issue: commented on #<n> <url>` | the same cause as an open issue |
| `Tool issue: still #<n>` | nothing asked |
| `Tool issue: none, the cause is in the <owner> (<file>)` | another owner, nothing sent |
| `Tool issue: not sent: <problem>` | refused or failed; send later with `resolve --tool-issue` |
| `Tool issue: not decided: <reason>` | no answer |
| `Proposed solution: not asked, the cause is in auto-check (#<n>)` | a `fail` placed in auto-check skips Resolve Issue |

| `tool-issues` option | What it does |
| --- | --- |
| `<number>` | only that issue |
| `--open` | only the open ones, after one GitHub call |
| `--json` | the records as JSON |
| `--lines` | `<number> <test folder path>`, oldest issue first |
| `--root <folder>` | another root |

## Files

| Path | Written by |
| --- | --- |
| `found-issue/MM-DD-YYYY/found-issue.md` | a failing run with Find Issue |
| `found-issue/MM-DD-YYYY/found-issue-2.md` | a second, different failure the same day |
| `proposed-solution/MM-DD-YYYY/proposed-solution.prompt.md` | `--propose` |
| `.../resolve/resolve-issue.prompt.md` | `--issue` |
| `.../resolve/commit-message.txt` | the assistant, for `--issue` |
| `.../resolve/resolve-issue.summary.md` | the assistant, for `--issue` |
| `.../resolve/pr-title.txt`, `pr-body.md` | the assistant, for `--pr` |
| `.../resolve/pull-request.md`, `patch.diff` | `--pr` without Make PR |
| `resolve-worktree/` | `--issue`, removed when it is done |
| `tool-issue/MM-DD-YYYY/tool-issue.prompt.md` | a scheduled failure with `toolIssues.report`, or `--tool-issue` |
| `.../tool-issue.md` | the assistant: the owner, and `duplicateOf` |
| `.../issue-title.txt`, `issue-body.md` | the assistant, for a new tool issue |
| `.../issue-comment.md` | the assistant, for an open tool issue with the same cause |
| `state.json` `toolIssues` | the record, newest first, at most 20 |

## The report

| Section | Holds |
| --- | --- |
| Check | Test folder, pull request, kind, watched paths. |
| Run | Finished at, outcome, exit code, code under test, result file, signature. |
| Observed and expected | Failed assertions, failed comparisons, captures beside the baseline. |
| What changed since the last pass | Upstream commits, machine differences, installed copy differences. |
| Context | What `context.md` says. |
| Your task | The ask for the plan. |

## Signatures

| Event | Effect |
| --- | --- |
| Same signature as the open failure | Repeat: no new report, no new notification. |
| New upstream commit, or a changed machine | New signature: a new report. |
| A pass | The open report is closed. |
| `--simulate-fail` | Its own memory under `state.simulated`, and the real history untouched. |

## Branch names

| Setting | Default |
| --- | --- |
| `repos.branchPrefix` | `resolve-issue-` |
| Name | `<prefix><alias>`, numbered when taken: `-2`, `-3` |
| Starts from | `<upstreamRemote>/<base>`, fetched first |
| Pushed to | `repos.originRemote`, only when it is a fork, never with force |
