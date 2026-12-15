# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0-alpha.0.2.4] - 2026-12-15

### Fixed

- Host app checks no longer report that a new conversation did not open its
  canvas when the app opens that canvas as another page in a view browser it
  already runs, with no new profile folder. Checks found a new view only by a
  profile folder that was not there before. The check kit gains
  `embeddedViews`, which lists the view browsers a host app runs with their
  page targets, and `waitForEmbeddedView`, which finds the view a prompt opens
  by its page target: in a new browser, as a new page in a browser already
  running, or loaded again in a page the app already had. When no view opens,
  its error lists the view browsers and page targets from before and after the
  prompt. The capability ladder and the write-check skill have host app checks
  find the view through the kit. (#4)

## [1.0.0-alpha.0.2.3] - 2026-12-13

### Fixed

- Host app checks no longer fail their `color-sample` comparison when the
  app's side panel is wider or narrower than it was for the baseline. The
  embedded view took the panel's size, so a capture showed more or less of
  the scene, and that alone moved its palette past the threshold. The check
  kit gains `pinView`, which holds an embedded view at a fixed size and a
  device scale factor of 1 over the DevTools Protocol until the check lets it
  go. The capability ladder, the harness contract, and the write-check skill
  have host app checks assert that the drawing surface fills the panel at its
  real size, then pin the view before each capture. A `color-sample` result
  for a capture of another size than its baseline now names both sizes. (#3)

## [1.0.0-alpha.0.2.2] - 2026-12-12

### Fixed

- Host app checks no longer end in an error after a start of the app that
  opened no debugging port, with "no DevToolsActivePort written after the
  launch". `attachHostApp` in the check kit takes the check's own `launch`
  function, with `launchAttempts` and `portWaitMs`, and launches such a start
  again instead of waiting it out. Each extra launch is noted in the run's
  result, and the error after the last one says how many launches were tried
  and what the profile folder showed. The kit gains `waitForProfileRelease`
  and `profileLock`, so a check waits until the browser of the app it just
  closed has let go of the interface's profile folder before it launches the
  app. The capability ladder and the write-check skill have host app checks
  use both, and print the kit's log lines into the run's log. (#2)

## [1.0.0-alpha.0.2.1] - 2026-12-10

### Fixed

- Host app checks no longer fail at random with "Target page, context or
  browser has been closed" when the app replaces its interface page, restarts
  the browser behind it, or quits and starts again to apply an update, after
  its controls first showed. The check kit gains `attachHostApp`, whose
  `page()` always yields the live interface page and whose `step(fn)` runs a
  step once more when its page closed under it, with `readDevToolsPort`,
  `devToolsVersion`, and `isClosedError`. An app that quits and does not start
  again ends the layer with an error that says so. The capability ladder and
  the write-check skill now have host app checks attach through it. (#1)

## [1.0.0-alpha.0.2.0] - 2026-12-09

### Added

- `toolIssues.report`, off by default, with `toolIssues.repository` and
  `toolIssues.label` in the settings. With it on, a scheduled run that fails or
  ends in an error, and is not a repeat, asks the test's own assistant where
  the fix belongs: `auto-check`, `check`, `subject`, `machine`, or `unknown`.
  The assistant reads the run, the check, auto-check's own source, and the
  newest outcome of every other test folder under the root.
- When the cause is in auto-check, the run opens an issue on auto-check's own
  repository, or comments on the open issue with the same cause, and records
  it in the test folder's `state.json`. The triage and the text stay in
  `tool-issue/MM-DD-YYYY/`, and the run summary says what happened in one
  `Tool issue:` line.
- Tool issues carry the label `auto-check-report`, made on first use, and an
  Environment section auto-check writes from facts.
- `auto-check resolve --tool-issue`, with `--result <run folder>` and
  `--dry-run`, asks by hand. With `toolIssues.report` off it prints the `gh`
  commands it would run, and sends nothing.
- `auto-check tool-issues`, with `<number>`, `--open`, `--lines`, `--json`, and
  `--root`, lists the tool issues the test folders recorded.
- `auto-check doctor` reports whether tool issues are on, where they go, and
  whether `gh` can send them.
- `npm run leak-scan` scans the files git would ship for local data, en and em
  dashes, and stray carriage returns. It reads the names it looks for from the
  machine and the settings each time it runs.

### Changed

- A scheduled failure that the triage places in auto-check no longer asks for
  a proposed solution in the upstream clone.
- Text that goes to auto-check's own repository is refused when it links to,
  or references, another repository, mentions an account with `@`, or names
  the repository under test.
- `auto-check config set` takes `null` for a setting whose default is `null`.

## [1.0.0-alpha.0.1.1] - 2026-12-09

### Added

- The check kit chooses the model a host app check drives: `scanMenuItems`
  reads every model the app's picker offers, models in nested groups and their
  prices included, and `ctx.chooseModel` picks one.
- `models.byPrice` (`low`, `mid`, `high`) in `check.config.json`, used alone or
  when the app does not offer `models.testDriver`. New host app checks start
  with `low`.
- `models.useFallbackModel`, with `models.fallbackModel` and
  `models.fallbackMethod` (`version`, or `model: <family>-low` or `-high`),
  tried before `models.byPrice`.
- A run records which model drove the app and why in `result.json`, and its
  summary says so when a fallback chose it.

### Changed

- The check contract validates `models` and names a kebab-case key by its
  camelCase spelling.
- The capability ladder and the write-check skill have checks choose through
  the kit instead of matching a label of their own.
- The check kit is two files in `.auto-check/`.

### Fixed

- A host app check stopped with an error when the app's model menu changed: a
  label that gained a price or a badge, a model moved into a group, or another
  way of marking the checked model. Choosing through the kit finds the model,
  and when nothing fits, the error lists what the app offers.

## [1.0.0-alpha.0.1.0] - 2026-10-19

### Added

- `test-configuration.md` in every test folder, beside `context.md`: how many
  run folders the test keeps, whether a scheduled run is skipped while the
  newest run failed, and the test's own notification switch, outcomes, and
  email account. A new test folder starts with seven runs kept, scheduled runs
  skipped after a failure, and no notifications.
- `auto-check run --scheduled`, which every schedule now passes. A scheduled run
  after a failed one is skipped with one line in the schedule log and exit code
  0; a run started by hand always runs, and when it does not fail the schedule
  goes ahead again. On Windows the test folder's `schedule\run.cmd` passes
  `--scheduled` itself, so a task of your own that calls it is gated too.
- A test's notifications can go from and to its own email account, on the mail
  server known for the address's domain or the one in the settings, with the
  password read from an environment variable at send time. The test folder's
  `.env` can hold it.
- The bare `auto-check` writes a missing `test-configuration.md`, validates both
  forms, and refreshes a test folder's instructions, skills, and schedule
  wrapper, leaving the scheduled task itself alone.
- `auto-check context validate test-configuration.md` checks the new file alone,
  and `auto-check context validate` with no path checks both forms.
- `auto-check doctor` inside a test folder reports its `test-configuration.md`
  and whether the password variable it names is set.

### Changed

- Only run folders count toward the number kept, and they are pruned before
  notifications are sent. Baseline, simulated, and generate-try folders are
  never deleted. The folder of the last pass is no longer kept past the count;
  the folder of an open failure is, until a pass closes it.
- A test's `test-configuration.md` overrides the notification settings and
  `results.keep` for that test.
- A schedule starts at the earliest time that keeps half an hour from every
  other test's task, and a test's own tasks never count against it.
- `run.mjs` and every assistant start without the variables that hold
  notification passwords and secrets, and a commit or pull request text that
  holds a test's notification address or password is refused.
- `nodemailer` is a dependency.

### Fixed

- Email never went out through the default account: its account file could not
  load, and the sender looked for it in the test folder instead of the tool's
  own notify folder.
- Installing a schedule again moved its start time after the other tests.
- A Windows task moved into a Task Scheduler folder was not found: staggering
  ignored it, and installing again made a second task at the root. It is now
  found in any folder and replaced, read, paused, and removed where it is.
- A task of your own for a test, with a command of its own, was reported by
  `auto-check doctor` as no longer pointing at a test folder. It is now
  recognized by its name.
- `auto-check run <folder>` started from another folder did not load that
  folder's `.env`.
- The Next run line of a bare `auto-check` showed the time a new schedule would
  get, not when the installed task runs next.
- Pruning could delete the result folder that an open failure report and
  `auto-check resolve` read.

## [1.0.0-alpha.0.0.1] - 2026-10-18

### Fixed

- The code under test is checked out with the line endings its repository
  stores, whatever the machine's git line-ending setting, so a check sees the
  same files on Windows as on any other system. A managed clone made before
  this change is cloned again once.
- A managed clone or worktree reached through another spelling of its folder,
  such as a Windows 8.3 short name or a linked folder, is recognized again: the
  managed clone is no longer cloned again on every run, and the worktree of an
  unmerged branch is removed cleanly, leaving the local clone as it was.

## [1.0.0-alpha.0.0.0] - 2026-10-18

The first alpha of `auto-check`, a command-line tool that turns a merged pull
request into a scheduled check.

### Added

- `auto-check <pr-url>` reads a pull request, works out whether and how it
  landed, classifies the change, and has an AI coding assistant write a check of
  it against the newest commit of its base branch. The check is held to a
  contract, made to fail on blank captures, and baselined, and frames meant to
  show motion must move well beyond noise.
- One test folder per pull request, under a root folder chosen once. A folder is
  a test folder because it holds `context.md`, the form that names the assistant,
  the pull request, the clone, and how far a failure carries on by itself.
- A bare `auto-check` inside a test folder: it validates the form, then writes
  the check when there is none, or prints where the test stands.
- Checks for pages, for canvases inside a desktop app, for command lines and
  libraries, for install procedures, and for reference documentation, chosen
  through a capability ladder.
- `auto-check run` refreshes the code under test, records the machine
  fingerprint, runs the check behind a machine-wide lock when it drives a
  desktop app, and compares the captures with the baseline by pixels, palette,
  liveness, text, or a composite of them.
- Schedules on Windows Task Scheduler, macOS launchd, and Linux systemd timers
  or cron, staggered so that tests on one machine do not collide.
- A failure pipeline driven by the form: a report with what changed since the
  last pass, a proposed solution, a fix applied on a branch in a git worktree of
  a local clone, a push to a fork, and a pull request, each behind its own flag.
- Notifications by email, carrier text message, and webhook, with every secret
  read from an environment variable.
- Per-user settings in the user's own configuration folder, described by
  `auto-check.config.schema.json`, with `auto-check config` and `auto-check
  doctor` to read and check them.
- Adapters for Claude Code, GitHub Copilot CLI, and Codex, with model names
  written plainly, resolved once per command version, and cached. Four
  `auto-check` skills are copied into each test folder.
- Guards that keep a test folder out of this repository and out of another test
  folder, a dry run for every outward step, and a scan that keeps local data out
  of anything that leaves the machine.
