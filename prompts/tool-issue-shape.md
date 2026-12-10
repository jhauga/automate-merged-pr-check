### The shape of `tool-issue.md`

Write `{{toolIssueFile}}` in this shape:

```md
---
owner: auto-check
duplicateOf: none
---

# <the cause in one line>

## Evidence

## Where the fix belongs

## The fix
```

- `owner` is one of `auto-check`, `check`, `subject`, `machine`, or `unknown`.
- `duplicateOf` is the number of an open tool issue with the same cause, or `none`. Only `owner: auto-check` names a number.
- Under `## Evidence`, say what the run shows, with the files and lines you read. Under `## Where the fix belongs`, say why the owner you chose is right and why each other owner is not. Under `## The fix`, say what would change, and where.

With `owner: auto-check` and `duplicateOf: none`, also write:

- `{{issueTitleFile}}`: one line of at most 80 characters that names the part of auto-check that fails.
- `{{issueBodyFile}}`, with the sections `## What happened`, `## Where it fails in auto-check`, and `## How to see it`. Write no Environment section: auto-check adds it, with the versions and the platform.

With `owner: auto-check` and the number of an open tool issue, write `{{issueCommentFile}}` instead: a few sentences on what this test saw, and anything it adds to that issue.

With any other owner, write only `{{toolIssueFile}}`.
