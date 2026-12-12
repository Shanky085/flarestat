# Changesets

Every pull request that changes what a `flarestat` user sees adds a changeset. Run `npx changeset`, pick `patch`, `minor`, or `major`, and write one line for the changelog.

Start the line with a present-tense verb, and describe the change as a user meets it:

```md
---
"flarestat": patch
---

Fixes `flarestat page` returning no rows for a path with a query string
```

Changes to tests, CI, or internal code that a user never sees need no changeset.
