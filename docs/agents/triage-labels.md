# Triage Labels

Triaged issues carry two orthogonal label axes: a **state** in the triage lifecycle and a **category** for the kind of work. This file maps each engineering skill role to the label string used in this repo's issue tracker.

## State roles

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

The five state labels are mutually exclusive, and `.github/workflows/triage-labels.yml` reconciles transitions on label, close, and reopen events.

## Category roles

| Label in mattpocock/skills | Label in our tracker | Meaning                    |
| -------------------------- | -------------------- | -------------------------- |
| `bug`                      | `bug`                | Something is broken        |
| `enhancement`              | `enhancement`        | New feature or improvement |

Category labels are independent of triage state and remain across state transitions and after closing.

When a skill mentions a role, apply the matching label string from the tables above.
