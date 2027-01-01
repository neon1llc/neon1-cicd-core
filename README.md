# neon1-cicd-core

The deploy and release steps that neon1's repositories share. Each repository keeps its own workflow and its own settings, and calls these steps at a commit it chooses. A fix is made here once, and each repository takes it with an update it can test on dev first.

It's built for neon1's setup: GitHub Actions, Terraform, and AWS.

## How a deploy works

- A push to `dev` deploys dev.
- A push to `main` deploys nothing. Production takes two runs started by hand on `main`. The first makes a plan, changes nothing, and prints an approval. The second takes that approval and ships the same commit, files, and plan, or stops.
- After the live check passes, the version is tagged, and its notes are published with a small record of the release.
- Every deploy records what went live and whether its live check passed.

## What's here

| Part | What it does |
|---|---|
| `start/` | The first step of a deploy: checks the branch, then the version being planned or the approval being applied |
| `publish/` | Tags what is live, publishes its notes and record, and merges `main` into `dev` |
| `unpack/` | Puts files that an earlier job built into the checkout, after checking them |
| `record/` | Records what a deploy put live |
| `needed/` | Says which checks to skip, because nothing they read has changed since they last passed |
| `passed/` | Says which checks to skip, because they passed on this same commit and build |
| `clear/` | Cancels the waiting checks of branches that are already merged |
| `docker/` | Waits for Docker, and opens Docker Desktop on a Mac where it is closed, in a way that outlives the job |
| `lib/apply-stack.mjs` | Plans and applies a Terraform stack, and refuses what a deploy may not change |
| `lib/dev-live.sh` | Refuses a dev deploy that would undo what dev is running |
| `lib/by-hand.sh` | Records a deploy that a person started |
| `lib/release.sh` | Versions, approvals, tags, and release notes |
| `lib/together.mjs` | Names a version that is safe to go back to |
| `lib/release-all.mjs` | Releases several repositories as one: every plan at once, then each part as soon as what it waits for is live |
| `launcher/cicd` | Runs these tools by hand, at the version the workflow uses |

These are composite actions, not reusable workflows. A step in a composite action runs inside the calling repository's own job, so the cloud role can go on trusting only that repository's `deploy.yml` on one branch.

## Use it in a repository

1. Call the steps from `.github/workflows/deploy.yml`, each at the full commit of a release. Put `record` and `publish` in jobs of their own that hold no cloud role.

   ```yaml
   # Required: one deploy of an environment at a time, its record included, and a started one is never cancelled halfway
   concurrency: { group: "deploy-${{ github.ref }}", cancel-in-progress: false }

   jobs:
     ship:
       outputs:
         applied: ${{ steps.apply.outputs.applied }}
       steps:
         - uses: actions/checkout@<commit>
           with: { fetch-depth: 0, persist-credentials: false }
         - id: start
           uses: neon1llc/neon1-cicd-core/start@<commit>
           with: { approve: "${{ inputs.approve }}" }
         # Sign in to the cloud, then:
         - id: apply
           run: scripts/cicd apply-stack.mjs dev --yes

     record:
       needs: ship
       # A deploy that was cancelled halfway is recorded too
       if: ${{ always() }}
       permissions: { contents: read, deployments: write }
       steps:
         - uses: actions/checkout@<commit>
         - uses: neon1llc/neon1-cicd-core/record@<commit>
           with: { result: "${{ needs.ship.result }}", applied: "${{ needs.ship.outputs.applied }}" }
   ```

   Every job that calls `start` needs `fetch-depth: 0`, because going back in production compares files with the release's tag.

2. Copy `launcher/cicd` to `scripts/cicd`.
3. List in `infra/deploy.json` what a deploy may change. The top of `lib/apply-stack.mjs` describes the file.
4. Add `.github/cicd.json` with every neighbor, meaning each repository this one calls or is called by. Both sides name each other:

   ```json
   { "with": ["orders"], "oneWay": [] }
   ```

   A public repository's records are public too, with these names and lines in them. Keep both free of detail there.

## Go back to an earlier version

```sh
scripts/cicd together.mjs show dev
scripts/cicd together.mjs back dev
```

`back` reads the records of this repository and its neighbors. It names the newest earlier version that ran beside each neighbor's current version while one of them was checked, when both had passed. If there's no such version, it names the newest combination that passed together and what else has to go back. If there's none of those either, it says to fix forward.

It never offers a version whose check failed, or one that was already gone back from. It counts nothing as seen together while either part was still being deployed, or when a neighbor's own last deploy failed. A deploy that is still running has no record yet, so wait for it before you ask.

Some changes can't be undone by restoring files: moved data, a new key, a deleted resource. Add a line to `oneWay` in the same commit as such a change, and never remove it. Versions without that line are then ruled out. `back` also lists the infrastructure files that differ, and `apply-stack.mjs` still stops at any deletion.

The answer is only as good as the live checks. It says that two versions ran side by side and passed, and a check that looks at little proves little.

To go back on dev, commit the earlier version's files to `dev`, and it deploys like any other change. In production, restore all of them on `main`, except `.github`, and start the two runs with `rollback` set to that version's tag. That stops when the version is from before a `oneWay` line. Its neighbors aren't checked there, because the workflow can't read other repositories, so ask `back prod` first.

A way back can also be a new version, when the earlier files need changes to live with today's data. Put `"wayBack": true` in its `.github/cicd.json`. After it ships, dev records it and keeps its own files. Without that line, the merge into dev would undo the same work there.

Anyone who can push a workflow to a repository can write a record in it. The answer is a help to the people who deploy, and no protection against one of them.

## After a deploy was killed

A deploy that GitHub cancels, or that runs out of time, is killed whole. It is recorded as failed, and the next one takes over its lock. Terraform's own lock on the state stays, and the next plan stops and prints its ID. Make sure that nothing is still applying, then run `terraform force-unlock <ID>` in that folder.

## Skip checks that can't have changed

A first job on a small machine asks which checks the commit still needs, and each check waits for its answer.

```yaml
jobs:
  needed:
    permissions: { contents: read, actions: read }
    outputs: { run: "${{ steps.needed.outputs.run }}" }
    steps:
      - uses: actions/checkout@<commit>
      - id: needed
        uses: neon1llc/neon1-cicd-core/needed@<commit>
        with: { workflow: ci.yml }

  test:
    needs: needed
    # Without an answer it runs: a job that is skipped would count as passed
    if: ${{ !cancelled() && fromJSON(needs.needed.outputs.run || '{"test":true}').test }}
```

`.github/checks.json` lists the files each check reads. The top of `lib/needed.mjs` describes it. Each name is the name of its job. A check that an earlier run skipped hasn't passed there, so an older run has to show its pass. A skipped check counts as passed for GitHub's merge rules. Any change under `.github` runs everything, and so does any doubt.

Give each workflow of checks a `concurrency` group with its name and branch and `cancel-in-progress: true`, so a newer push replaces an older one's checks. Never set that on a job that deploys.

## One commit in each repository

Every `uses:` of this repository, in every workflow, names the same release's commit. Run `scripts/cicd pins` among the checks; it stops when two differ, before a release by hand does.

## Don't repeat the checks a release already passed

A release's commit is usually checked twice: on its release branch, and again when its plan runs on `main`. `passed` skips the second time. The job that builds marks the run with a key of the commit's files and the built files, and asks which checks an earlier run with the same key passed.

```yaml
jobs:
  build:
    permissions: { contents: read, actions: read }
    outputs: { passed: "${{ steps.passed.outputs.passed }}" }
    steps:
      # ...build into dist/, then:
      - id: passed
        uses: neon1llc/neon1-cicd-core/passed@<commit>
        with: { built: dist }
      - run: date > "$RUNNER_TEMP/tested"
      - uses: actions/upload-artifact@<commit>
        with: { name: "tested-${{ steps.passed.outputs.key }}", path: "${{ runner.temp }}/tested", overwrite: true }

  pages:
    needs: build
    # Without an answer it runs
    if: ${{ !cancelled() && needs.build.result == 'success' && !contains(fromJSON(needs.build.outputs.passed || '[]'), 'pages') }}
```

A matrix counts only when every one of its jobs passed. A pull request's run never counts, and neither does a run whose commit holds other files. Whatever the build takes from outside the repository is in the key, because the built files are. A check whose result also depends on something else gets it into the key with `with`, such as the commit a comparison starts from. One that reads a live site gets no such `if`. The job that ships must accept a skipped check as it accepts a passed one.

## Release several repositories as one

```sh
node lib/release-all.mjs order release.json   # which parts ship side by side
node lib/release-all.mjs plan release.json    # every plan at once; nothing changes
node lib/release-all.mjs ship release.json    # each part as soon as what it waits for is live
node lib/release-all.mjs dev release.json     # the same order on dev, with no approval
```

The list names each repository, what it waits for, and what only a person can prove once it's live:

```json
{ "owner": "acme", "parts": {
  "infra": {},
  "orders": { "after": ["infra"], "gate": "Sign in to orders with a real passkey" },
  "shop": { "after": ["orders"] } } }
```

`plan` starts every repository's plan on `main` together and keeps each approval in a file beside the list. Read the plans. `ship` then hands each repository its own approval, in order: `orders` starts when `infra` is live, and anything that waits for neither ships beside them. After `orders`, it stops for the gate. `confirm release.json orders` says a person has done it, and `ship` goes on. A part that fails holds back only what waits for it, and running `ship` again never ships a part twice.

Each repository's own workflow still decides everything: it refuses an approval for another commit, files, or plan. This only starts the runs and waits. Keep the list outside this repository when it names private ones.

## Test

```sh
make test
```

## License

The code is under the [Functional Source License](LICENSE-CODE), and each release becomes Apache 2.0 two years after it's published. The writing is under [CC BY-ND 4.0](LICENSE). neon1's name and marks are covered in [TRADEMARK.md](https://github.com/neon1llc/.github/blob/main/TRADEMARK.md).
