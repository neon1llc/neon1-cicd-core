# Changelog

Releases use `v0.MINOR.PATCH` until the first complete release, v1.0.0. Repositories call these steps at a release's full commit.

## Unreleased

- The license files are exact copies of the license texts. What covers what is in NOTICE, and the trademark and security pages are the ones that all of neon1's repositories share.

## v0.3.0 - 2026-12-29

- `docker` waits for Docker and opens it when it is closed. A Docker that a job opened used to be ended with that job, while other jobs were using it.

## v0.2.0 - 2026-12-29

- `needed` says which checks a commit still needs. A check is skipped when nothing it reads has changed since it last passed.

## v0.1.0 - 2026-12-29

- `start`, `unpack`, `publish`, and `record`: the steps of a deploy that neon1's repositories had copies of, now in one place.
- `lib/together.mjs` names the newest earlier version that is known to work with what runs now, or says what else has to go back.
- Each release carries a record: its version, commit, approval, both runs, who approved it, and the live check's result. A release without a passed live check isn't tagged.
- A plan is refused when a resource or a data source would run a command of its own, because a plan's list of changes doesn't show those.
