# This Fork

`lantern-eight/mineflayer-pathfinder` is a fork of
[PrismarineJS/mineflayer-pathfinder](https://github.com/PrismarineJS/mineflayer-pathfinder) kept for the
[Mindcraft-CE Fair-Play Integration Fork](https://github.com/lantern-eight/mindcraft-ce), a Minecraft AI
player for Java and Bedrock Edition. It carries work that isn't in an upstream release yet: what upstream
`master` has gained since release 2.4.5, our own walking, digging and swimming fixes, and five open pull
requests by others, two of them for Bedrock. Mindcraft installs it from a tag of the `integration` branch.

It is built on upstream `master` at `0eb15c1`. Release 2.4.5 is the newest on npm, and `master` is 21 commits
past it with the package version still 2.4.5: a search that keeps its cheapest node first (#369), water plants
and waterlogged blocks as water (#384), swimming up and out onto a bank (#394), no diagonal cuts round a
corner and no diagonal jumps up (#393), `goto` rejecting a goal it has no path to where it resolved, and
`stop()` doing nothing while idle (#375), doors and gates walked through their middle (#372), and
`createHuman`, a walker of its own that Mindcraft doesn't call (#374 and after). Until 2026-12-21 this
fork stood on release 2.4.5 with three of those commits copied onto it; it moved because every fix here is cut
from `master`, and on a release each had to be copied in by hand.

Mindcraft-CE patches the pathfinder (`patches/mineflayer-pathfinder+2.4.5.patch`, named for the package
version). Mindcraft keeps that patch made for this branch's code.

## Branches

| Branch | What it is |
|---|---|
| `master` | Upstream's `master`, exactly. Never committed to |
| `integration` | Upstream `master` plus everything below, for both editions. Mindcraft pins its tags. Changes come in by merge only |
| `fix/<name>` | One fix of ours, cut from upstream `master`, offered upstream as a pull request |

## Changes on `integration`

| Change | From | Upstream | Edition | Leaves when |
|---|---|---|---|---|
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
| An ice ball in flight (Java 26.4) is passed through like a snowball, so it doesn't hold up a dig or a placement in its cell | our fix `offer/pass-ice-balls` | [#455](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/455) open | Java | a release has it |
| A bot that has arrived at an entity it follows goes on when the entity, having moved less than the range, stands out of that range | our fix `fix/follow-from-where-it-is` | [#451](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/451) open | both | a release has it |
| A step that places a block is given up after 3.5 seconds without progress until its click is sent, as every other step is: a bot knocked out of the column it was building in pressed its keys for good | our fix `fix/stuck-before-placing` | [#452](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/452) open | both | a release has it |
| The bot steps onto the top of a ladder that ends a block under the floor above, and jumps from there: it took itself to be on it while it hung on the ladder, let go and slid down again | our fix `fix/step-onto-ladder-top` | [#453](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/453) open | both | a release has it |
| The same before a jump across a gap from a ladder's top; and no jump is planned from a ladder the bot still hangs on, where there is nothing to jump from | our fix `fix/jump-from-ladder-top`, cut from `fix/step-onto-ladder-top` | not offered yet: it waits for #453, which it goes on top of | both | a release has #453 and it |
| The bot steps onto a ladder on an east or west wall from beside it: it steered for a spot right by the wall, ran into the ladder's own edge, and stood there | our fix `fix/step-onto-a-ladder-from-beside` | [#456](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/456) open | both | a release has it |
| The bot gets down a ladder from the floor above: it stopped on the ladder's own thin top or stepped over the gap beside it, and got stuck there | our fix `fix/down-a-ladder` | [#458](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/458) open | both | a release has it |
| A route keeps a step up the bot has yet to take, and the block a jump leaves from, until the bot is past it: the far side of the jump was nearer to the bot, which stood a block too low and jumped at the gap for good | our fix `fix/keep-the-step-up` | [#459](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/459) open | both | a release has it |
| A stop on Bedrock leaves the bot its speed as well as its place: the server slides the player to a stop from the keys alone, and a bot that took itself to have stopped dead was a third of a block away from where it is | our fix `fix/bedrock-stop-keeps-slide`, cut from `fix/bedrock-fullstop-no-shift` | not offered yet: it waits for #406, which it goes on top of | Bedrock | a release has #406 and it |
| A block that holds the bot up by its edge, with nothing but a drop under the cell the bot is in, is dug from the middle of that block: dug from where it stood, it let the bot fall beside it, down the whole drop | our fix `fix/dig-what-holds-the-bot`, cut from `fix/pillar-from-middle` | not offered yet: it waits for #432, which it goes on top of | both | a release has #432 and it |
| A bot that digs while it swims treads water, with its head out where it can reach the block from there; it stands on the bottom where it can dig from that, and otherwise keeps its depth. With every key let go it sank for as long as the dig lasted, out of reach of the block or out of air | our fix `fix/tread-water-while-digging`, cut from `fix/water-exit-digs-roof`; merged here as `take/tread-water-while-digging`, cut from `integration` | not offered yet: it waits for #433, which it goes on top of | both | a release has #433 and it |
| A route ends in the cell the goal asks for: on the edge of a bed the bot was near enough to its last step to count as arrived, with its middle over the next cell, and planned that step again on every tick without taking it | our fix `fix/arrive-in-the-last-cell` | [#457](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/457) open | both | a release has it |
| A way is found from the edge of a slab or of the low side of stairs, over a deep drop: the search began half a block under what the bot stands on, where the roof behind it was two blocks up, and found no way at all | our fix `fix/start-on-a-low-edge` | not offered: @Pix3lPirat3's [#411](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/411), open, mends the same | both | a release has #411, and `test/startOnLowEdge.js` passes on it |
| Coming down onto a node from which the way goes on slantwise past a corner with nothing under it, the bot steers for the node until it stands there: it took the next step in the air, landed at the far edge at a run and went over | our fix `fix/land-before-a-corner`; merged here as `take/land-before-a-corner`, cut from `integration` | [#454](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/454) open | both | a release has it |
| `GoalLookAtBlock` measures from the bot's eyes in the middle of its cell: from beside a block at head height, its east and south faces counted as out of sight, so a tunnel dug west or north took a step back before each block | @Kizuno18's PR, head `d73ca05` | [#441](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/441) open | both | a release has #441 |
| A gate or door someone opened while the bot walked up to it is walked through, not clicked shut | @NikonP's PR, head `246a1a8` | [#395](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/395) open | both | a release has #395 |
| The same on Bedrock, which keeps a gate's state as `open_bit`; and a step marked `closing`, which is there to shut a gate behind the bot, is still clicked | our fix `fix/skip-open-gate-by-edition`, cut from #395 | not offered yet: it waits for #395, which it goes on top of | both | a release has #395 and it |

Every row's long story (what the bot did without it) is in its pull request.

## Releases

| Tag | Date | What changed |
|---|---|---|
| `v2.4.5-int.1` | 2026-12-21 | First tag of `integration`: `release-2.4.5-fixes` (Java) and `bedrock-combined` (Bedrock) in one. Same code as `bedrock-combined` (`3f72b8a`); for Java that adds #388, #406 and #426, each of which acts only on Bedrock |
| `v2.4.5-int.2` | 2026-12-21 | The base moves from release 2.4.5 to upstream `master` (`0eb15c1`). New to the fork from it: #375 (`goto` rejects with `NoPath` where it resolved; `stop()` while idle is not kept for the next goal), #393 (diagonal moves), #372 (doorways), #351 (the placement cost of a bridged block is read from the right block), `GoalBreakBlock.isEnd`, `createHuman`, and vec3 0.2.0. Every change in the table above is as it was |
| `v2.4.5-int.3` | 2026-12-21 | `fix/pass-ice-balls`: an ice ball in flight (Java Edition 26.4's new thrown thing) is passed through like a snowball, so it no longer holds up a dig or a placement in its cell. Nothing else changed |
| `v2.4.5-int.4` | 2026-12-22 | `fix/follow-from-where-it-is`: a bot doesn't stand out of range of an entity it follows. Nothing else |
| `v2.4.5-int.5` | 2026-12-24 | Out of a shaft by a ladder that ends a block under the rim (`fix/step-onto-ladder-top`), and a placing step has the time limit of any other (`fix/stuck-before-placing`). Nothing else |
| `v2.4.5-int.6` | 2026-12-24 | The bot lands before it turns past a drop (`take/land-before-a-corner`). Nothing else |
| `v2.4.5-int.7` | 2026-12-27 | A block at head height right beside the bot is in view on all four sides (#441), and a gate or door that is open by the time the bot gets to it isn't clicked shut (#395, with `fix/skip-open-gate-by-edition`). Nothing else |
| `v2.4.5-int.8` | 2026-12-29 | From the top of a ladder the bot jumps across a gap, where it slid back down again and again (`fix/jump-from-ladder-top`). Nothing else |
| `v2.4.5-int.9` | 2026-12-29 | The bot gets onto a ladder from beside it, whichever wall it hangs on (`fix/step-onto-a-ladder-from-beside`). Nothing else |
| `v2.4.5-int.10` | 2026-12-29 | A bot on the edge of a bed goes on into the cell its route ends in (`fix/arrive-in-the-last-cell`). Nothing else |
| `v2.4.5-int.11` | 2026-12-30 | A bot leaning over the edge of a slab or stairs finds its way back (`fix/start-on-a-low-edge`). Nothing else |
| `v2.4.5-int.12` | 2026-12-30 | A route from the edge of a slab or stairs begins on that block, so it puts no block down against the air beside it (`fix/start-on-a-low-edge`, second commit). Nothing else |
| `v2.4.5-int.13` | 2026-12-30 | The bot gets down a ladder through a hole in the floor (`fix/down-a-ladder`). Nothing else |
| `v2.4.5-int.14` | 2027-01-02 | The bot takes the step up before a jump (`fix/keep-the-step-up`), digs what holds it up from the middle of it (`fix/dig-what-holds-the-bot`), and treads water while it digs afloat (`take/tread-water-while-digging`). On Bedrock, a stop leaves it the speed it slides on at (`fix/bedrock-stop-keeps-slide`). Nothing else |

## Working Here

- **Remotes:** `origin` is this fork, `upstream` is PrismarineJS/mineflayer-pathfinder.
- **Upstream moved:** `git fetch upstream`, `git push origin upstream/master:master`, then merge `master` (or the
  new release tag) into `integration`. A row upstream has merged is marked "merged upstream" and taken out at the
  next tag. A change to how routes are planned or walked changes how Mindcraft's bot walks, and Mindcraft-CE's
  patch is made again for the new code, so Mindcraft tests the new tag on its routes before it pins it.
- **A new fix:** branch `fix/<name>` from `upstream/master` with a test, then `git merge --no-ff fix/<name>` into
  `integration` and add its row here in the same merge. Offer it upstream once a Mindcraft release has it.
- **Someone else's pull request:** `git fetch upstream pull/<n>/head:pr/<n>`, merge `pr/<n>` into `integration`,
  add a row naming the head commit taken. If the pull request moves on, merge its new head.
- **Release:** tag the `integration` tip `v<package version>-int.<n>` (annotated, never moved; `<n>` starts at 1 for each upstream version and counts up), add a row
  under Releases, push the branch and the tag, then point Mindcraft's `package.json` at the tag.
- **Testing:** `npm install`, then `npx mocha` (offline: the tests run their own small protocol server, no game
  server). `npx standard` for lint. `integration` on `master` passes all of them (278 at `v2.4.5-int.14`); on release 2.4.5 it failed one
  (`GoalFollow`, which read a missing entity; `master`'s tests fixed it).

The system across all the forks is described in Mindcraft's `docs/library-forks.md`.
