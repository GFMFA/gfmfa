# Triage Labels

The skills speak in terms of five canonical triage state roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer evaluation is in progress     |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

New issues, whether blank raw observations or issue-form submissions, start without a state label so they land in `/triage`'s **Unlabeled** intake bucket; `needs-triage` is applied only once evaluation starts. Reopening an issue strips `wontfix` and leaves it unlabeled for fresh intake.

The five state labels are mutually exclusive. The first four apply while an issue is active, `wontfix` marks a rejected resolution and clears open-queue labels immediately if applied before closing, and `.github/workflows/triage-labels.yml` reconciles transitions on label, close, and reopen events. Close rejected issues separately using [issue-tracker.md](issue-tracker.md). Delivery issues created by `/to-tickets` start directly with `ready-for-agent` or `ready-for-human`.

When a skill mentions a state role, use the corresponding label string from this table.

## Issue types

Issue kind uses GitHub's native organization issue types `Bug`, `Feature`, and `Task`. See [issue-tracker.md](issue-tracker.md) for `gh` commands.

- **Triage mapping**: native issue types fulfill `/triage` category roles. Map `bug` to `Bug`, `enhancement` to `Feature`, and bounded engineering work that is neither a defect nor a new capability to `Task`.
- **Rejections**: when rejecting a `Feature` as `wontfix`, record it in `.out-of-scope/`. Close rejected `Bug` and `Task` issues, as well as already-implemented items, with a closing comment only.
- **Delivery issues**: set the matching native `--type` when creating delivery issues from `/to-tickets` or other workflows. Blank observations, specs, and open discussions may omit it.
