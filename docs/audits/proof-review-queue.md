# The run of the review queue

This record moved from item 4 of `docs/proof.md` with no change. It is the output of the run of item 4 at the time of Issue #23. The board then gave the yes to post a review on `y`. Since Issue #172, the review agent asks the user in its tab, and no key of the board gives that yes.

### The run

The built binary ran in a Rex session of its own, with a scratch home folder and this config. The config names one public repository, `tc39/proposal-temporal`. The scratch Repo folder holds only `.lander.toml` with `rungs = []`.

```toml
[review_queue]
rules = [
  { title = "^Polyfill" },
  { paths = ["docs/cookbook/**"] },
]

[[repos]]
path = "~/repos/temporal"
github = ["tc39/proposal-temporal"]
```

One tab ran `lander telemetry` until its first poll ended. Another tab ran `lander`. The token of `gh` came from the environment, so the scratch home needed no sign-in.

```sh
export HOME=<scratch home>
export GH_TOKEN=$(HOME=/Users/<me> gh auth token)
./dist/lander telemetry    # in the first tab
./dist/lander              # in the second tab
```

At the time of the run, the repository had 9 open PRs. Telemetry wrote 9 `review_candidate` rows. The queue holds 5 of them:

- Rule 1, `^Polyfill`, matches #3334 (opened 2026-10-23) and #3346 (opened 2026-12-08). The regular expression is case sensitive, so `polyfill: Give the gap case…` (#3343) does not match.
- Rule 2, `docs/cookbook/**`, matches #1367, #1370, and #2894, the PRs that change the cookbook.
- The other 4 PRs match no rule, and none asks the signed-in user for a review. So they stay out (`PROD-REVIEW-QUEUE-001`).

The first frame of the board, 80 columns by 24 rows:

```text
Lander  35 Issues · 35 planned
▸ Review queue 5  tc39/proposal-temporal#3334  Polyfill: Shrink…  sarankumar1325
  temporal 35
    No Project · 0/35 landed
      #107   integration with <input type="time"…  planned · no mission yet  now
      #141   Tracking issue for integration into…  planned · no mission yet  now
      #603   Cookbook example of locked-down Tem…  planned · no mission yet  now
      #605   Cookbook example of custom time zon…  planned · no mission yet  now
      #900   Should Temporal ship a TAI and/or G…  planned · no mission yet  now
      #923   Should we ping DBMS libraries to en…  planned · no mission yet  now
      #964   TypedArray interface                  planned · no mission yet  now
      #1840  How to use Temporal instances as Ma…  planned · no mission yet  now
      #1841  Recommended patterns for detecting …  planned · no mission yet  now
      #1844  Temporal quick reference              planned · no mission yet  now
      #2004  Cookbook: Parsing localized timesta…  planned · no mission yet  now
      #3075  Tracking issue for integration into…  planned · no mission yet  now
── Chat ────────────────────────────────────────────────────────────────────────





  tab ask about the planned work
⇧enter review · t tab · y post · s skip · ? all keys · q quit
```

The line of the queue and the footer after each press of `s`:

```text
At the start:
▸ Review queue 5  tc39/proposal-temporal#3334  Polyfill: Shrink…  sarankumar1325
⇧enter review · t tab · y post · s skip · ? all keys · q quit

After press 1 of s:
▸ Review queue 5  tc39/proposal-temporal#3346  Polyfill: take formatt…  Goldloli
Skipped tc39/proposal-temporal#3334. It goes to the end of the review queue.

After press 2 of s:
▸ Review queue 5  tc39/proposal-temporal#1367  cookbook: Add "Locked-d…  ptomato
Skipped tc39/proposal-temporal#3346. It goes to the end of the review queue.

After press 3 of s:
▸ Review queue 5  tc39/proposal-temporal#1370  Cookbook example for co…  ptomato
Skipped tc39/proposal-temporal#1367. It goes to the end of the review queue.

After press 4 of s:
▸ Review queue 5  tc39/proposal-temporal#2894  WIP: Cookbook example s…  ptomato
Skipped tc39/proposal-temporal#1370. It goes to the end of the review queue.

After press 5 of s:
▸ Review queue 5  tc39/proposal-temporal#3334  Polyfill: Shrink…  sarankumar1325
Skipped tc39/proposal-temporal#2894. It goes to the end of the review queue.
```

The line shows one PR at a time. Each `s` moves the PR on the line to the end of the queue, and the next PR loads. The order is rule 1 with the oldest PR first, then rule 2 with the oldest PR first. After the fifth skip, the PR of the first skip is first again, because skipped PRs keep the order of their skips.

The run started no review mission, so `shift+enter` and `y` were not pressed. Lander posted nothing to GitHub. Telemetry only reads for the review queue (`ARCH-REVIEW-QUEUE-007`). After the run, the session closed.

The tests of the queue also pass:

```text
$ bun test tests/core/review-queue.test.ts
$ bun test --preload @opentui/solid/preload tests/tui/board-review.test.tsx
bun test v1.3.12 (700fc117)

tests/core/review-queue.test.ts:
(pass) the rules give the order, a PR that matches no rule goes last, and a reviewed PR leaves unless GitHub asks again [8.24ms]
(pass) only_matching keeps out each PR that matches no rule, also a PR that asks the user for a review [2.36ms]
(pass) each PR of the queue has the Repo that names its GitHub repository, and a PR of a repository that no Repo names is not in the queue [3.27ms]
(pass) in one rule, the oldest PR goes first [4.11ms]
(pass) a skip moves the PR to the end of the queue, and each later skip goes after it [2.39ms]
(pass) the queue leaves out each PR of a mission [1.68ms]
(pass) the PR of a review mission stays first until the user skips it, so a new PR with a better rule does not take its place [4.20ms]
(pass) a review that starts after the skip of its PR keeps that PR first [3.38ms]
(pass) for any PRs and rules, the queue holds each asked or matching PR, and its order follows the first rule that matches [282.54ms]

 9 pass
 0 fail
 261 expect() calls
Ran 9 tests across 1 file. [359.00ms]
bun test v1.3.12 (700fc117)

tests/tui/board-review.test.tsx:
(pass) the board shows the count of the review queue and its PR, reviews it on shift+enter, gives the yes on y, and loads the next PR only after a finish or a skip [420.51ms]
(pass) with enabled = false, the board shows no review queue [135.39ms]

 2 pass
 0 fail
 13 expect() calls
Ran 2 tests across 1 file. [1332.00ms]
```
