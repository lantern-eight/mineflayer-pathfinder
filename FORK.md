# This Fork

`lantern-eight/mineflayer-pathfinder` is a fork of
[PrismarineJS/mineflayer-pathfinder](https://github.com/PrismarineJS/mineflayer-pathfinder) kept for the
[Mindcraft-CE Fair-Play Integration Fork](https://github.com/lantern-eight/mindcraft-ce), a Minecraft AI
player for Java and Bedrock Edition. It carries work that isn't in an upstream release yet: our own walking,
digging and swimming fixes, three of upstream's fixes from `master`, and three open pull requests by others,
two of them for Bedrock. Mindcraft installs it from a tag of the `integration` branch.

It is built on release 2.4.5 (tag `2.4.5`), not on upstream `master`. Mindcraft-CE patches the pathfinder
(`patches/mineflayer-pathfinder+2.4.5.patch`), and that patch is made for 2.4.5. `master` has gone on since
with changes to how routes are planned and walked, so moving to it would change how the bot walks; that is a
step of its own, not part of a fix. The three `master` commits taken are copied onto 2.4.5 (cherry-picked)
and named as such below.

## Branches

| Branch | What it is |
|---|---|
| `master` | Upstream's `master`, exactly. Never committed to |
| `integration` | Release 2.4.5 plus everything below, for both editions. Mindcraft pins its tags. Changes come in by merge only |
| `fix/<name>` | One fix of ours, cut from upstream `master`, offered upstream as a pull request |

A `fix/<name>` branch is cut from `master`, so merging it here would bring `master` in with it. Until the base
moves, its commits come into `integration` on a branch cut from `integration` (see Working Here).

## Changes on `integration`

| Change | From | Upstream | Edition | Leaves when |
|---|---|---|---|---|
| The search's list of nodes keeps its cheapest node first, so a route is the cheapest one found | upstream `master` commit, cherry-picked | [#369](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/369) merged, not released | both | a release has #369 |
| Seagrass, kelp, bubble columns and waterlogged blocks count as water | upstream `master` commit, cherry-picked | [#384](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/384) merged, not released | both | a release has #384 |
| Swimming up and climbing out of water onto a bank are planned, so a bot under a ledge has a way up | upstream `master` commit, cherry-picked | [#394](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/394) merged, not released | both | a release has #394 |
| Blocks are classified by `defaultState` where there is no `minStateId` (Bedrock), so fences, carpets and empty blocks are known there | @Pix3lPirat3's PR, head `c9c3a8c` | [#388](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/388) open | Bedrock | a release has #388 |
| The pathfinder removes only its own listeners for the end of a dig, not every plugin's | @liquidtoy001's PR, head `1a4a906` | [#403](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/403) open | both | a release has #403 |
| A path reset while the bot backs up to an edge lets go of back and sneak | @Pix3lPirat3's PR, head `8ea37fa` | [#407](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/407) open | both | a release has #407 |
| `fullStop()` leaves a Bedrock bot where it stopped, since the server sends back a bot shifted to the middle | our fix `fix/bedrock-fullstop-no-shift` | [#406](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/406) open | Bedrock | a release has #406 |
| Resetting the path drops the walk back after placing a block, and a walk back that gets nowhere is stuck | our fix `fix/return-after-placing` | [#417](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/417) open | both | a release has #417 |
| Once a block placed from the edge is there, the bot stops backing up to the edge | our fix `fix/release-back-after-placing` | [#418](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/418) open | both | a release has #418 |
| A node whose block is being dug stays where it is until the block is gone, not a block higher at every partial update | our fix `fix/keep-node-being-dug-in-place` | [#420](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/420) open | both | a release has #420 |
| The blocks the path digs itself don't reset it; a search still running when one goes starts again at once from the world as it is | our fix `fix/no-replan-for-own-digs` | [#421](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/421) open | both | a release has #421 |
| A bot that stops is moved to the middle of its block only when there is ground under that middle | our fix `fix/fullstop-keep-footing` | [#422](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/422) open | both | a release has #422 |
| What a dig or a placement does after its path is reset no longer touches the next path's flags, locks or keys | our fix `fix/ignore-stale-dig-and-place` | [#423](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/423) open | both | a release has #423 |
| A dig doesn't start while a block is being placed, so it doesn't take the hand the placement clicks with | our fix `fix/no-dig-while-placing` | [#425](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/425) open | both | a release has #425 |
| Bedrock's spreading water and lava (`flowing_water`, `flowing_lava`) are liquids, and spreading lava is avoided | our fix `fix/bedrock-flowing-liquids` | [#426](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/426) open | Bedrock | a release has #426 |
| A block a step was to dig that is already gone, or has turned into water, is passed by instead of dropping the path | our fix `fix/skip-dig-of-gone-block` | [#427](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/427) open | both | a release has #427 |
| Every node of a route already reached at the bot's own spot is passed by | our fix `fix/pass-reached-nodes-at-own-spot` | [#428](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/428) open | both | a release has #428 |
| A node with nothing to stand on is lowered once, not a block further at every partial update | our fix `fix/lower-node-over-air-once` | [#429](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/429) open | both | a release has #429 |
| While the bot waits to land before a dig it lets go of the keys, so a swimmer sinks and digs | our fix `fix/let-go-before-dig` | [#430](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/430) open | both | a release has #430 |
| The best tool for each kind of block is kept while the items stay the same, so searches underground are fast enough | our fix `fix/cache-best-harvest-tool` | [#431](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/431) open | both | a release has #431 |
| A pillar is built from the middle of the bot's cell, not from the edge where the server refuses the block | our fix `fix/pillar-from-middle` | [#432](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/432) open | both | a release has #432 |
| A swimmer under a roof breaks it to get out, climbs out onto the edge of broken ice, and steers for the middle of a one-wide hole | our fix `fix/water-exit-digs-roof` | [#433](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/433) open | both | a release has #433 |
| Sand or gravel that falls back into a cell the step dug is dug again, and falls that can't block the path don't reset it | our fix `fix/dig-again-what-falls-back` | [#434](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/434) open | both | a release has #434 |
| The walk gets copies of the search's nodes, so a search over several ticks goes on from the cells it chose | our fix `fix/keep-search-nodes-as-chosen` | [#435](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/435) open | both | a release has #435 |
| A bot on a ladder digs from where it hangs, sneaking to hold on | our fix `fix/dig-from-a-ladder` | [#436](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/436) open | both | a release has #436 |
| A block the bot's head is in is dug before anything on the route | our fix `fix/dig-out-head` | [#437](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/437) open | both | a release has #437 |
| A path fitted to where the bot is keeps the node before one that digs or places, so the bot doesn't dig out its own floor | our fix `fix/step-aside-before-dig` | [#438](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/438) open | both | a release has #438 |
| A swimmer that has risen past the next nodes straight up its column passes them by | our fix `fix/pass-nodes-swum-past` | [#439](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/439) open | both | a release has #439 |
| A swimmer a block or more over its next node lets go of jump and sinks to it | our fix `fix/sink-to-node-below` | [#440](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/440) open | both | a release has #440 |
| A column of vines is a way down, walked to slowly and kept to the wall, where it was a drop too long to take | our fix `fix/drop-through-climbables` | [#442](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/442) open | both | a release has #442 |
| A search started in the air with a full block in the feet's cell starts on top of it, not inside it | our fix `fix/start-above-landed-block` | [#443](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/443) open | both | a release has #443 |
| A path planned again while the bot is in the air waits for it to land | our fix `fix/plan-after-landing` | [#444](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/444) open | both | a release has #444 |
| With a goal and no route to walk this tick, the bot lets go of the walking keys and stands | our fix `fix/stand-without-a-route` | [#445](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/445) open | both | a release has #445 |
| No block is placed under the next cell from a ladder or vine cell, where backing to the edge climbs out of reach | our fix `fix/no-bridge-from-climbables` | [#448](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/448) open | both | a release has #448 |

Every row's long story (what the bot did without it) is in its pull request.

## Releases

| Tag | Date | What changed |
|---|---|---|
| `v2.4.5-int.1` | 2026-12-21 | First tag of `integration`: `release-2.4.5-fixes` (Java) and `bedrock-combined` (Bedrock) in one. Same code as `bedrock-combined` (`3f72b8a`); for Java that adds #388, #406 and #426, each of which acts only on Bedrock |

## Working Here

- **Remotes:** `origin` is this fork, `upstream` is PrismarineJS/mineflayer-pathfinder.
- **Upstream moved:** `git fetch upstream`, `git push origin upstream/master:master`. `integration` takes a new
  release tag, not `master`, and moving to it means redoing Mindcraft-CE's patch for it in Mindcraft. A row
  upstream has merged is marked "merged upstream" and taken out at the next tag.
- **A new fix:** branch `fix/<name>` from `upstream/master` with a test; that is what is offered upstream. For
  `integration`, cut a branch from `integration`, put the same change on it (`git cherry-pick -x`, or by hand
  where 2.4.5's lines differ), `git merge --no-ff` it into `integration`, and add its row here in the same
  merge. Offer the fix upstream once a Mindcraft release has it.
- **Someone else's pull request:** `git fetch upstream pull/<n>/head:pr/<n>`. A pull request made on `master`
  goes in the same way as a fix: its own commits on a branch from `integration`, merged, with a row naming the
  head commit taken. If the pull request moves on, take its new commits the same way.
- **Release:** tag the `integration` tip `v<package version>-int.<n>` (annotated, never moved; `<n>` starts at 1 for each upstream version and counts up), add a row
  under Releases, push the branch and the tag, then point Mindcraft's `package.json` at the tag.
- **Testing:** `npm install`, then `npx mocha` (offline: the tests run their own small protocol server, no game
  server). `npx standard` for lint. Release 2.4.5 fails two tests on its own (`GoalFollow`, which reads a
  missing entity, and `canPathWithBreakingObstructed`); `integration` fails only `GoalFollow`.

The system across all the forks is described in Mindcraft's `docs/library-forks.md`.
