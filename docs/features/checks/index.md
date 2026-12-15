---
title: Checks
parent: Features
nav_order: 5
has_children: true
---

# Checks

A check is a plain Node script, `run.mjs`, written by an assistant and kept in the test folder. It takes captures of the subject, asserts facts about them, and writes a result. Nothing in it is magic: `node run.mjs --out results/manual` runs it without the tool.
{: .fs-5 .fw-300 }

## Kinds and the capability ladder

`auto-check <pr-url>` classifies the pull request from the files it touched, then asks the assistant to write a check for that kind. The assistant takes the first rung of the ladder that fits, and says in the check's README why that rung and not a higher one.

| Kind | Rung | Layers and drivers | What the check asserts |
| --- | --- | --- | --- |
| `source / gui-web` | 1 | `page`: headless browser | The page renders, fills its view, is not blank, and responds to input, with no page errors. |
| `source / gui-canvas-extension` | 1 | `page`: headless browser; `hostApp`: DevTools protocol | The same facts, first on the subject's own page, then inside the desktop app that hosts it. |
| `source / cli`, `source / library` | 2 | `page`: process | The project's own tests for the touched paths pass, and the feature works as the pull request describes. |
| `documentation / install-procedure` | 3 | `page`: process, in a sandbox, a container, or a scratch folder | The documented steps complete, and the documented confirmation commands print what the documentation says. |
| `documentation / reference-docs` | 4 | `page`: process | Every command, flag, option, and path the touched section names still exists at the base tip. |
| `mixed` | one rung per part | both parts in one `run.mjs` | The assertions of both rungs. |

The `page` layer is the subject on its own: a page, a command, or a procedure. The `hostApp` layer is the subject inside the desktop app that hosts it. Each layer is judged on its own, and a layer that fails or stops with an error saves no baseline.

## The contract every check keeps

The check is free in how it works and strict in how it reports:

- It takes `--out <folder>` and writes everything there, including `result.json`.
- It writes assertions as `{ name, ok, detail }`, in the order it ran them.
- It names every capture, and saves images as PNG and text as `.txt` or `.json`.
- It exits 0 when every assertion passed, 1 when one failed, and 2 when it could not run.
- It takes `--capture-baseline`, which saves the captures of every layer whose assertions all passed.
- It takes `--simulate-fail <png>|black`, which replaces every capture before the assertions run.
- It never writes outside its own test folder, never pushes, and never opens anything.

The tool verifies the contract before it accepts a generated check, and gives the assistant one repair round when something is missing.

## Telling a working render from a broken one

A check for something with a screen decides in code, never by asking a model about a screenshot. These facts separate a working render from the usual ways one breaks:

| Fact | Catches |
| --- | --- |
| Nearly every pixel shares one color | A black or empty view. |
| The drawing surface is the size of its view | A surface left at its default size, or collapsed to a few pixels. |
| A prompt or overlay goes away after the interaction it invites | Controls that never engage. |
| Two captures differ, with the subject itself moving between them | A frozen frame. |
| No uncaught page errors and no console errors | Scripts that fail before drawing. |

## Proving the check can fail

```sh
auto-check run --simulate-fail black
```

Every capture becomes a black image, and every text capture becomes empty. A sound check fails, with exit code 1. `auto-check <pr-url>` runs that before it accepts a generated check: a check that passes with a black picture is not a check.

## Motion pairs

Captures that should show movement are named in pairs in `compare.motion`. A scheduled run fails a pair whose two frames differ by 0.5 percent of their pixels or less, so the generate step is stricter: on the baseline run, every pair must differ by more than 2 percent before the check is accepted.

Film grain, a cursor, or a ticking clock stays below that, so a view that can rest on a still scene needs a real input between its two frames, such as a turn or a click. When a check breaks this rule or the contract, the assistant gets one round to repair it.

## Baselines and comparisons

When the check is accepted, the tool runs it once with `--capture-baseline` and saves the captures of every passing layer into `baseline/`. Every later run compares its captures with those, as `compare.strategy` in `check.config.json` says:

| Strategy | Images | Text and JSON |
| --- | --- | --- |
| `pixel` | Pixel by pixel. `threshold` is the share allowed to differ, with `masks` for regions that always change. | Not compared. |
| `color-sample` | The palette, wherever its colors sit. A uniform image always fails. A capture of another size than its baseline names both sizes. | Not compared. |
| `liveness` | Each image must not be uniform. No baseline needed. | Not compared. |
| `text` | Not compared. | Lines in any order. JSON by its fields and their types. |
| `composite` | `color-sample` and `liveness`. | As `text`. |

A generated subject, one that draws something different every time, cannot use `pixel`. The ladder sends those to `color-sample`, `liveness`, and structural assertions instead.

A failed comparison turns a passing run into a failure, and the report lists it with this run's capture beside the baseline's. A capture with no baseline yet is skipped, and the two frames of a motion pair are compared with each other, not with the baseline.

To capture a baseline again after a deliberate change upstream:

```sh
node run.mjs --out results/baseline-again --capture-baseline
```

## check.config.json

The generate step writes what it decided, and every run reads it:

```json
{
  "slug": "acme-demo-app-pr-123",
  "alias": "demo-app",
  "pr": { "url": "https://github.com/acme/demo-app/pull/123", "merged": true, "base": "main" },
  "classification": { "kind": "source", "subtype": "gui-web", "watchPaths": ["src/canvas/**"] },
  "source": { "mode": "upstream", "baseRef": "main", "clonePath": "repo" },
  "layers": { "page": { "enabled": true, "driver": "headless-browser" } },
  "compare": { "strategy": "composite", "threshold": 0.25, "motion": [["page-initial", "page-after-click"]] },
  "assistant": { "command": "claude", "model": "opus", "effort": "" },
  "schedule": "inherit",
  "notify": "inherit"
}
```

`schedule` and `notify` take `"inherit"`, meaning your settings, or an object that overrides part of them, such as `{ "windows": { "startTime": "05:30" } }`.

## The host app layer

A desktop app loads its own installed copy of the subject, not the copy in the clone. The `hostApp` layer therefore tests what users run, and it can fail while the base tip is fine, when the installed copy is older. Checks record a hash of both copies and note any difference, so a report can tell an outdated installed copy from a broken base tip.

A `hostApp` run needs a signed-in desktop session. Without one, the layer stops with an error, which is reported as an error, not a failure. Two checks that drive the same app are kept apart by a machine-wide lock.

A host app can replace its interface page, restart the browser behind it, or quit and start again to apply an update, even after its controls first showed. Checks attach through the kit's `attachHostApp`, which finds the live page again, connects again on a new port, waits for an app that starts again, and runs a step once more when its page closed under it. Each of these is noted in the run's result. An app that quits and does not start again ends the layer with an error that says so.

A start of the app can also come up with no debugging port, as when the browser of the instance the check just closed still holds the interface's profile folder. Such a start never opens one. Checks wait with the kit's `waitForProfileRelease` until that browser has let go of the interface's profile folder before every launch, and give `attachHostApp` their own `launch` function, so the kit launches a start with no port again instead of waiting it out. Each extra launch is noted in the run's result, with what the profile folder showed. A check that prints the kit's `log` lines has each launch in the run's `run.log`.

A prompt that opens the subject can show it in a new view browser, with a profile folder of its own, or as another page in a view browser the app already runs. Checks list the view browsers and their pages with the kit's `embeddedViews` just before the prompt, then wait with `waitForEmbeddedView`, which finds the new page wherever it opens, or a page that loaded the subject again after the prompt. When no view opens, the error lists the view browsers and their pages from before and after the prompt, so a view that never opened can be told apart from one that opened where the check did not look.

The subject's view in the app takes the size of the app's side panel, which the user can drag or widen between runs. A capture at another width shows more or less of the scene than the baseline, and that alone can move its palette past the threshold. Checks first assert that the drawing surface fills the panel at its real size, then pin the view with the kit's `pinView(page, { width, height })` to one fixed size and a scale of 1, capture, and let the view go in a `finally` block. Every run then captures the same frame as the baseline.

## Choosing the model in a host app

A host app check sends the app a prompt, so it drives the app with one of the app's models. The check reads every model the app's model picker offers, models inside groups such as "More models" included, and the kit chooses one by `models` in `check.config.json`. A label that gains a price or a badge, or a model that moves into a group, does not stop the run.

| Key | Takes | Read |
| --- | --- | --- |
| `testDriver` | A model's name as the app shows it, such as `Claude Haiku 4.5`, or `Auto`. | First. |
| `useFallbackModel` | `true` or `false`. Absent is `false`. | Turns on the next two. |
| `fallbackModel` | Another model's name, like `testDriver`. | When the app does not offer `testDriver`. |
| `fallbackMethod` | `version`, `model: <family>-low`, or `model: <family>-high`. | After `fallbackModel`. |
| `byPrice` | `low`, `mid`, or `high`. | When nothing above fits, or alone. |

The kit takes the first that fits:

1. `testDriver`, whenever the app offers it, whatever the other keys say. It is found by its label, by its name, by its name ignoring case and hyphens, or as the only model holding every word of it, so `Haiku 4.6` finds `Claude Haiku 4.6`.
2. When `useFallbackModel` is `true`: `fallbackModel`, then `fallbackMethod`.
3. `byPrice`.
4. Otherwise the run stops with an error that lists every model the app offers.

A new host app check starts with `"byPrice": "low"`, so a renamed model falls back to the cheapest one the app offers. The fallbacks stay off until you turn them on:

```json
"models": {
  "testDriver": "Claude Haiku 4.5",
  "useFallbackModel": true,
  "fallbackMethod": "version",
  "byPrice": "low"
}
```

The keys are camelCase. The contract check rejects `by-price` and names its camelCase spelling, and it rejects a host app check that sets neither `testDriver` nor `byPrice`.

### What each setting picks

With an app that offers `Auto`, `GPT-5 mini 0x`, `Claude Haiku 4.6 0.33x`, `Claude Sonnet 4.5 1x`, `Claude Opus 4.1 10x`, and `Claude Opus 4.5 3x`:

| Settings | Picks | By |
| --- | --- | --- |
| `testDriver: "Claude Haiku 4.6"` | Claude Haiku 4.6 | `testDriver`, matched with its price stripped |
| `testDriver: "Haiku 4.6"` | Claude Haiku 4.6 | `testDriver`: the only model holding every word |
| `testDriver: "Claude Haiku 4.5"`, `useFallbackModel: true`, `fallbackMethod: "version"` | Claude Haiku 4.6 | `fallbackMethod` |
| `testDriver: "Claude Haiku 4.5"`, `useFallbackModel: true`, `fallbackMethod: "model: opus-low"` | Claude Opus 4.1 | `fallbackMethod`, the lowest Opus version |
| `testDriver: "Claude Haiku 4.5"`, `useFallbackModel: false`, `fallbackMethod: "version"`, `byPrice: "low"` | GPT-5 mini | `byPrice`, since the fallback is off |
| `byPrice: "mid"` alone | Claude Sonnet 4.5 | `byPrice`: the levels are 0, 0.33, 1, 3, and 10 |
| `testDriver: "Claude Haiku 4.5"` alone | a run error | nothing fits |

The run error is one paragraph:

```text
The app does not offer the model this check drives it with: Claude Haiku 4.5 (models.testDriver). models.useFallbackModel is off and models.byPrice is not set. The app offers: Auto; GPT-5 mini (0x); Claude Haiku 4.6 (0.33x); Claude Sonnet 4.5 (1x); Claude Opus 4.1 (10x); Claude Opus 4.5 (3x). Set models.testDriver to one of these, or set models.byPrice to low, mid, or high.
```

Each fallback that found nothing says so in that paragraph, such as `models.fallbackMethod "version" found no other Claude Haiku version`. A wrong value in a key the run reached is an error too; in a key it never reached, it is a note in `result.json`.

### Fallbacks, prices, and family words

- `version` takes the same family as `testDriver` at the nearest newer version first (4.5, then 4.6, then 4.7), then the nearest older one.
- `model: <family>-low` and `model: <family>-high` take any model of that family at its lowest or highest version. Here `low` and `high` are versions, not prices. Case and spaces do not matter: `model: Opus - High` works.
- `byPrice` ranks by the price the picker shows beside a model: a multiplier such as `0x`, `0.33x`, or `1x`, with `Free` or `Included` counted as 0. A discount such as `50% off` is a badge, not a price.
- When the picker shows no price, the family words in each name give three levels: `low` for `haiku`, `mini`, `nano`, `flash`, `lite`, `light`, `fast`, `small`, `micro`, or `tiny`; `high` for `opus`, `pro`, `ultra`, `max`, or `large`, which wins over a low word; `mid` for the rest.
- `low` is the lowest level the app offers and `high` the highest. `mid` is the middle of the distinct levels; with an even count, the lower of the two middle ones. Within a level, the first model in the app's own order wins.
- `Auto` and disabled models are never ranked. `testDriver` can still name `Auto`.

### What a run records

`result.json` holds which model drove the app and why:

```json
"testDriver": {
  "wanted": "Claude Haiku 4.5",
  "used": "Claude Haiku 4.6",
  "price": 0.33,
  "rule": "fallbackMethod",
  "by": "models.fallbackMethod \"version\"",
  "match": "missing",
  "offered": [
    { "name": "Claude Haiku 4.6", "label": "Claude Haiku 4.6 0.33x", "price": 0.33, "checked": false, "disabled": false, "path": ["Model"] }
  ]
}
```

`rule` is the key that chose the model: `testDriver`, `fallbackModel`, `fallbackMethod`, or `byPrice`. When a fallback chose it, a note says so in a sentence, and the run summary, which `logs/schedule.log` keeps, prints one line:

```text
  test driver: Claude Haiku 4.6, by models.fallbackMethod "version" (Claude Haiku 4.5 is not offered)
```

A run driven by a fallback model passes or fails on the subject, not on the model, and sends no notification of its own.

### What the app offers

Open the newest run's `results/<timestamp>/result.json` and read `testDriver.offered`: every model the app offered, with its name, its label, its price, whether it was the checked one, and the groups above it (`path`). Copy a `name` into `models.testDriver`. A run that stopped because nothing fit keeps the same list, with `used` set to `null`.

## The kit

Each test folder holds `.auto-check/check-kit.mjs` and `.auto-check/model-choice.mjs`, copies of the helpers checks are written against: capture and compare helpers, the assertion recorder, the result writer, the simulated-failure switch, the model picker reader and chooser, and the host app attach helper. Each copy is stamped with the version that wrote it and refreshed by every generate and every run, so `node run.mjs` keeps working after `npm install` in the test folder, and no absolute path is written into any file.
