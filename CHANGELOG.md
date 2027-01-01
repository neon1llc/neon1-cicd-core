# Changelog

Releases use `v0.MINOR.PATCH` until the first complete release, v1.0.0. Repositories call these steps at a release's full commit.

## v0.2.0 - 2026-12-31

- `lib/release-all.mjs` releases several repositories as one. Every plan starts together, and each part ships as soon as the parts it waits for are live.
- `passed` says which checks already passed on the same commit and build, so a release's plan doesn't repeat them.
- `scripts/cicd pins` stops when two workflows name different commits of this repository. A repository calls `passed` from this release on, so it needs no second commit.

## v0.1.2 - 2026-12-30

- `dev-live.sh`: a plan alone is no longer kept as what dev runs.
- `dev-live.sh`: after a rollback branch was shipped to dev, the next normal deploy goes past it. Another branch's work is still never undone by accident.
- A new version that undoes another one (`"wayBack": true` in `.github/cicd.json`) no longer undoes the same work on dev.

## v0.1.1 - 2026-12-30

- Putting an earlier version back works: a version's commit is read at the address GitHub answers.
- `release.sh next` checks a version before main moves to it.

## v0.1.0 - 2026-12-29

- `start`, `unpack`, `publish`, and `record`: the steps of a deploy that neon1's repositories had copies of, now in one place.
- `lib/together.mjs` names the newest earlier version that is known to work with what runs now, or says what else has to go back.
- `needed` says which checks a commit still needs. A check is skipped when nothing it reads has changed since it last passed.
- `docker` waits for Docker and opens it when it is closed, in a way that outlives the job.
- `clear` cancels the waiting checks of branches that are already merged, so they don't hold up a deploy.
- Each release carries a record: its version, commit, approval, both runs, who approved it, and the live check's result. A release without a passed live check isn't tagged. When an earlier release is put back, the record goes on the commit.
- Going back in production stops when the earlier version is from before a change that can't be undone.
- A plan is refused when it would do something that its list of changes doesn't show, such as run a command or call an address.
- A dev deploy that is killed halfway is recorded as failed, and the next one takes over its lock.
