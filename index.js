const { performance } = require('perf_hooks')

const AStar = require('./lib/astar')
const Move = require('./lib/move')
const Movements = require('./lib/movements')
const gotoUtil = require('./lib/goto')
const Lock = require('./lib/lock')

const Vec3 = require('vec3').Vec3

const Physics = require('./lib/physics')
const nbt = require('prismarine-nbt')
const interactableBlocks = require('./lib/interactable.json')

function inject (bot) {
  const ladderId = bot.registry.blocksByName.ladder.id
  const vineId = bot.registry.blocksByName.vine.id
  const airTypes = new Set(['air', 'cave_air', 'void_air'].map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined))
  let stateMovements = new Movements(bot)
  let stateGoal = null
  let astarContext = null
  let astartTimedout = false
  let dynamicGoal = false
  let path = []
  let pathUpdated = false
  let placementSent = false // the click for the block being placed is out, and placeBlock says how it went
  let digging = false
  // The block being dug for the path: its update is the plan going as planned, not news to plan again for
  let plannedDig = null
  // The cells the walk has dug since its goal was set, and for each step of the path the cells it dug for that
  // step, kept by the step's cell. Sand and gravel fall back into a cell dug under them, and the cells they fall
  // from open up: a player digs again what fell in, until it stops falling, and takes no notice of the rest.
  let dugCells = new Set()
  // After digging a block at the bot's head with sand or gravel over it: until when to wait for the next to fall
  let moreFallsUntil = 0
  let stepDigs = new Map()
  // Counts the paths dropped (resetPath): a dig or a placement remembers the count it began under, and once the
  // path it was for is gone its outcome no longer resets, unlocks or steers anything. Otherwise a placement
  // that failed after a reset reset the next path too, stopping the dig that path had begun, whose failure
  // reset the path again.
  let pathGeneration = 0
  // A search to start again from the world as it is, on the next tick: one was running when the path's own dig
  // opened a block, and it goes on from the world as it was before
  let searchAgain = false
  let placing = false
  let placingBlock = null
  let lastNodeTime = performance.now()
  let returningPos = null
  // A swimming bot has let itself sink to a node under it, and keeps off the jump key while its nodes are no
  // higher than its feet
  let sinking = false
  let backingToEdge = false // moveToEdge is holding back and sneak
  let stopPathing = false
  const physics = new Physics(bot)
  const lockPlaceBlock = new Lock()
  const lockEquipItem = new Lock()
  const lockUseBlock = new Lock()

  bot.pathfinder = {}

  bot.pathfinder.thinkTimeout = 5000 // ms
  bot.pathfinder.tickTimeout = 40 // ms, amount of thinking per tick (max 50 ms)
  bot.pathfinder.searchRadius = -1 // in blocks, limits of the search area, -1: don't limit the search
  bot.pathfinder.enablePathShortcut = false // disabled by default as it can cause bugs in specific configurations
  bot.pathfinder.LOSWhenPlacingBlocks = true

  // A path search asks for the best tool for every block it might break, thousands of times a search, and each
  // answer tries every item on the block. The answer depends only on the kind of block, the items and the bot's
  // effects, so it is kept per kind of block for as long as the same items and effects stay.
  let harvestTools = { items: [], effects: '', byType: new Map() }
  const sameItems = (a, b) => a.length === b.length && a.every((item, i) => item === b[i])
  const effectsKey = (effects) => {
    let key = ''
    for (const id in effects) key += `${id}:${effects[id]?.amplifier};`
    return key
  }

  bot.pathfinder.bestHarvestTool = (block) => {
    const availableTools = bot.inventory.items()
    const effects = bot.entity.effects
    const effectsNow = effectsKey(effects)
    if (!sameItems(availableTools, harvestTools.items) || effectsNow !== harvestTools.effects) {
      harvestTools = { items: availableTools, effects: effectsNow, byType: new Map() }
    }
    if (block.type !== undefined && harvestTools.byType.has(block.type)) return harvestTools.byType.get(block.type)

    let fastest = Number.MAX_VALUE
    let bestTool = null
    for (const tool of availableTools) {
      const enchants = (tool && tool.nbt) ? nbt.simplify(tool.nbt).Enchantments : []
      const digTime = block.digTime(tool ? tool.type : null, false, false, false, enchants, effects)
      if (digTime < fastest) {
        fastest = digTime
        bestTool = tool
      }
    }

    if (block.type !== undefined) harvestTools.byType.set(block.type, bestTool)
    return bestTool
  }

  bot.pathfinder.getPathTo = (movements, goal, timeout) => {
    const generator = bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout })
    const { value: { result, astarContext: context } } = generator.next()
    astarContext = context
    return result
  }

  const HALF_WIDTH = 0.3
  // The block beside the bot that holds it up by its edge, its middle over a cell with nothing in it or under it, or null
  function heldUpBy (pos) {
    if (!bot.entity.onGround) return null
    const cell = pos.floored()
    const height = pos.y - cell.y
    if ([0, -1].some(dy => bot.blockAt(cell.offset(0, dy, 0))?.boundingBox !== 'empty')) return null
    let nearest = null
    let least = Infinity
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const x = pos.x - cell.x - dx
        const z = pos.z - cell.z - dz
        const holds = dy => ([x0, , z0, x1, y1, z1]) => Math.abs(dy + y1 - height) < 0.01 &&
          x + HALF_WIDTH > x0 && x - HALF_WIDTH < x1 && z + HALF_WIDTH > z0 && z - HALF_WIDTH < z1
        const away = (x - 0.5) ** 2 + (z - 0.5) ** 2
        const dy = [0, -1].find(dy => bot.blockAt(cell.offset(dx, dy, dz))?.shapes?.some(holds(dy)))
        if (away < least && dy !== undefined) {
          nearest = cell.offset(dx, dy, dz)
          least = away
        }
      }
    }
    return nearest
  }

  // That block when it is a low one, or null. A carpet is no such block: the search takes it for part of the floor it lies on.
  function lowBlockUnder (pos) {
    const held = heldUpBy(pos)
    return held && held.y === Math.floor(pos.y) && pos.y - held.y >= 0.1 ? held : null
  }

  bot.pathfinder.getPathFromTo = function * (movements, startPos, goal, options = {}) {
    const optimizePath = options.optimizePath ?? true
    const resetEntityIntersects = options.resetEntityIntersects ?? true
    const timeout = options.timeout ?? bot.pathfinder.thinkTimeout
    const tickTimeout = options.tickTimeout ?? bot.pathfinder.tickTimeout
    const searchRadius = options.searchRadius ?? bot.pathfinder.searchRadius
    let start
    if (options.startMove) {
      start = options.startMove
    } else {
      const p = startPos.floored()
      const dy = startPos.y - p.y
      const b = bot.blockAt(p) // The block we are standing in
      // Offset the floored bot position by one if we are standing on a block that has not the full height but is solid
      let offset = (b && dy > 0.001 && bot.entity.onGround && !stateMovements.emptyBlocks.has(b.type)) ? 1 : 0
      // In the air, the cell the feet are in can hold a full block placed under the bot as it rises: a pillar's
      // block whose update arrived while the bot was still going up past it. The bot is about to stand on it, so the
      // search starts on top of it rather than inside it, where no move but digging leads anywhere
      if (!offset && b && dy > 0.001 && !bot.entity.onGround && b.boundingBox === 'block') offset = 1
      // Over the edge of a low block, a slab or the low side of stairs, with nothing under its own cell, the bot is on the block
      // beside it: from its own cell there is no way back up, and nothing to place a block against
      const held = offset ? null : lowBlockUnder(startPos)
      start = held
        ? new Move(held.x, held.y + 1, held.z, movements.countScaffoldingItems(), 0)
        : new Move(p.x, p.y + offset, p.z, movements.countScaffoldingItems(), 0)
    }
    if (movements.allowEntityDetection) {
      if (resetEntityIntersects) {
        movements.clearCollisionIndex()
      }
      movements.updateCollisionIndex()
    }
    const astarContext = new AStar(start, movements, goal, timeout, tickTimeout, searchRadius)
    let result = astarContext.compute()
    if (optimizePath) result.path = routeToWalk(result.path)
    yield { result, astarContext }
    while (result.status === 'partial') {
      result = astarContext.compute()
      if (optimizePath) result.path = routeToWalk(result.path)
      yield { result, astarContext }
    }
  }

  Object.defineProperties(bot.pathfinder, {
    goal: {
      get () {
        return stateGoal
      }
    },
    movements: {
      get () {
        return stateMovements
      }
    }
  })

  // Is the bot on a ladder: its feet in a block the movements climb?
  function onClimbable () {
    const block = bot.blockAt(bot.entity.position.floored(), false)
    return Boolean(block && stateMovements?.climbables.has(block.type))
  }

  // A path is planned again from where the bot is. In the air that is a cell it is about to fall out of: at the
  // top of a jump in a shaft one block wide, over a pillar's block that did not take, no move leads anywhere from
  // there and the search finds no path at all. So the search waits for the bot to land, which takes a moment.
  // Swimming or on a ladder the bot is planned for at once, and a bot not down after a while is planned for where
  // it is.
  const LANDING_WAIT = 2000
  let airborneSince = null
  function waitingToLand () {
    if (bot.entity.onGround || bot.entity.isInWater || onClimbable()) {
      airborneSince = null
      return false
    }
    const now = performance.now()
    if (airborneSince === null) airborneSince = now
    return now - airborneSince < LANDING_WAIT
  }

  // Holding on to a ladder while a block is dug from it: sneaking, which keeps the bot from sliding down. Let go
  // of when the dig ends, or when its path is dropped.
  let holdingOn = false
  function holdOn () {
    holdingOn = true
    bot.setControlState('sneak', true)
  }
  function letGo () {
    if (!holdingOn) return
    holdingOn = false
    bot.setControlState('sneak', false)
  }

  // A bot that digs while it swims treads water: with no key held it would sink for as long as the dig lasts, out of
  // reach of the block or out of breath. It keeps its head out where it can reach the block from there. Where it can't,
  // under a roof or far down, it lets itself sink to the bottom if that is near enough to dig from, for a dig goes five
  // times as fast standing, and otherwise keeps the depth it is at. In water it can stand in with its head out it stands.
  const DIG_REACH = 4.5
  let treadingAt = null // the height its feet keep, Infinity for the top of the water, null when it treads none
  function startTreading (block) {
    const { x, y, z } = bot.entity.position
    const eyeHeight = bot.entity.eyeHeight ?? 1.62
    const endOfWater = (height, step) => {
      const cell = new Vec3(x, height, z).floored()
      while (stateMovements.liquids.has(bot.blockAt(cell, false)?.type)) cell.y += step
      return cell
    }
    const inReach = eyeY => {
      const eye = new Vec3(x, eyeY, z)
      const nearest = block.position.clone().max(eye).min(block.position.offset(1, 1, 1))
      return nearest.distanceTo(eye) <= DIG_REACH
    }
    const inCell = stateMovements.liquids.has(bot.blockAt(new Vec3(x, y, z).floored(), false)?.type) ? y : y - 1 // bobbing, its feet can be over the water
    const standing = endOfWater(inCell, -1).y + 1 + eyeHeight // where its eyes are with its feet on the bottom
    if (standing >= endOfWater(inCell, 1).y && inReach(standing)) return
    const surface = endOfWater(y + eyeHeight, 1)
    if (airTypes.has(bot.blockAt(surface, false)?.type) && inReach(surface.y)) treadingAt = Infinity
    else if (!inReach(standing)) treadingAt = y
  }
  function treadWater () {
    if (treadingAt !== null) bot.setControlState('jump', bot.entity.position.y < treadingAt)
  }
  function stopTreading () {
    if (treadingAt === null) return
    treadingAt = null
    bot.setControlState('jump', false)
  }

  function detectDiggingStopped () {
    digging = false
    bot.removeListener('diggingAborted', detectDiggingStopped)
    bot.removeListener('diggingCompleted', detectDiggingStopped)
  }

  // The block the bot's eyes are in, when it is a solid one the walk may dig: sand or gravel fallen onto the
  // bot, say. Null otherwise.
  function blockAtHead () {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0)
    const cell = eye.floored()
    const block = bot.blockAt(cell, false)
    if (!block || block.boundingBox !== 'block' || block.diggable === false) return null
    if (!stateMovements.canDig || stateMovements.blocksCantBreak.has(block.type) || stateMovements.exclusionBreak(block) >= 100) return null
    // In the block itself, not only in the cell of a thin one
    const inShape = shape => eye.x - cell.x >= shape[0] && eye.x - cell.x <= shape[3] && eye.y - cell.y >= shape[1] &&
      eye.y - cell.y <= shape[4] && eye.z - cell.z >= shape[2] && eye.z - cell.z <= shape[5]
    if (block.shapes && block.shapes.length > 0 && !block.shapes.some(inShape)) return null
    return block
  }

  // A bot with its head in a block loses health until its head is free, so that block is dug before anything on
  // the route, and again each time more falls in: with sand or gravel over it, the bot waits a moment for the
  // next block to fall instead of turning to the route's own digs. It digs without turning: the crosshair is in
  // the block whichever way the bot faces. Returns true while this is what the bot is doing.
  function digOutHead () {
    if (digging) return false
    if (!bot.entity.onGround && !bot.entity.isInWater) return false
    const block = blockAtHead()
    if (!block) return performance.now() < moreFallsUntil
    const over = bot.blockAt(block.position.offset(0, 1, 0), false)
    const moreFalls = !!over && stateMovements.gravityBlocks.has(over.type)
    digging = true
    dugCells.add(block.position.toString())
    const tool = bot.pathfinder.bestHarvestTool(block)
    fullStop()
    const digBlock = () => {
      bot.dig(block, 'ignore')
        .catch(_ignoreError => {})
        .then(function () {
          lastNodeTime = performance.now()
          moreFallsUntil = moreFalls ? performance.now() + 600 : 0
          detectDiggingStopped()
        })
    }
    if (!tool) {
      digBlock()
    } else {
      bot.equip(tool, 'hand')
        .catch(_ignoreError => {})
        .then(() => digBlock())
    }
    return true
  }

  function resetPath (reason, clearStates = true) {
    if (!stopPathing && path.length > 0) bot.emit('path_reset', reason)
    // A dig or a placement still under way belongs to the path being dropped: what comes of it is no longer
    // the next path's business (see pathGeneration).
    pathGeneration++
    path = []
    plannedDig = null
    letGo()
    stopTreading()
    stepDigs = new Map()
    if (digging) {
      // Listen once, however many resets happen while this dig is stopping
      detectDiggingStopped()
      digging = true
      bot.on('diggingAborted', detectDiggingStopped)
      bot.on('diggingCompleted', detectDiggingStopped)
      bot.stopDigging()
    }
    placing = false
    // A walk back to the middle of the cell after placing a block belongs to the path being dropped: kept,
    // it would run before anything else on every tick, the new goal would never be planned, and with no goal
    // at all the bot would still walk.
    returningPos = null
    centring = false
    standingIn = null
    sinking = false
    pathUpdated = false
    airborneSince = null
    astarContext = null
    searchAgain = false
    lockEquipItem.release()
    lockPlaceBlock.release()
    lockUseBlock.release()
    stateMovements.clearCollisionIndex()
    if (clearStates) {
      bot.clearControlStates()
    } else if (backingToEdge) {
      // The next path may only walk, and back held under it would take the bot over the edge
      bot.setControlState('back', false)
      bot.setControlState('sneak', false)
    }
    backingToEdge = false
    if (stopPathing) return stop()
  }

  bot.pathfinder.setGoal = (goal, dynamic = false) => {
    dugCells = new Set()
    stepDigs = new Map()
    stateGoal = goal
    dynamicGoal = dynamic
    bot.emit('goal_updated', goal, dynamic)
    resetPath('goal_updated')
  }

  bot.pathfinder.setMovements = (movements) => {
    stateMovements = movements
    resetPath('movements_updated')
  }

  bot.pathfinder.isMoving = () => path.length > 0
  bot.pathfinder.isMining = () => digging
  bot.pathfinder.isBuilding = () => placing

  bot.pathfinder.goto = (goal) => {
    return gotoUtil(bot, goal)
  }

  bot.pathfinder.stop = () => {
    // Nothing is running, so there is nothing to stop; the flag would otherwise survive until the
    // next goal and stop that one instead.
    if (!stateGoal && path.length === 0) return
    stopPathing = true
  }

  bot.on('physicsTick', monitorMovement)

  // The route as the walk gets it: copies of the search's nodes, each moved to the exact spot to stand on.
  // The search keeps its own nodes on their cells, because a search that takes more than one tick goes on
  // from them at its next tick. A copy shares its node's lists of blocks to break and place, which the walk
  // empties as it goes.
  function routeToWalk (path) {
    return postProcessPath(path.map(node => Object.assign(Object.create(Object.getPrototypeOf(node)), node)))
  }

  function postProcessPath (path) {
    for (let i = 0; i < path.length; i++) {
      const curPoint = path[i]
      // A useOne (open a gate/door on the way through) is a click, not a placement:
      // it must not stop the pass, or this node and every one after it keep their
      // raw corner coordinates and the executor steers into the frame
      if (curPoint.toBreak.length > 0 || curPoint.toPlace.some(p => !p.useOne)) break
      const b = bot.blockAt(new Vec3(curPoint.x, curPoint.y, curPoint.z))
      // An openable block is a doorway: its node is the floor centre. getPositionOnTopOf
      // would put it on top of the swung-open leaf (offset ~0.9 and a block up), which
      // the walk simulation can never reach — the bot stands in the open doorway until 'stuck'
      const doorway = stateMovements && stateMovements.openable && b && stateMovements.openable.has(b.type)
      const liquid = b && b.boundingBox === 'empty' && (stateMovements.liquids.has(b.type) || b.isWaterlogged === true)
      if (b && (liquid || doorway || ((b.type === ladderId || b.type === vineId) && i + 1 < path.length && path[i + 1].y < curPoint.y))) {
        curPoint.x = Math.floor(curPoint.x) + 0.5
        curPoint.y = Math.floor(curPoint.y)
        curPoint.z = Math.floor(curPoint.z) + 0.5
        continue
      }
      let np = getPositionOnTopOf(b)
      // A node whose own cell is still filled to the top has no spot to stand on yet: its last block is being
      // dug (toBreak is emptied as each dig starts, before the block is gone), or a block was put there since
      // the route was planned. The top of that block is the cell above, and every later partial path update
      // runs this pass on the same nodes again, raising the node another block each time: once the dig was
      // done, the bot was sent to a spot ten blocks up inside the rock and stood still until the search timed
      // out. So it is left as it is, with the nodes after it, as for a node with digging still to do, until a
      // later pass finds the cell open. (A ladder fills its cell to the top too, but is climbed in, not dug.)
      if (np && np.y >= b.position.y + 1 && !(stateMovements && stateMovements.climbables.has(b.type))) break
      if (np === null) np = getPositionOnTopOf(bot.blockAt(new Vec3(curPoint.x, curPoint.y - 1, curPoint.z)))
      if (np) {
        curPoint.x = np.x
        curPoint.y = np.y
        curPoint.z = np.z
      } else {
        // Nothing to stand on in the node's cell or under it. The node goes a block under the cell the search
        // chose (its hash), not under wherever the last pass left it: every later partial path update runs this
        // pass on the same nodes again, and each one lowered the node another block. Sunk far enough, the bot was
        // taken to be past it, and the walk went on to the next step, which began by digging out the block under
        // the bot.
        const cellY = curPoint.hash ? Number(curPoint.hash.split(',')[1]) : Math.floor(curPoint.y)
        curPoint.x = Math.floor(curPoint.x) + 0.5
        curPoint.y = cellY - 1
        curPoint.z = Math.floor(curPoint.z) + 0.5
      }
    }

    if (!bot.pathfinder.enablePathShortcut || stateMovements.exclusionAreasStep.length !== 0 || path.length === 0) return path

    const newPath = []
    let lastNode = bot.entity.position
    for (let i = 1; i < path.length; i++) {
      const node = path[i]
      if (Math.abs(node.y - lastNode.y) > 0.5 || node.toBreak.length > 0 || node.toPlace.length > 0 || !physics.canStraightLineBetween(lastNode, node)) {
        newPath.push(path[i - 1])
        lastNode = path[i - 1]
      }
    }
    newPath.push(path[path.length - 1])
    return newPath
  }

  function pathFromPlayer (path) {
    if (path.length === 0) return
    let minI = 0
    let minDistance = 1000
    for (let i = 0; i < path.length; i++) {
      const node = path[i]
      if (node.toBreak.length !== 0 || node.toPlace.length !== 0) break
      const dist = bot.entity.position.distanceSquared(node)
      if (dist <= minDistance) {
        minDistance = dist
        minI = i
      }
    }
    // check if we are between 2 nodes
    const n1 = path[minI]
    // check if node already reached
    const dx = n1.x - bot.entity.position.x
    const dy = n1.y - bot.entity.position.y
    const dz = n1.z - bot.entity.position.z
    const reached = Math.abs(dx) <= 0.35 && Math.abs(dz) <= 0.35 && Math.abs(dy) < 1
    if (minI + 1 < path.length && n1.toBreak.length === 0 && n1.toPlace.length === 0) {
      const n2 = path[minI + 1]
      const d2 = bot.entity.position.distanceSquared(n2)
      const d12 = n1.distanceSquared(n2)
      // A node that digs or places is worked from the node before it, so the bot goes to that node first,
      // however near the next one it is: the next may dig the very block the bot stands on.
      const works = n2.toBreak.length !== 0 || n2.toPlace.length !== 0
      // Nor is the next node gone to past a step up that the bot has yet to take, or past the block a jump leaves from:
      // there is no way to it from here, however near it is. Once the bot is past that block, on its jump, it is not
      // turned back.
      const p = bot.entity.position
      const inCell = Math.floor(n1.x) === Math.floor(p.x) && Math.floor(n1.z) === Math.floor(p.z)
      const along = ((p.x - n1.x) * (n2.x - n1.x) + (p.z - n1.z) * (n2.z - n1.z)) / (Math.hypot(n2.x - n1.x, n2.z - n1.z) || 1)
      const below = dy > 0.5 && (n2.parkour || n2.y >= n1.y)
      const leadsOn = !inCell && (below ? along < 1 : n2.parkour && along < 0.5)
      minI += (d12 > d2 && !works && !leadsOn) || reached ? 1 : 0
    }

    path.splice(0, minI)
  }

  // How many nodes at the start of the path are a block or more under a bot at `p`, each followed by a node
  // straight over it. A node with something to dig or place is not counted, nor any after it.
  function nodesSwumPast (p) {
    let passed = 0
    while (passed + 1 < path.length) {
      const node = path[passed]
      const next = path[passed + 1]
      if (node.y - p.y > -1 || node.toBreak.length > 0 || node.toPlace.length > 0) break
      if (Math.floor(next.x) !== Math.floor(node.x) || Math.floor(next.z) !== Math.floor(node.z) || next.y <= node.y) break
      passed++
    }
    return passed
  }

  // Is there a solid block just over the bot's head?
  function headAgainstRoof () {
    const head = bot.entity.position.offset(0, (bot.entity.height ?? 1.8) + 0.1, 0)
    return bot.blockAt(head, false)?.boundingBox === 'block'
  }

  function isPositionNearPath (pos, path) {
    let prevNode = null
    for (const node of path) {
      let comparisonPoint = null
      if (
        prevNode === null ||
        (
          Math.abs(prevNode.x - node.x) <= 2 &&
          Math.abs(prevNode.y - node.y) <= 2 &&
          Math.abs(prevNode.z - node.z) <= 2
        )
      ) {
        // Unoptimized path, or close enough to last point
        // to just check against the current point
        comparisonPoint = node
      } else {
        // Optimized path - the points are far enough apart
        //   that we need to check the space between them too

        // First, a quick check - if point it outside the path
        // segment's AABB, then it isn't near.
        const minBound = prevNode.min(node)
        const maxBound = prevNode.max(node)
        if (
          pos.x - 0.5 < minBound.x - 1 ||
          pos.x - 0.5 > maxBound.x + 1 ||
          pos.y - 0.5 < minBound.y - 2 ||
          pos.y - 0.5 > maxBound.y + 2 ||
          pos.z - 0.5 < minBound.z - 1 ||
          pos.z - 0.5 > maxBound.z + 1
        ) {
          continue
        }

        comparisonPoint = closestPointOnLineSegment(pos, prevNode, node)
      }

      const dx = Math.abs(comparisonPoint.x - pos.x - 0.5)
      const dy = Math.abs(comparisonPoint.y - pos.y - 0.5)
      const dz = Math.abs(comparisonPoint.z - pos.z - 0.5)
      if (dx <= 1 && dy <= 2 && dz <= 1) return true

      prevNode = node
    }

    return false
  }

  function closestPointOnLineSegment (point, segmentStart, segmentEnd) {
    const segmentLength = segmentEnd.minus(segmentStart).norm()

    if (segmentLength === 0) {
      return segmentStart
    }

    // t is like an interpolation from segmentStart to segmentEnd
    //  for the closest point on the line
    let t = (point.minus(segmentStart)).dot(segmentEnd.minus(segmentStart)) / segmentLength

    // bound t to be on the segment
    t = Math.max(0, Math.min(1, t))

    return segmentStart.plus(segmentEnd.minus(segmentStart).scaled(t))
  }

  // Return the average x/z position of the highest standing positions
  // in the block.
  function getPositionOnTopOf (block) {
    if (!block || block.shapes.length === 0) return null
    const p = new Vec3(0.5, 0, 0.5)
    let n = 1
    for (const shape of block.shapes) {
      const h = shape[4]
      if (h === p.y) {
        p.x += (shape[0] + shape[3]) / 2
        p.z += (shape[2] + shape[5]) / 2
        n++
      } else if (h > p.y) {
        n = 2
        p.x = 0.5 + (shape[0] + shape[3]) / 2
        p.y = h
        p.z = 0.5 + (shape[2] + shape[5]) / 2
      }
    }
    p.x /= n
    p.z /= n
    return block.position.plus(p)
  }

  /**
   * Stop the bot's movement and recenter to the center off the block when the bot's hitbox is partially beyond the
   * current blocks dimensions.
   */
  function fullStop () {
    bot.clearControlStates()
    backingToEdge = false

    // A Bedrock server moves the player itself, from the keys alone: there it slides on to a stop, whatever speed or place
    // the bot gives itself here. So on Bedrock a stop is letting go of the keys.
    if (bot.registry.type === 'bedrock') return

    // Force horizontal velocity to 0 (otherwise inertia can move us too far)
    // Kind of cheaty, but the server will not tell the difference
    bot.entity.velocity.x = 0
    bot.entity.velocity.z = 0

    const blockX = Math.floor(bot.entity.position.x) + 0.5
    const blockZ = Math.floor(bot.entity.position.z) + 0.5

    // Only over ground: a bot on its feet with nothing under the middle of its block is held up by the block
    // beside it, as it is when it sneaks to the rim of a ledge to place a block beyond it. Moved to the middle it
    // would fall.
    if (bot.entity.onGround) {
      const under = bot.blockAt(new Vec3(blockX, bot.entity.position.y - 0.01, blockZ))
      if (!under || under.boundingBox !== 'block') return
    }

    // Make sure our bounding box don't collide with neighboring blocks
    // otherwise recenter the position
    if (Math.abs(bot.entity.position.x - blockX) > 0.2) { bot.entity.position.x = blockX }
    if (Math.abs(bot.entity.position.z - blockZ) > 0.2) { bot.entity.position.z = blockZ }
  }

  // A pillar goes up from the middle of its cell. From near the edge the bot's body reaches into the next column,
  // and a block over that column at head height stops the jump a fifth of a block up: high enough to place, not
  // high enough to be out of the way of the block, so the server refuses it and the bot never gets up. On Java a
  // stop moves the bot to the middle of its cell; on Bedrock it can't, so the bot walks there, sneaking so it
  // doesn't overshoot, before it jumps. Returns true once the bot's body is inside the cell.
  let centring = false
  let standingIn = null // the cell it goes to the middle of before it digs what holds it up there
  function moveToMiddle (cell) {
    const dx = cell.x + 0.5 - bot.entity.position.x
    const dz = cell.z + 0.5 - bot.entity.position.z
    if (!bot.entity.onGround || (Math.abs(dx) <= 0.2 && Math.abs(dz) <= 0.2)) {
      if (centring) {
        centring = false
        bot.setControlState('forward', false)
        bot.setControlState('sneak', false)
      }
      return true
    }
    centring = true
    bot.setControlState('jump', false)
    bot.look(Math.atan2(-dx, -dz), bot.entity.pitch)
    bot.setControlState('sneak', true)
    bot.setControlState('forward', true)
    return false
  }

  function moveToEdge (refBlock, edge) {
    // If allowed turn instantly should maybe be a bot option
    const allowInstantTurn = false
    function getViewVector (pitch, yaw) {
      const csPitch = Math.cos(pitch)
      const snPitch = Math.sin(pitch)
      const csYaw = Math.cos(yaw)
      const snYaw = Math.sin(yaw)
      return new Vec3(-snYaw * csPitch, snPitch, -csYaw * csPitch)
    }
    // Target viewing direction while approaching edge
    // The Bot approaches the edge while looking in the opposite direction from where it needs to go
    // The target Pitch angle is roughly the angle the bot has to look down for when it is in the position
    // to place the next block
    const targetBlockPos = refBlock.offset(edge.x + 0.5, edge.y, edge.z + 0.5)
    const targetPosDelta = bot.entity.position.clone().subtract(targetBlockPos)
    const targetYaw = Math.atan2(-targetPosDelta.x, -targetPosDelta.z)
    const targetPitch = -1.421
    const viewVector = getViewVector(targetPitch, targetYaw)
    // While the bot is not in the right position rotate the view and press back while crouching
    if (bot.entity.position.distanceTo(refBlock.clone().offset(edge.x + 0.5, 1, edge.z + 0.5)) > 0.4) {
      bot.lookAt(bot.entity.position.offset(viewVector.x, viewVector.y, viewVector.z), allowInstantTurn)
      bot.setControlState('sneak', true)
      bot.setControlState('back', true)
      backingToEdge = true
      return false
    }
    bot.setControlState('back', false)
    backingToEdge = false
    return true
  }

  function moveToBlock (pos) {
    // minDistanceSq = Min distance sqrt to the target pos were the bot is centered enough to place blocks around him
    const minDistanceSq = 0.2 * 0.2
    const targetPos = pos.clone().offset(0.5, 0, 0.5)
    if (bot.entity.position.distanceSquared(targetPos) > minDistanceSq) {
      bot.lookAt(targetPos)
      bot.setControlState('forward', true)
      return false
    }
    bot.setControlState('forward', false)
    return true
  }

  const isLadder = pos => bot.blockAt(pos.floored(), false)?.type === ladderId

  // Is the bot still on its way up onto the top of a ladder that ends a block under the next step, or before a gap? A ladder carries a
  // player little past its end, so from there that step takes a jump, off the ladder's own thin top. The bot counts as
  // close to the node there well before it stands on it, with nothing to jump from: it goes on for the spot on the
  // ladder's top until it stands. Half a block over the ladder's end it is being carried on by what is there, an open
  // trapdoor that is climbed like the ladder, and has no need to.
  function climbingOntoLadder () {
    if (bot.entity.onGround || bot.entity.isInWater || path.length < 2) return false
    const [node, next] = path
    if ((next.y <= node.y && !next.parkour) || next.toBreak.length > 0 || next.toPlace.length > 0) return false
    if (isLadder(node) || !isLadder(node.offset(0, -1, 0))) return false
    return bot.entity.position.y < Math.floor(node.y) + 0.5
  }

  // Is the bot still coming down onto a node from which the way goes on slantwise past a corner with nothing under it?
  // It counts as close to the node from nearly a block over it. The next step taken from there, the speed it has carries
  // it on across the node as it falls, and it comes down at the far edge at a run, with the drop inside the corner beside
  // it. So it steers for the node until it stands there.
  function comingDownByADrop () {
    if (bot.entity.onGround || bot.entity.isInWater || path.length < 2) return false
    const [node, next] = path
    const dx = Math.floor(next.x) - Math.floor(node.x)
    const dz = Math.floor(next.z) - Math.floor(node.z)
    if (Math.abs(dx) !== 1 || Math.abs(dz) !== 1 || bot.entity.position.y - node.y < 0.01) return false
    const drops = (x, z) => ![0, -1].some(y => bot.blockAt(node.floored().offset(x, y, z), false)?.boundingBox === 'block')
    return drops(dx, 0) || drops(0, dz)
  }

  // A jump up or across a gap off the top of a ladder is made facing the way it goes: the top is a fifth of a block deep, less with a
  // trapdoor over it, and a bot that walks as it turns is off it before it has turned. True while the bot is turning.
  function turnsOnLadder (yaw, next) {
    const p = bot.entity.position
    if (!bot.entity.onGround || (next.y - p.y < 0.5 && !next.parkour) || isLadder(p) || !isLadder(p.offset(0, -0.01, 0))) return false
    if (Math.cos(yaw - bot.entity.yaw) > 0.995) return false
    bot.clearControlStates()
    bot.look(yaw, 0)
    return true
  }

  // Where to walk for a step onto a ladder from the cell beside it, or null for any other step. The node is by the wall the
  // ladder hangs on, and the ladder is a fifth of a block thick: steering for it from the side, the bot ran into the
  // ladder's edge and never got in front of it. So it makes for the open part of the cell, and once it is in there for
  // the wall, which is what it climbs by.
  function besideLadder (p, next) {
    if (bot.entity.isInWater) return null // it swims up instead
    const cell = new Vec3(Math.floor(next.x), Math.floor(p.y + 0.2), Math.floor(next.z))
    if (Math.abs(cell.x - Math.floor(p.x)) + Math.abs(cell.z - Math.floor(p.z)) !== 1) return null
    const ladder = bot.blockAt(cell, false)
    if (ladder?.type !== ladderId || !ladder.shapes[0]) return null
    const [x1, , z1, x2, , z2] = ladder.shapes[0]
    const open = (low, high) => 0.5 + 0.1 * Math.sign(1 - low - high)
    return cell.offset(open(x1, x2), 0, open(z1, z2))
  }

  // Where to be over a ladder for a step down onto it, or null for any other step. A ladder is a fifth of a block thick, and
  // its top is stood on: between it and the floor on the other side is a gap a fifth of a block wider than the bot. Making
  // for the middle of the cell at a walk, the bot stopped on the ladder's top or went over the gap, and never got down.
  function overLadder (p, next) {
    if (bot.entity.isInWater || p.y - next.y < 1) return null
    const cell = next.floored()
    const ladder = bot.blockAt(cell, false)
    if (ladder?.type !== ladderId || !ladder.shapes[0]) return null
    const [x1, , z1, x2, , z2] = ladder.shapes[0]
    const middle = (low, high) => high - low > 0.5 ? 0.5 : low < 0.5 ? (high + 1) / 2 : low / 2
    return cell.offset(middle(x1, x2), 0, middle(z1, z2))
  }

  function stop () {
    stopPathing = false
    stateGoal = null
    path = []
    returningPos = null
    bot.emit('path_stop')
    fullStop()
  }

  // Does a node of the path stand in this cell (its feet or its head), or on it?
  function pathUses (pos, under) {
    return path.some(node => Math.floor(node.x) === pos.x && Math.floor(node.z) === pos.z &&
      (under ? Math.floor(node.y) - 1 === pos.y : Math.floor(node.y) === pos.y || Math.floor(node.y) + 1 === pos.y))
  }

  bot.on('blockUpdate', (oldBlock, newBlock) => {
    if (!oldBlock || !newBlock) return
    if (isPositionNearPath(oldBlock.position, path) && oldBlock.type !== newBlock.type) {
      const pos = oldBlock.position
      // A block fallen back into a cell this walk dug (sand or gravel, falling from over it). Into a cell the
      // step under way dug, it is dug again; into one no step of the path stands in, it changes nothing. Planning
      // the whole route again for it stopped the dig under way and often set off another way, which dug under
      // another column of gravel: a bot buried in gravel dug at two columns by turns, for twenty seconds.
      if (newBlock.boundingBox === 'block' && dugCells.has(pos.toString())) {
        const step = path[0]
        if (step && stepDigs.get(step.hash)?.some(cell => cell.equals(pos))) {
          if (!step.toBreak.some(cell => pos.equals(new Vec3(cell.x, cell.y, cell.z)))) step.toBreak.unshift(pos.clone())
          return
        }
        if (!pathUses(pos, false)) return
      }
      // A cell opened up (a block falling out of it, say) that no node stands on: more room can't block the way.
      // The block being dug is left to the rule below.
      const opened = newBlock.boundingBox === 'empty' && !bot.pathfinder.movements?.liquids?.has(newBlock.type)
      if (opened && !pathUses(pos, true) && !(plannedDig && pos.equals(plannedDig))) return
      // The block the path is digging, now gone: the path already allowed for that, so it is kept. What a new plan
      // did that is still needed is done here: the steps past a dig are left where the search put them, not on the
      // spot to stand on, until the dig is done (postProcessPath stops at it). A search still running goes on from
      // the world as it was before the block went, so the routes it hands on are planned round a block that is gone:
      // a new search starts from the world as it is on the next tick, and its routes take the place of the one being
      // walked (searchAgain). The path isn't reset for it, so a dig under way goes on.
      if (plannedDig && oldBlock.position.equals(plannedDig) && newBlock.boundingBox === 'empty') {
        plannedDig = null
        if (astartTimedout) {
          astarContext = null
          astartTimedout = false
          searchAgain = true
        }
        path = postProcessPath(path)
        return
      }
      resetPath('block_updated', false)
    }
  })

  bot.on('chunkColumnLoad', (chunk) => {
    // Reset only if the new chunk is adjacent to a visited chunk
    if (astarContext) {
      const cx = chunk.x >> 4
      const cz = chunk.z >> 4
      if (astarContext.visitedChunks.has(`${cx - 1},${cz}`) ||
          astarContext.visitedChunks.has(`${cx},${cz - 1}`) ||
          astarContext.visitedChunks.has(`${cx + 1},${cz}`) ||
          astarContext.visitedChunks.has(`${cx},${cz + 1}`)) {
        resetPath('chunk_loaded', false)
      }
    }
  })

  // How far a bot drifts once it lets go of the keys, for each block a tick it moves (its speed as the tick ends):
  // its speed keeps a share of itself each tick, 0.91 in the air and 0.546 on ordinary ground, which adds up to
  // about eleven ticks of it in the air and two on the ground.
  const AIR_DRIFT = 11
  const GROUND_DRIFT = 2.2
  // How far off the middle of a column of vines, toward the wall they hang on, the walk down it aims.
  const VINE_WALL_SIDE = 0.1

  // The walk to `to` that drops through a climbable block with no collision box, a vine, ends in a column of vines
  // that slows the fall. Returns the way to the wall the vines hang on ({ x, z }, both 0 if there is none), or null
  // for any other walk.
  function vineDrop (from, to) {
    if (from.y - to.y < 1) return null
    const cell = new Vec3(Math.floor(to.x), 0, Math.floor(to.z))
    for (let y = Math.floor(from.y) - 1; y >= Math.floor(to.y); y--) {
      cell.y = y
      const block = stateMovements.getBlock(cell, 0, 0, 0)
      if (!block.climbable || block.physical) continue
      const wall = { x: 0, z: 0 }
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (stateMovements.getBlock(cell, dx, 0, dz).physical) { wall.x += dx; wall.z += dz }
      }
      return wall
    }
    return null
  }

  function monitorMovement () {
    // Test freemotion
    if (stateMovements && stateMovements.allowFreeMotion && stateGoal && stateGoal.entity) {
      const target = stateGoal.entity
      if (physics.canStraightLine([target.position])) {
        bot.lookAt(target.position.offset(0, 1.6, 0))

        if (target.position.distanceSquared(bot.entity.position) > stateGoal.rangeSq) {
          bot.setControlState('forward', true)
        } else {
          bot.clearControlStates()
        }
        return
      }
    }
    if (stateGoal) {
      if (!stateGoal.isValid()) {
        stop()
      } else if (stateGoal.hasChanged()) {
        resetPath('goal_moved', false)
      }
    }

    if (searchAgain) {
      searchAgain = false
      if (stateGoal && stateMovements) {
        const results = bot.pathfinder.getPathTo(stateMovements, stateGoal)
        bot.emit('path_update', results)
        path = results.path
        astartTimedout = results.status === 'partial'
        pathUpdated = true
      }
    } else if (astarContext && astartTimedout) {
      const results = astarContext.compute()
      results.path = routeToWalk(results.path)
      pathFromPlayer(results.path)
      bot.emit('path_update', results)
      path = results.path
      astartTimedout = results.status === 'partial'
    }

    if (bot.pathfinder.LOSWhenPlacingBlocks && returningPos) {
      // A bot that can't get back (it slipped off the edge, say) is stuck like on any other step.
      if (performance.now() - lastNodeTime > 3500) {
        resetPath('stuck')
        return
      }
      if (!moveToBlock(returningPos)) return
      returningPos = null
    }

    if (path.length === 0) {
      lastNodeTime = performance.now()
      if (stateGoal && stateMovements) {
        if (stateGoal.isEnd(bot.entity.position.floored())) {
          if (!dynamicGoal) {
            bot.emit('goal_reached', stateGoal)
            stateGoal = null
            fullStop()
          } else if (stateGoal.hasLeft?.(bot.entity.position.floored())) {
            resetPath('goal_moved', false)
          }
        } else if (!pathUpdated && !waitingToLand()) {
          const results = bot.pathfinder.getPathTo(stateMovements, stateGoal)
          bot.emit('path_update', results)
          path = results.path
          astartTimedout = results.status === 'partial'
          pathUpdated = true
        }
      }
    }

    // Buried: a block the bot's head is in comes before anything on the route
    if (stateGoal && stateMovements && !placing && digOutHead()) return

    if (path.length === 0) {
      // With a goal and no route to walk this tick, as while a search goes on over several ticks, the keys still
      // held are those of a route that is gone. The bot lets go of them and stands until it has a route: held,
      // they walk it on unsteered, off whatever edge is ahead. A swimming bot keeps the jump key, to stay afloat.
      if (stateGoal && stateMovements) {
        for (const control of ['forward', 'back', 'left', 'right', 'sprint']) bot.setControlState(control, false)
        if (!bot.entity.isInWater) bot.setControlState('jump', false)
      }
      return
    }

    let nextPoint = path[0]
    const p = bot.entity.position

    // Handle digging. Not while a block is being placed: while a search is still running, the next part of the
    // route can begin with a different step, and a dig begun then would take the hand the placement clicks with
    if (digging || (!placing && nextPoint.toBreak.length > 0)) {
      // The block to dig can be the one that holds the bot up, by its edge, with a drop under the bot's own cell. The bot goes
      // to the middle of it first, and comes down on what is under it.
      if (!digging) {
        const held = heldUpBy(p)
        if (held && nextPoint.toBreak.some(({ x, y, z }) => x === held.x && z === held.z && y <= held.y)) standingIn = held
        if (standingIn && !moveToMiddle(standingIn)) {
          if (performance.now() - lastNodeTime > 3500) resetPath('stuck')
          return
        }
        standingIn = null
      }
      // On the ground, or swimming: a block over the water (a roof of ice, say) is dug from under it, as the bot
      // floats against it. Waiting to land first, the bot sank to the bottom, too far below the roof to reach it
      // or too long without air, and drowned there.
      // Or on a ladder: the bot digs from where it hangs, sneaking to hold on. Letting go to land first, it
      // would slide down out of reach of the block.
      const hanging = !bot.entity.onGround && !bot.entity.isInWater && onClimbable()
      if (!digging && (bot.entity.onGround || bot.entity.isInWater || hanging)) {
        const b = nextPoint.toBreak.shift()
        const block = bot.blockAt(new Vec3(b.x, b.y, b.z), false)
        // The route was planned over the blocks as the search found them, and this one is gone: there is
        // nothing to dig, and digging air fails and would drop the whole path. Go on to the rest of the step.
        // So with a block that has turned into water or lava, as ice dug over water does: a liquid can't be dug,
        // and the dig of it never finished.
        if (block && (airTypes.has(block.type) || bot.pathfinder.movements?.liquids.has(block.type))) return
        digging = true
        plannedDig = new Vec3(b.x, b.y, b.z)
        // Noted as dug by this step as soon as it starts: the block can fall back in before the dig's own end
        // is heard of.
        const dugCell = plannedDig.clone()
        dugCells.add(dugCell.toString())
        if (!stepDigs.has(nextPoint.hash)) stepDigs.set(nextPoint.hash, [])
        stepDigs.get(nextPoint.hash).push(dugCell)
        const tool = bot.pathfinder.bestHarvestTool(block)
        fullStop()
        if (hanging) holdOn()
        if (bot.entity.isInWater && !bot.entity.onGround && block) startTreading(block)

        const generation = pathGeneration
        const digBlock = () => {
          bot.dig(block, true)
            .catch(_ignoreError => {
              // A dig stopped because its path was reset is no fault of the path planned since
              if (generation === pathGeneration) resetPath('dig_error')
            })
            .then(function () {
              lastNodeTime = performance.now()
              letGo()
              stopTreading()
              detectDiggingStopped()
            })
        }

        if (!tool) {
          digBlock()
        } else {
          bot.equip(tool, 'hand')
            .catch(_ignoreError => {})
            .then(() => digBlock())
        }
      } else if (!digging) {
        // Waiting in the air to land before the dig: let go of the keys. A bot still holding jump from its last
        // step or stroke can go on jumping, and never land to dig.
        bot.clearControlStates()
      }
      treadWater()
      return
    }
    // Handle block placement
    // TODO: sneak when placing or make sure the block is not interactive
    if (placing || nextPoint.toPlace.length > 0) {
      if (!placing) {
        placing = true
        placingBlock = nextPoint.toPlace.shift()
        fullStop()
        placementSent = false
        lastNodeTime = performance.now()
      }

      // Open gates or doors
      if (placingBlock?.useOne) {
        const refBlock = bot.blockAt(new Vec3(placingBlock.x, placingBlock.y, placingBlock.z))
        // A useOne only means "make this door/gate open". Another player may open it while the
        // bot walks up, so re-read the block: clicking an already-open door toggles it shut in
        // the bot's face (a replan at best, a stall in the doorway at worst). Mark the node done.
        // A step marked `closing` is there to shut an open gate behind the bot, so it is clicked.
        // Java keeps a gate's state as `open`, Bedrock as `open_bit`.
        const props = refBlock && refBlock.getProperties ? refBlock.getProperties() : null
        const alreadyOpen = props && !placingBlock.closing && (props.open === true || props.open === 'true' || Number(props.open_bit) === 1)
        if (alreadyOpen && stateMovements.openable.has(refBlock.type)) {
          placingBlock = nextPoint.toPlace.shift()
          if (!placingBlock) {
            placing = false
            lastNodeTime = performance.now()
          }
          return
        }
        if (!lockUseBlock.tryAcquire()) return
        bot.activateBlock(refBlock).then(() => {
          lockUseBlock.release()
          placingBlock = nextPoint.toPlace.shift()
        }, err => {
          console.error(err)
          lockUseBlock.release()
        })
        return
      }
      const block = stateMovements.getScaffoldingItem()
      if (!block) {
        resetPath('no_scaffolding_blocks')
        return
      }
      // A bot that can't get to where it places the block from (a wall between it and the edge, a roof over its jump)
      // is stuck like on any other step
      if (!placementSent && performance.now() - lastNodeTime > 3500) {
        resetPath('stuck')
        return
      }
      if (bot.pathfinder.LOSWhenPlacingBlocks && placingBlock.y === bot.entity.position.floored().y - 1 && placingBlock.dy === 0) {
        if (!moveToEdge(new Vec3(placingBlock.x, placingBlock.y, placingBlock.z), new Vec3(placingBlock.dx, 0, placingBlock.dz))) return
      }
      let canPlace = true
      if (placingBlock.jump) {
        if (!moveToMiddle(placingBlock)) return
        bot.setControlState('jump', true)
        canPlace = placingBlock.y + 1 < bot.entity.position.y
      }
      if (canPlace) {
        if (!lockEquipItem.tryAcquire()) return
        // The placement and the path it is for, kept: the path can be reset and another placement begun
        // before this one has an answer, and that answer is about this one only.
        const generation = pathGeneration
        const toPlace = placingBlock
        bot.equip(block, 'hand')
          .then(function () {
            // The path was reset meanwhile: resetPath has let go of the locks, and the next path may hold them
            if (generation !== pathGeneration) return
            lockEquipItem.release()
            const refBlock = bot.blockAt(new Vec3(toPlace.x, toPlace.y, toPlace.z), false)
            if (!lockPlaceBlock.tryAcquire()) return
            placementSent = true
            if (interactableBlocks.includes(refBlock.name)) {
              bot.setControlState('sneak', true)
            }
            bot.placeBlock(refBlock, new Vec3(toPlace.dx, toPlace.dy, toPlace.dz))
              .then(function () {
                if (generation !== pathGeneration) return
                // Dont release Sneak if the block placement was not successful
                // Stop backing up to the edge first (moveToEdge keeps pressing back while the placement is in
                // flight): back held without sneak walks the bot off the edge behind it.
                bot.setControlState('back', false)
                bot.setControlState('sneak', false)
                if (bot.pathfinder.LOSWhenPlacingBlocks && toPlace.returnPos) returningPos = toPlace.returnPos.clone()
              })
              .catch(_ignoreError => {
                if (generation === pathGeneration) resetPath('place_error')
              })
              .then(() => {
                if (generation !== pathGeneration) return
                lockPlaceBlock.release()
                placing = false
                lastNodeTime = performance.now()
              })
          })
          .catch(_ignoreError => {})
      }
      return
    }

    // Swimming up, the bot rises as it crosses to the next node, and can be a block or more over it when it gets
    // there. The nodes on up the same column of water that it is as far over are behind it: the next one is the
    // first it has yet to rise to.
    if (bot.entity.isInWater && Math.abs(nextPoint.x - p.x) <= 0.35 && Math.abs(nextPoint.z - p.z) <= 0.35) {
      const passed = nodesSwumPast(p)
      if (passed > 0) {
        path.splice(0, passed)
        nextPoint = path[0]
        lastNodeTime = performance.now()
      }
    }

    let dx = nextPoint.x - p.x
    const dy = nextPoint.y - p.y
    let dz = nextPoint.z - p.z
    // Swimming up to a node is arriving only close to it, but a node in the top cell of water under a roof can't be
    // reached closer than the bot's height allows: its head is against the roof. It is reached there, and the dig
    // of the roof, the next step, begins. Otherwise the bot pressed against the roof until it drowned.
    const underRoof = bot.entity.isInWater && dy > 0 && dy < 1 && headAgainstRoof()
    // The goal asks for the cell the route ends in, and where a block is higher on one side the spot to stand on there is
    // off the middle: a bot on the edge of a bed is close to that spot with its middle still over the next cell. It isn't
    // there yet. Taken as arrived, it planned the same single step again on every tick and never took it.
    const besideTheEnd = path.length === 1 && !stopPathing && !bot.entity.isInWater && stateGoal &&
      !stateGoal.isEnd(p.floored()) && !stateGoal.isEnd(p.floored().offset(0, 1, 0)) &&
      (Math.floor(nextPoint.x) !== Math.floor(p.x) || Math.floor(nextPoint.z) !== Math.floor(p.z))
    if (Math.abs(dx) <= 0.35 && Math.abs(dz) <= 0.35 && Math.abs(dy) < (bot.entity.isInWater && dy > 0 && !underRoof ? 0.25 : 1) && !climbingOntoLadder() && !comingDownByADrop() && !besideTheEnd) {
      // arrived at next point
      lastNodeTime = performance.now()
      if (stopPathing) {
        stop()
        return
      }
      path.shift()
      if (path.length === 0) { // done
        // If the block the bot is standing on is not a full block only checking for the floored position can fail as
        // the distance to the goal can get greater then 0 when the vector is floored.
        if (!dynamicGoal && stateGoal && (stateGoal.isEnd(p.floored()) || stateGoal.isEnd(p.floored().offset(0, 1, 0)))) {
          bot.emit('goal_reached', stateGoal)
          stateGoal = null
        }
        fullStop()
        return
      }
      // not done yet
      nextPoint = path[0]
      if (nextPoint.toBreak.length > 0 || nextPoint.toPlace.length > 0) {
        fullStop()
        return
      }
      dx = nextPoint.x - p.x
      dz = nextPoint.z - p.z
    }

    let vines
    // The step before a drop onto vines is walked, not sprinted: a server that runs the player's movement itself can
    // keep it sprinting for some ticks after the bot lets go, and carry it out over the column.
    const sprintable = stateMovements.allowSprinting && !(path.length > 1 && vineDrop(nextPoint, path[1]))
    if (turnsOnLadder(Math.atan2(-dx, -dz), nextPoint)) return
    const onto = besideLadder(p, nextPoint)
    const over = overLadder(p, nextPoint)
    bot.look(onto ? Math.atan2(p.x - onto.x, p.z - onto.z) : Math.atan2(-dx, -dz), 0)
    bot.setControlState('forward', true)
    bot.setControlState('jump', false)

    if (!bot.entity.isInWater) sinking = false
    if (onto) {
      bot.setControlState('sprint', false)
    } else if (over) {
      // It steers by where it would come to rest, not by where it is, and lets go of the keys once that is over the gap, or
      // while it is still turning.
      bot.setControlState('sprint', false)
      const v = bot.entity.velocity
      const drift = bot.entity.onGround ? GROUND_DRIFT : AIR_DRIFT
      const restX = over.x - (p.x + v.x * drift)
      const restZ = over.z - (p.z + v.z * drift)
      const yaw = Math.atan2(-restX, -restZ)
      const isThere = Math.abs(restX) < 0.08 && Math.abs(restZ) < 0.08
      if (!isThere) bot.look(yaw, 0)
      if (isThere || Math.cos(yaw - bot.entity.yaw) < 0.9) bot.setControlState('forward', false)
    } else if (bot.entity.isInWater) {
      // Swimming up, the bot keeps steering for the middle of the cell above until it is well inside it: the way up
      // may be a hole one block wide, and a bot 0.6 wide fits through that within 0.2 of the middle.
      const near = dy > 0 ? 0.15 : 0.35
      if (Math.abs(dx) <= near && Math.abs(dz) <= near) bot.setControlState('forward', false)
      // The bot swims up to stay afloat, except a block or more over the node it is making for: swimming up
      // would keep it over that node for good. There it lets itself sink, and goes on along the bottom until a
      // node is higher than its feet.
      const over = p.y - nextPoint.y
      if (over >= 1) sinking = true
      else if (over < -0.1) sinking = false
      bot.setControlState('jump', !sinking)
      bot.setControlState('sprint', false)
    } else if ((vines = vineDrop(p, nextPoint))) {
      // A column of vines is one block wide, and the bot reaches it at walking speed, without a jump, steering for
      // where it would come to rest rather than where it is: off the top, a fall in vines keeps its speed sideways
      // long enough to carry it out of the column. It aims a little off the middle toward the wall the vines hang
      // on, which bounds the column on that side, and lets go of the keys once it would stop there: it creeps off
      // the top and slides down.
      bot.setControlState('jump', false)
      bot.setControlState('sprint', false)
      const v = bot.entity.velocity
      const drift = bot.entity.onGround ? GROUND_DRIFT : AIR_DRIFT
      const restX = nextPoint.x + vines.x * VINE_WALL_SIDE - (p.x + v.x * drift)
      const restZ = nextPoint.z + vines.z * VINE_WALL_SIDE - (p.z + v.z * drift)
      if (Math.abs(restX) < 0.08 && Math.abs(restZ) < 0.08) bot.setControlState('forward', false)
      else bot.look(Math.atan2(-restX, -restZ), 0)
    } else if (sprintable && physics.canStraightLine(path, true)) {
      bot.setControlState('jump', false)
      bot.setControlState('sprint', true)
    } else if (sprintable && physics.canSprintJump(path)) {
      bot.setControlState('jump', true)
      bot.setControlState('sprint', true)
    } else if (physics.canStraightLine(path)) {
      bot.setControlState('jump', false)
      bot.setControlState('sprint', false)
    } else if (physics.canWalkJump(path)) {
      bot.setControlState('jump', true)
      bot.setControlState('sprint', false)
    } else {
      bot.setControlState('forward', false)
      bot.setControlState('sprint', false)
    }

    // check for futility
    if (performance.now() - lastNodeTime > 3500) {
      // should never take this long to go to the next node
      resetPath('stuck')
    }
  }
}

module.exports = {
  pathfinder: inject,
  Movements: require('./lib/movements'),
  goals: require('./lib/goals'),
  createHuman: require('./lib/human').createHuman
}
