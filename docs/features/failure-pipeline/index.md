---
title: The failure pipeline
parent: Features
nav_order: 7
has_children: true
---

# The failure pipeline

What happens after a run fails, and how far it goes, is decided by the flags in that test's own `context.md`. Nothing in the chain happens unless the flag above it is on.
{: .fs-5 .fw-300 }

```text
Find Issue -> Resolve Issue -> Commit Solution -> Local Commit -> Remote Push -> Make PR
```

## Find Issue: the failure report

A failing run with `Find Issue: true` writes `found-issue/MM-DD-YYYY/found-issue.md`, in local time. It is written for an AI coding assistant and reads fine for a person:

- **Check**: the test folder, the pull request, its kind, and the watched paths.
- **Run**: when it finished, the outcome and exit code, the code under test, the result file, and the failure signature.
- **Observed and expected**: the assertions that failed, the comparisons that failed, and this run's captures beside the baseline's.
- **What changed since the last pass**: the upstream commits that touched the watched paths, the machine settings that differ (operating system build, Node.js, browser, tools, desktop app version), and, when the subject has an installed copy, the files where it differs from the code under test.
- **Context**: what `context.md` says about the change.
- **Your task**: an ask to find the cause and write the plan that fixes it.

With `Find Issue: false`, a failing run says so and writes nothing:

```text
Failure report: not written. Set Find Issue to true in context.md to keep one.
```

### Repeats

A failure with the same signature as the open one is a repeat. The signature covers what failed, the upstream commit, and the machine fingerprint, so a new commit or a changed machine makes a new signature. A repeat writes no new report and sends no new notification:

```text
Failure report: unchanged, found-issue/02-03-2026/found-issue.md
Notification: already notified for this failure.
```

The first pass after a failure closes the open report.

### Two failures in one day

A second failure on the same day, for a different reason, numbers its report: `found-issue-2.md`, with `proposed-solution-2.prompt.md` beside it. The day folder keeps them in order.

## Resolve Issue: the plan

With `Resolve Issue: true`, a real failure that is not a repeat asks the assistant for `proposed-solution/MM-DD-YYYY/proposed-solution.prompt.md`. The assistant reads the report, the captures, the code under test, and your clone, and changes none of them.

The plan has a shape the tool checks, because another assistant has to carry it out:

- Frontmatter with a one-line description, and a title.
- An opening paragraph that names the `CONTINUE? Y or N` and `TASK COMPLETE!` markers, so the plan can be run phase by phase.
- **Evaluation**, with **Root cause** and **Ruled out**.
- **Decisions**, each with its recommended option ticked, or a line saying there are none.
- **Phases**, each ending with checks.

When parts are missing, the assistant gets one repair round. To ask for a plan by hand, for the open failure:

```sh
auto-check resolve --propose
```

A simulated failure never asks for a plan on its own:

```text
Proposed solution: not asked for a simulated failure. Run auto-check resolve with --propose to try it.
```

## Commit Solution: the fix branch

With `Commit Solution: true` and `Local Commit: true`, the plan is applied in your clone, on a branch of its own, in a git worktree:

1. The clone and its remotes are found: the remote that points at the pull request's repository, which the branch starts from, and `origin`, which must be your fork for anything to be pushed.
2. The newest base branch is fetched from that remote.
3. A worktree is added under the test folder, on a new branch `resolve-issue-<alias>`, from the fetched base. A name that is taken gets a number: `resolve-issue-demo-app-2`.
4. The contributing guide of the clone is read, and what it asks for is passed to the assistant, which makes the change in the worktree, runs the repository's checks, and writes the commit message.
5. The commit message and every added line are scanned for local data. Anything found stops the commit, and the changes stay staged in the worktree for you to look at.
6. The commit is made, with a sign-off when the contributing guide asks for one.
7. The worktree is removed. The branch stays in your clone.

Your own checkout, your branch, and your files are never touched, and the clone is never left on another branch.

```sh
auto-check resolve --issue
auto-check resolve --issue --dry-run
```

A dry run changes nothing and prints every command it would run, plus anything that would stop a real run, such as a failure that was simulated or a plan that has not been written yet.

## Remote Push and Make PR

With `Remote Push: true`, the branch is pushed to `origin`, only to your fork, and never with force. With `Make PR: true`, the assistant writes the pull request title and body, both are scanned for local data, and `gh` opens the pull request against the upstream base branch from your fork's branch.

Without `Make PR`, the tool writes `proposed-solution/MM-DD-YYYY/resolve/pull-request.md` with the title, the body, the branch, the compare link, the exact `git push` and `gh pr create` commands, and the contributing guide's checklist, plus `patch.diff`. You open it when you are ready.

```sh
auto-check resolve --pr
auto-check resolve --pr --push
auto-check resolve --pr --dry-run
```

## When the cause is auto-check itself

Some failures belong to neither the check nor the code under test. A check follows what auto-check taught it, through the check kit, the runner, the prompts, the templates, and the skills, so when that teaching is wrong, every check built on it fails the same way. With `toolIssues.report` on, a scheduled run that fails asks the test's own assistant where the fix belongs, and reports auto-check's share as an issue on auto-check's own repository.

```sh
auto-check config set toolIssues.report true
```

The switch is per user, so it covers every test folder on the machine. Issues go to the repository in auto-check's own `package.json` (`https://github.com/jhauga/automate-merged-pr-check/issues` for this one), or to the one `toolIssues.repository` names, such as `acme/demo-tool` for a fork. See [Configuration](../configuration/index.md).

### What is asked

The step runs after the notification, and only for a run that:

- was started by the schedule (`auto-check run --scheduled`), not by hand;
- is real, not made with `--simulate-fail`;
- ended `fail` or `error`;
- is not a repeat of the open failure;
- finds `toolIssues.report` true.

When the test's newest tool issue is still open and the same checks failed again, nothing is asked: `Tool issue: still #12`. So one cause gets one report, not a comment every night.

The assistant reads the run's `result.json`, the end of its `run.log`, and its captures; what changed since the last pass; the check's code and auto-check's own source; auto-check's version and the check kit's; the newest outcome and error of every other test folder under the root; and the open tool issues. It changes none of them, and answers with one owner:

| Owner | The fix belongs in |
| --- | --- |
| `auto-check` | auto-check: a change there would stop this failure in every check that uses what failed, such as the kit, the runner, or a prompt or template that checks follow. This wins even when the test folder also needs a change. |
| `check` | The test folder's own code or settings, alone. |
| `subject` | The code under test. |
| `machine` | This machine or the host app, with nothing for auto-check to do. |
| `unknown` | Nobody can tell from the evidence. |

`auto-check` is the answer only when the failure would have happened with the code under test unchanged, as when other checks that share auto-check's kit, runner, or prompts fail the same way at the same step. When an upstream commit in the watched paths changed what the check observes, the check did its job, and the owner is `subject`, even when the assertion could have been looser.

For a `fail` placed in auto-check, Resolve Issue does not ask for a plan, since the fix is not in the code under test:

```text
Proposed solution: not asked, the cause is in auto-check (#12)
```

Any other owner leaves Resolve Issue as it was.

### One issue per cause

The assistant sees the open tool issues: those that carry the label, opened by the account `gh` is signed in as. Nobody else's issue text reaches it. When one has the same cause, the assistant answers with its number, and auto-check comments on that issue instead of opening another. So when two tests fail the same night for the same reason, the first opens #12 and the second comments on #12.

### What goes out

Only public text. The assistant writes the title, what happened, where in auto-check it fails, and how to see it. auto-check adds an Environment section from facts (its version and the kit's, the platform, Node.js, the assistant and model, the host app and its version, the check's kind) and a hidden marker line that holds a signature of what failed.

Before anything is sent, the title, the body, or the comment gets the checks every outbound text gets (see [Safety](../safety/index.md#text-that-leaves-your-machine)), and is also refused when it holds:

- a GitHub link, or an `owner/repo#<n>` reference, outside auto-check's repository;
- an `@` mention outside code;
- the repository under test, named in any form.

So a tool issue never links to, or notifies, anyone else's repository or account. A bare `#12` means an issue of auto-check's own repository, and passes. A repository without the label gets it first, described as "Reported by auto-check from a scheduled check".

### The lines

The step prints one line, in the run summary, in `logs/schedule.log`, and in `result.json` under `followUp`:

| Line | Means |
| --- | --- |
| `Tool issue: opened #12 <url>` | A new issue. |
| `Tool issue: commented on #12 <url>` | The same cause as an open issue. |
| `Tool issue: still #12` | Nothing asked: the open issue covers the same failure. |
| `Tool issue: none, the cause is in the subject (tool-issue/MM-DD-YYYY/tool-issue.md)` | Another owner. Nothing is sent, and the answer is kept. |
| `Tool issue: not sent: <problem>` | The text checks or `gh` stopped it. The files stay, for `auto-check resolve --tool-issue` to send later. |
| `Tool issue: not decided: <reason>` | No answer in the right shape, the open issues could not be read, or the time ran out. |

Nothing in the step changes the run's outcome or its exit code. The assistant has 30 minutes, its repair round included.

### By hand

A run you start yourself never reports on its own. Ask with `resolve --tool-issue`:

```sh
auto-check resolve --tool-issue                                # the newest run that did not pass
auto-check resolve --tool-issue --result 2026-12-09T03-30-02   # a run of your choice
auto-check resolve --tool-issue --dry-run                      # write the prompt only
```

With `toolIssues.report` false, it writes the answer and prints the `gh` commands it would run, sending nothing:

```text
Not sent: toolIssues.report is false.
It would run:
  gh label create auto-check-report --repo acme/demo-tool ...  (only when acme/demo-tool lacks the label)
  gh issue create --repo acme/demo-tool --label auto-check-report --title ... --body-file ...
```

`auto-check tool-issues` lists what this machine reported, from the records of every test folder under the root:

```text
Issue  State  Action     Test folder                 Date        Title
#12    open   opened     automate-pr-sample-canvas   2026-12-09  The capability ladder teaches an exact model label
```

| Option | What it does |
| --- | --- |
| `<number>` | Only that issue. |
| `--open` | Only the issues still open, after one GitHub call. |
| `--json` | The records as JSON. |
| `--lines` | `<number> <test folder path>`, one line per issue and test folder, oldest issue first, for scripts. |
| `--root <folder>` | Read another root. |

The record is the test folder's own: `state.json` keeps the newest 20 under `toolIssues`, and `tool-issue/MM-DD-YYYY/` keeps the prompt, the answer, and the text that was sent.

## Doing it by hand

Every step is available on its own, whatever the flags say, so you can run the chain once without turning it on for every night:

```sh
auto-check resolve --propose          # ask for the plan
auto-check resolve --issue            # apply it on a branch
auto-check resolve --issue --push     # and push the branch
auto-check resolve --pr               # open the pull request, or write the text
auto-check resolve --tool-issue       # ask whether the cause is in auto-check
```

Each one works on the open failure of that test folder, which `auto-check` lists as `Open failure`. `--tool-issue` works on the newest run that did not pass, or the one `--result` names.

## What the folders look like

```text
automate-pr-demo-app/
  found-issue/
    02-03-2026/
      found-issue.md
  proposed-solution/
    02-03-2026/
      proposed-solution.prompt.md
      resolve/
        resolve-issue.prompt.md
        commit-message.txt
        resolve-issue.summary.md
        pull-request.prompt.md
        pr-title.txt, pr-body.md
        pull-request.md, patch.diff
  tool-issue/
    02-03-2026/
      tool-issue.prompt.md
      tool-issue.md
      issue-title.txt, issue-body.md   or issue-comment.md
```

These folders hold local paths, so a test folder's `.gitignore` keeps them out of version control.
