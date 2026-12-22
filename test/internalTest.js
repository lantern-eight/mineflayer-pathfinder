/* eslint-env mocha */

const mineflayer = require('mineflayer')
const { goals, pathfinder, Movements, createHuman } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')
const mc = require('minecraft-protocol')
const assert = require('assert')
const { v4: uuidv4 } = require('uuid')
const PEntity = require('prismarine-entity')
const { once, on } = require('events')
const { Schematic } = require('prismarine-schematic')
const { promises: fs } = require('fs')
const path = require('path')
const Physics = require('../lib/physics')
const Move = require('../lib/move')

const Version = '1.16.5'
const ServerPort = 25567

/**
 * Returns a flat bedrock chunk with a single gold block in it.
 * @param {string} Version version
 * @returns {import('prismarine-chunk').Chunk}
 */
function flatMap (Version) {
  const targetBlock = new Vec3(12, 1, 8) // a gold block away from the spawn position
  const Block = require('prismarine-block')(Version)
  const Chunk = require('prismarine-chunk')(Version)
  const mcData = require('minecraft-data')(Version)
  const chunk = new Chunk()
  chunk.initialize((x, y, z) => {
    if (targetBlock.x === x && targetBlock.y === y && targetBlock.z === z) {
      return new Block(mcData.blocksByName.gold_block.id, 1, 0)
    }
    return y === 0 ? new Block(mcData.blocksByName.bedrock.id, 1, 0) : new Block(mcData.blocksByName.air.id, 1, 0) // Bedrock floor
  })
  return chunk
}

/**
 * A floating island: a platform, a three-deep trench across the whole chunk, two one-block steps
 * out of it and the ground beyond. Solid below the surface, void underneath the island.
 * @param {string} Version version
 * @returns {import('prismarine-chunk').Chunk}
 */
function trenchMap (Version) {
  const Block = require('prismarine-block')(Version)
  const Chunk = require('prismarine-chunk')(Version)
  const mcData = require('minecraft-data')(Version)
  const top = (z) => z <= 5 ? 56 : z <= 7 ? 53 : z === 8 ? 54 : z === 9 ? 55 : 56
  const chunk = new Chunk()
  chunk.initialize((x, y, z) => {
    if (y > top(z) || y < 40) return new Block(mcData.blocksByName.air.id, 1, 0)
    return new Block(mcData.blocksByName[y === top(z) ? 'cyan_terracotta' : 'stone'].id, 1, 0)
  })
  return chunk
}

/**
 * Reads the schematic parkour1.schem and returns a chunk containing the schematic content.
 * @param {string} Version version to be used
 * @returns {Promise<import('prismarine-chunk').Chunk>}
 */
async function parkourMap (Version) {
  const pwd = path.join(__dirname, './schematics/parkour1.schem')
  const readSchem = await Schematic.read(await fs.readFile(pwd), '1.18.2')
  const Block = require('prismarine-block')(Version)
  const Chunk = require('prismarine-chunk')(Version)
  const mcData = require('minecraft-data')(Version)
  const chunk = new Chunk()
  chunk.initialize((x, y, z) => {
    const block = readSchem.getBlock(new Vec3(x, y, z))
    if (block.name === 'air') return null
    // Different versions off schematic are not compatible with each other. Assumes block names between versions stay the same.
    const blockVersion = mcData.blocksByName[block.name]
    if (!blockVersion) return null
    return new Block(blockVersion.id, 1, 0)
  })
  return chunk
}

function generateChunkPacket (chunk) {
  const lights = chunk.dumpLight()
  return {
    x: 0,
    z: 0,
    groundUp: true,
    biomes: chunk.dumpBiomes !== undefined ? chunk.dumpBiomes() : undefined,
    heightmaps: {
      type: 'compound',
      name: '',
      value: {
        MOTION_BLOCKING: { type: 'longArray', value: new Array(36).fill([0, 0]) }
      }
    }, // send fake heightmap
    bitMap: chunk.getMask(),
    chunkData: chunk.dump(),
    blockEntities: [],
    trustEdges: false,
    skyLightMask: lights?.skyLightMask,
    blockLightMask: lights?.blockLightMask,
    emptySkyLightMask: lights?.emptySkyLightMask,
    emptyBlockLightMask: lights?.emptyBlockLightMask,
    skyLight: lights?.skyLight,
    blockLight: lights?.blockLight
  }
}

/**
 * Create a new 1.16 server and handle when clients connect.
 * @param {import('minecraft-protocol').Server} server
 * @param {import('vec3').Vec3} spawnPos
 * @param {string} Version
 * @param {boolean} useLoginPacket
 * @returns {Promise<void>}
 */
async function newServer (server, chunk, spawnPos, Version, useLoginPacket) {
  const mcData = require('minecraft-data')(Version)
  server = mc.createServer({
    'online-mode': false,
    version: Version,
    // 25565 - local server, 25566 - proxy server
    port: ServerPort
  })
  server.on('login', (client) => {
    let loginPacket
    if (useLoginPacket) {
      loginPacket = mcData.loginPacket
    } else {
      loginPacket = {
        entityId: 0,
        levelType: 'fogetaboutit',
        gameMode: 0,
        previousGameMode: 255,
        worldNames: ['minecraft:overworld'],
        dimension: 0,
        worldName: 'minecraft:overworld',
        hashedSeed: [0, 0],
        difficulty: 0,
        maxPlayers: 20,
        reducedDebugInfo: 1,
        enableRespawnScreen: true
      }
    }

    client.write('login', loginPacket)

    client.write('map_chunk', generateChunkPacket(chunk))

    client.write('position', {
      x: spawnPos.x,
      y: spawnPos.y,
      z: spawnPos.z,
      yaw: 0,
      pitch: 0,
      flags: 0x00
    })
  })

  await once(server, 'listening')
  return server
}

function add1x2Weight (entityIntersections, posX, posY, posZ, weight = 1) {
  entityIntersections[`${posX},${posY},${posZ}`] = entityIntersections[`${posX},${posY},${posZ}`] ?? 0
  entityIntersections[`${posX},${posY + 1},${posZ}`] = entityIntersections[`${posX},${posY + 1},${posZ}`] ?? 0

  entityIntersections[`${posX},${posY},${posZ}`] += weight
  entityIntersections[`${posX},${posY + 1},${posZ}`] += weight
}

describe('pathfinder Goals', function () {
  const mcData = require('minecraft-data')(Version)

  const targetBlock = new Vec3(12, 1, 8) // a gold block away from the spawn position
  const spawnPos = new Vec3(8.5, 1, 8.5) // Center of the chunk & center of the block

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server

  before(async () => {
    const chunk = flatMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
  })
  after(() => {
    bot.end()
    bot = null
    server.close()
  })

  describe('Goals', () => {
    beforeEach(() => {
      bot.entity.position = spawnPos.clone()
    })

    it('GoalBlock', () => {
      const goal = new goals.GoalBlock(targetBlock.x, targetBlock.y, targetBlock.z)
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.clone()
      assert.ok(goal.isEnd(bot.entity.position))
    })

    it('GoalNear', () => {
      const goal = new goals.GoalNear(targetBlock.x, targetBlock.y, targetBlock.z, 1)
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.offset(1, 0, 0)
      assert.ok(goal.isEnd(bot.entity.position))
    })

    it('GoalXZ', () => {
      const goal = new goals.GoalXZ(targetBlock.x, targetBlock.z)
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.offset(0, 1, 0)
      assert.ok(goal.isEnd(bot.entity.position))
    })

    it('GoalNearXZ', () => {
      const goal = new goals.GoalNearXZ(targetBlock.x, targetBlock.z, 1)
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.offset(1, 0, 0)
      assert.ok(goal.isEnd(bot.entity.position))
    })

    it('GoalY', () => {
      const goal = new goals.GoalY(targetBlock.y + 1)
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.offset(0, 1, 0)
      assert.ok(goal.isEnd(bot.entity.position))
    })

    it('GoalGetToBlock', () => {
      const goal = new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z)
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.offset(1, 0, 0)
      assert.ok(goal.isEnd(bot.entity.position))
    })

    it('GoalCompositeAny', () => {
      const targetBlock2 = new Vec3(10, 1, 0)
      const goal1 = new goals.GoalBlock(targetBlock.x, targetBlock.y, targetBlock.z)
      const goal2 = new goals.GoalBlock(targetBlock2.x, targetBlock2.y, targetBlock2.z)
      const goalComposite = new goals.GoalCompositeAny()
      goalComposite.goals = [goal1, goal2]
      assert.ok(!goalComposite.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.clone()
      assert.ok(goalComposite.isEnd(bot.entity.position)) // target block 1
      bot.entity.position = targetBlock2.clone()
      assert.ok(goalComposite.isEnd(bot.entity.position)) // target block 2
    })

    it('GoalCompositeAll', () => {
      const targetBlock = new Vec3(2, 1, 0)
      const block2 = new Vec3(3, 1, 0)
      const goal1 = new goals.GoalBlock(targetBlock.x, targetBlock.y, targetBlock.z)
      const goal2 = new goals.GoalNear(block2.x, block2.y, block2.z, 2)
      const goalComposite = new goals.GoalCompositeAll()
      goalComposite.goals = [goal1, goal2]
      assert.ok(!goalComposite.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.offset(0, 0, 0)
      assert.ok(goalComposite.isEnd(bot.entity.position))
    })

    it('GoalInvert', () => {
      const goalBlock = new goals.GoalBlock(targetBlock.x, targetBlock.y, targetBlock.z)
      const goal = new goals.GoalInvert(goalBlock)
      bot.entity.position = targetBlock.clone()
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = new Vec3(0, 1, 0)
      assert.ok(goal.isEnd(bot.entity.position))
    })

    it('GoalPlaceBlock', () => {
      const placeTarget = targetBlock.offset(0, 1, 0)
      const goal = new goals.GoalPlaceBlock(placeTarget, bot.world, {})
      bot.entity.position = targetBlock.offset(-5, 0, 0) // to far away to reach
      assert.ok(!goal.isEnd(bot.entity.position.floored()))
      bot.entity.position = targetBlock.offset(-2, 0, 0)
      assert.ok(goal.isEnd(bot.entity.position.floored()))
    })

    it('GoalLookAtBlock', () => {
      const breakTarget = targetBlock.clone() // should be a gold block or any other block thats dig able
      const goal = new goals.GoalLookAtBlock(breakTarget, bot.world, { reach: 3 })
      assert.ok(!goal.isEnd(bot.entity.position.floored()))
      bot.entity.position = targetBlock.offset(-2, 0, 0) // should now be close enough
      assert.ok(goal.isEnd(bot.entity.position.floored()))
    })
  })

  describe('Goals with entity', () => {
    beforeEach(() => {
      bot.entity.position = spawnPos.clone()
    })
    before((done) => {
      const Entity = PEntity(Version)
      const chicken = new Entity(mcData.entitiesByName.chicken.id)
      const client = Object.values(server.clients)[0]
      client.write('spawn_entity', { // Might only work for 1.16
        entityId: chicken.id,
        objectUUID: uuidv4(),
        type: chicken.type,
        x: targetBlock.x,
        y: targetBlock.y + 1,
        z: targetBlock.z,
        pitch: 0,
        yaw: 0,
        objectData: 0,
        velocityX: 0,
        velocityY: 0,
        velocityZ: 0
      })
      setTimeout(done, 100)
    })

    it('GoalFollow', () => {
      const entity = bot.nearestEntity() || { position: targetBlock.offset(0, 1, 0) }
      const goal = new goals.GoalFollow(entity, 1)
      assert.ok(!goal.isEnd(bot.entity.position))
      bot.entity.position = targetBlock.clone()
      assert.ok(goal.isEnd(bot.entity.position))
    })
  })
})

describe('pathfinder events', function () {
  const mcData = require('minecraft-data')(Version)

  const targetBlock = new Vec3(12, 1, 8) // a gold block away from the spawn position
  const spawnPos = new Vec3(8.5, 1, 8.5) // Center of the chunk & center of the block

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server

  before(async () => {
    const chunk = flatMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
    bot.loadPlugin(pathfinder)
    bot.pathfinder.setMovements(new Movements(bot, mcData))
  })
  after(() => server.close())

  describe('events', async function () {
    beforeEach(() => {
      bot.entity.position = spawnPos.clone()
    })
    afterEach((done) => {
      bot.pathfinder.setGoal(null)
      setTimeout(done)
      const listeners = ['goal_reached', 'goal_updated', 'path_update', 'path_stop']
      listeners.forEach(l => bot.removeAllListeners(l))
    })

    it('goal_reached', function (done) {
      this.timeout(3000)
      this.slow(1000)
      bot.once('goal_reached', () => done())
      bot.pathfinder.setGoal(new goals.GoalNear(targetBlock.x, targetBlock.y, targetBlock.z, 1))
    })

    it('goal_updated', function (done) {
      this.timeout(100)
      bot.once('goal_updated', () => done())
      bot.pathfinder.setGoal(new goals.GoalNear(targetBlock.x, targetBlock.y, targetBlock.z, 1))
    })

    it('path_update', function (done) {
      this.timeout(3000)
      this.slow(1000)
      bot.pathfinder.setGoal(new goals.GoalNear(targetBlock.x, targetBlock.y, targetBlock.z, 1))
      bot.once('path_update', () => done())
    })

    it('path_stop', function (done) {
      this.timeout(3000)
      this.slow(1000)
      bot.pathfinder.setGoal(new goals.GoalNear(targetBlock.x, targetBlock.y, targetBlock.z, 1))
      bot.once('path_stop', () => done())
      bot.pathfinder.stop()
    })
  })
})

describe('pathfinder util functions', function () {
  const mcData = require('minecraft-data')(Version)
  const Item = require('prismarine-item')(Version)

  const targetBlock = new Vec3(12, 1, 8) // a gold block away from the spawn position
  const spawnPos = new Vec3(8.5, 1, 8.5) // Center of the chunk & center of the block

  const itemsToGive = [new Item(mcData.itemsByName.diamond_pickaxe.id, 1), new Item(mcData.itemsByName.dirt.id, 64)]

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server

  before(async () => {
    const chunk = flatMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
    itemsToGive.forEach(item => {
      const slot = bot.inventory.firstEmptyHotbarSlot()
      bot.inventory.slots[slot] = item
    })
    bot.loadPlugin(pathfinder)
    bot.pathfinder.setMovements(new Movements(bot, mcData))
  })
  after(() => server.close())

  describe('paththing', function () {
    this.afterEach((done) => {
      bot.pathfinder.setGoal(null)
      bot.entity.position = spawnPos.clone()
      bot.stopDigging()
      setTimeout(() => done())
    })

    // While the search for the rest of the route is still running, its own dig is news to it: the search goes on
    // from what it had worked out before the block went. A new search starts from the world as it is, at once,
    // and the path isn't reset for it: no dig is stopped, nor the path dropped.
    it('digs through a wall while the search is still running, without stopping a dig or dropping the path', async function () {
      this.timeout(10000)
      const wall = []
      for (let z = 0; z < 16; z++) for (let y = 1; y <= 3; y++) wall.push(new Vec3(Math.floor(spawnPos.x) + 2, y, z))
      const before = [...wall, targetBlock].map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of wall) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      const { dig, equip } = bot
      const { tickTimeout } = bot.pathfinder
      bot.equip = async () => {}
      // A search that thinks very little each tick, for a goal far past the wall: it is still running when the
      // first block of the wall is dug.
      bot.pathfinder.tickTimeout = 0.01
      let searching = null
      // Each dig that opens a block while a search runs, and how many ticks pass before a new search starts
      let ticks = 0
      let lastStatus = null
      let digWhileSearching = null
      const searchDelays = []
      const onTick = () => { ticks++ }
      const { getPathFromTo } = bot.pathfinder
      bot.pathfinder.getPathFromTo = function (...args) {
        if (digWhileSearching !== null) searchDelays.push(ticks - digWhileSearching)
        digWhileSearching = null
        return getPathFromTo.apply(this, args)
      }
      bot.dig = async (block) => {
        for (let i = 0; i < 3; i++) await once(bot, 'physicsTick')
        bot.world.setBlockStateId(block.position, mcData.blocksByName.air.defaultState)
        if (lastStatus === 'partial' && digWhileSearching === null) digWhileSearching = ticks
        bot.emit('diggingCompleted', bot.blockAt(block.position))
      }
      const resets = []
      const onReset = reason => resets.push(reason)
      const onUpdate = r => {
        if (searching === null) searching = r.status === 'partial'
        lastStatus = r.status
      }
      bot.on('path_reset', onReset)
      bot.on('path_update', onUpdate)
      bot.on('physicsTick', onTick)
      const { stopDigging } = bot
      let stopped = 0
      bot.stopDigging = () => { stopped++ }
      const wallX = Math.floor(spawnPos.x) + 2
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(Math.floor(spawnPos.x) + 12, 1, Math.floor(spawnPos.z)))
        for (let i = 0; i < 100 && bot.entity.position.x < wallX + 2; i++) await once(bot, 'physicsTick')
        assert.strictEqual(searching, true, 'the first route handed on was a part one, the search still running')
        assert.ok(searchDelays.length > 0, 'a dig opened a block while a search was running')
        assert.ok(searchDelays.every(delay => delay <= 2), `a new search started at once after each, ticks: ${searchDelays}`)
        assert.ok(bot.entity.position.x >= wallX + 2, `through the wall in ${ticks} ticks, at ${bot.entity.position}`)
        assert.deepStrictEqual(resets.filter(reason => reason === 'block_updated'), [], 'the path is not dropped for its own digs')
        assert.strictEqual(stopped, 0, 'no dig was stopped')
      } finally {
        bot.pathfinder.getPathFromTo = getPathFromTo
        bot.removeListener('physicsTick', onTick)
        bot.stopDigging = stopDigging
        bot.removeListener('path_reset', onReset)
        bot.removeListener('path_update', onUpdate)
        bot.pathfinder.setGoal(null)
        bot.pathfinder.tickTimeout = tickTimeout
        bot.dig = dig
        bot.equip = equip
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
      }
    })

    it('a search started in the air with the feet in a full block starts on top of it', function () {
      // As a pillar's block placed under the bot can land on the client while the bot is still rising past it
      const goal = new goals.GoalBlock(targetBlock.x, targetBlock.y + 1, targetBlock.z)
      const inside = new Vec3(targetBlock.x + 0.5, targetBlock.y + 0.4, targetBlock.z + 0.5)
      const wasOnGround = bot.entity.onGround
      bot.entity.onGround = false
      try {
        const { value: { result } } = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, inside, goal).next()
        assert.strictEqual(result.status, 'success')
        assert.strictEqual(result.path.length, 0, 'already standing where the goal is, on top of the block')
      } finally {
        bot.entity.onGround = wasOnGround
      }
    })

    it('Goto', async function () {
      this.timeout(3000)
      this.slow(1500)
      await bot.pathfinder.goto(new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z))
    })

    // A jump up onto a cell with nothing under it: the bot places the block under that cell from the edge of
    // its own, then walks back to the middle of its cell before it jumps. Here it can't get back: once the
    // block is placed, it is moved into a pit with walls two blocks high (as if it slipped off the edge).
    async function placeThenCantGetBack (andThen) {
      const hole = new Vec3(Math.floor(spawnPos.x) + 1, 0, Math.floor(spawnPos.z))
      const changed = [[hole, mcData.blocksByName.air.defaultState]]
      for (let x = 1; x <= 3; x++) {
        for (let z = 1; z <= 3; z++) {
          if (x === 2 && z === 2) continue
          for (let y = 1; y <= 2; y++) changed.push([new Vec3(x, y, z), mcData.blocksByName.stone.defaultState])
        }
      }
      const before = changed.map(([pos]) => [pos, bot.blockAt(pos).stateId])
      for (const [pos, state] of changed) bot.world.setBlockStateId(pos, state)
      const noTowers = new Movements(bot, mcData)
      noTowers.allow1by1towers = false // so the way up is the jump, not a pillar
      bot.pathfinder.setMovements(noTowers)
      const { equip, placeBlock } = bot
      const placing = { done: false }
      bot.equip = async () => {}
      bot.placeBlock = async () => { placing.done = true }
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(hole.x, 2, hole.z))
        for (let i = 0; i < 100 && !placing.done; i++) await once(bot, 'physicsTick')
        assert.ok(placing.done, 'the block under the next cell was placed')
        await once(bot, 'physicsTick')
        bot.entity.position = new Vec3(2.5, 1, 2.5)
        bot.entity.velocity = new Vec3(0, 0, 0)
        await andThen()
      } finally {
        bot.equip = equip
        bot.placeBlock = placeBlock
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        bot.pathfinder.setMovements(new Movements(bot, mcData))
      }
    }
    const within = (ms, promise, what) => Promise.race([promise, new Promise((resolve, reject) => setTimeout(() => reject(new Error(what)), ms))])

    it('a new goal ends the walk back after placing, and the bot plans again', async function () {
      this.timeout(10000)
      await placeThenCantGetBack(async () => {
        bot.pathfinder.setGoal(null)
        for (let i = 0; i < 5; i++) await once(bot, 'physicsTick')
        assert.strictEqual(bot.controlState.forward, false, 'no goal, no walking')
        const planned = once(bot, 'path_update')
        bot.pathfinder.setGoal(new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z))
        const [result] = await within(2000, planned, 'the new goal was never planned')
        assert.ok(result.path.length > 0)
      })
    })

    it('a walk back after placing that gets nowhere is given up as stuck', async function () {
      this.timeout(10000)
      await placeThenCantGetBack(async () => {
        const [reason] = await within(6000, once(bot, 'path_reset'), 'never given up')
        assert.strictEqual(reason, 'stuck')
        await within(2000, once(bot, 'path_update'), 'not planned again')
      })
    })

    // Digging its way, the bot changes the blocks on its own path. Those changes are the plan going as planned:
    // they must not throw the route away and have it searched again after every block, which stalls a bot
    // digging a long way (a staircase out of a cave) and can turn it round between one block and the next.
    it('does not plan again for the blocks it digs on its own path', async function () {
      this.timeout(10000)
      const wall = []
      for (let z = 0; z < 16; z++) for (let y = 1; y <= 3; y++) wall.push(new Vec3(Math.floor(spawnPos.x) + 2, y, z))
      // Put back afterwards: the wall, and the gold block the other tests walk to, which this walk may dig.
      const before = [...wall, targetBlock].map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of wall) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      const { dig, equip } = bot
      bot.equip = async () => {}
      const dug = []
      // The server answers each dig a few ticks later with the block gone, as a real one does.
      bot.dig = async (block) => {
        for (let i = 0; i < 3; i++) await once(bot, 'physicsTick')
        dug.push(block.position)
        bot.world.setBlockStateId(block.position, mcData.blocksByName.air.defaultState)
        bot.emit('diggingCompleted', bot.blockAt(block.position))
      }
      const resets = []
      const onReset = reason => resets.push(reason)
      bot.on('path_reset', onReset)
      try {
        const goal = new goals.GoalBlock(Math.floor(spawnPos.x) + 4, 1, Math.floor(spawnPos.z))
        await within(8000, bot.pathfinder.goto(goal), 'never got through the wall')
        assert.ok(dug.length >= 2, `it dug its way through (${dug.length} blocks)`)
        assert.deepStrictEqual(resets.filter(r => r === 'block_updated'), [], 'no new plan for its own digging')
      } finally {
        bot.removeListener('path_reset', onReset)
        bot.pathfinder.setGoal(null)
        bot.dig = dig
        bot.equip = equip
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
      }
    })

    // Sand and gravel fall back into a cell dug under them, a block at a time, and each leaves its own cell open
    // as it falls. A player digs again what fell in until it stops falling. Planning the whole route again for
    // each fall stopped the dig under way and could set off another way, under another column: a bot buried in
    // gravel dug at two columns by turns for twenty seconds.
    it('digs again what falls back into a cell it dug, without planning again', async function () {
      this.timeout(10000)
      const x = Math.floor(spawnPos.x) + 2
      const z = Math.floor(spawnPos.z)
      const wall = []
      for (let wz = 0; wz < 16; wz++) for (let y = 1; y <= 4; y++) wall.push(new Vec3(x, y, wz))
      const before = [...wall, targetBlock].map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of wall) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      const { dig, equip } = bot
      bot.equip = async () => {}
      const head = new Vec3(x, 2, z)
      let falls = 2
      const dug = []
      bot.dig = async (block) => {
        for (let i = 0; i < 3; i++) await once(bot, 'physicsTick')
        dug.push(block.position.toString())
        bot.world.setBlockStateId(block.position, mcData.blocksByName.air.defaultState)
        bot.emit('diggingCompleted', bot.blockAt(block.position))
        if (block.position.equals(head) && falls > 0) {
          // A few ticks on, the block over it has fallen in: its own cell opens, and the dug cell fills again.
          falls--
          for (let i = 0; i < 2; i++) await once(bot, 'physicsTick')
          bot.world.setBlockStateId(head.offset(0, 2, 0), mcData.blocksByName.air.defaultState)
          bot.world.setBlockStateId(head, mcData.blocksByName.sand.defaultState)
        }
      }
      const resets = []
      const onReset = reason => resets.push(reason)
      bot.on('path_reset', onReset)
      try {
        const goal = new goals.GoalBlock(x + 2, 1, z)
        await within(8000, bot.pathfinder.goto(goal), 'never got through the wall')
        assert.strictEqual(dug.filter(cell => cell === head.toString()).length, 3, `the cell at its head was dug each time it filled (${dug})`)
        assert.deepStrictEqual(resets.filter(r => r === 'block_updated'), [], 'no new plan for what fell')
      } finally {
        bot.removeListener('path_reset', onReset)
        bot.pathfinder.setGoal(null)
        bot.dig = dig
        bot.equip = equip
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        for (let y = 1; y <= 4; y++) bot.world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName.air.defaultState)
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
      }
    })

    // A search that takes more than one tick hands the walk the route so far at each tick. The step a dig was
    // begun for is the same step in the route handed over next, and what falls into the cell it dug is dug again.
    it('digs again what falls back into a cell it dug for a step of a route still being searched', async function () {
      this.timeout(10000)
      const x = Math.floor(spawnPos.x) + 2
      const z = Math.floor(spawnPos.z)
      const wall = []
      for (let wz = 0; wz < 16; wz++) for (let y = 1; y <= 4; y++) wall.push(new Vec3(x, y, wz))
      const before = [...wall, targetBlock].map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of wall) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      const { dig, equip } = bot
      bot.equip = async () => {}
      // The search looks at one node a tick until the first dig begins, and is done a tick into that dig: its
      // clock runs past the tick's time with each node looked at, and is set right again when the tick ends.
      const { performance } = require('perf_hooks')
      const now = performance.now.bind(performance)
      const movements = bot.pathfinder.movements
      const { getNeighbors } = movements
      let slow = true
      let ahead = 0
      performance.now = () => now() + ahead
      movements.getNeighbors = function (node) {
        if (slow) ahead += bot.pathfinder.tickTimeout + 1
        return getNeighbors.call(this, node)
      }
      const onTick = () => { ahead = 0 }
      bot.on('physicsTick', onTick)
      const head = new Vec3(x, 2, z)
      let falls = 2
      let digging = false
      let handedOverWhileDigging = 0
      const dug = []
      bot.dig = async (block) => {
        slow = false
        digging = true
        for (let i = 0; i < 3; i++) await once(bot, 'physicsTick')
        digging = false
        dug.push(block.position.toString())
        bot.world.setBlockStateId(block.position, mcData.blocksByName.air.defaultState)
        bot.emit('diggingCompleted', bot.blockAt(block.position))
        if (block.position.equals(head) && falls > 0) {
          falls--
          for (let i = 0; i < 2; i++) await once(bot, 'physicsTick')
          bot.world.setBlockStateId(head.offset(0, 2, 0), mcData.blocksByName.air.defaultState)
          bot.world.setBlockStateId(head, mcData.blocksByName.sand.defaultState)
        }
      }
      const resets = []
      const onReset = reason => resets.push(reason)
      const onPath = () => { if (digging) handedOverWhileDigging++ }
      bot.on('path_reset', onReset)
      bot.on('path_update', onPath)
      try {
        const goal = new goals.GoalBlock(x + 2, 1, z)
        await within(8000, bot.pathfinder.goto(goal), 'never got through the wall')
        assert.ok(handedOverWhileDigging > 0, 'the search handed over more of the route while the first dig was under way')
        assert.strictEqual(dug.filter(cell => cell === head.toString()).length, 3, `the cell at its head was dug each time it filled (${dug})`)
        assert.deepStrictEqual(resets.filter(r => r === 'block_updated'), [], 'no new plan for what fell')
      } finally {
        bot.removeListener('path_reset', onReset)
        bot.removeListener('path_update', onPath)
        bot.removeListener('physicsTick', onTick)
        delete performance.now
        movements.getNeighbors = getNeighbors
        bot.pathfinder.setGoal(null)
        bot.dig = dig
        bot.equip = equip
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        for (let y = 1; y <= 4; y++) bot.world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName.air.defaultState)
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
      }
    })

    // A long search sends the route in parts, each one run through the same pass that puts every node on the
    // spot to stand on. A node whose block is being dug is still filled to the top while its dig is under way,
    // and must not be put on top of that block: each later part raised it again, a block at a time, and once
    // the dig was done the bot was sent up into the rock, where it stood until the search timed out.
    it('keeps a node on its own floor while its block is being dug', async function () {
      this.timeout(15000)
      const wall = []
      for (let z = 0; z < 16; z++) for (let y = 1; y <= 3; y++) wall.push(new Vec3(Math.floor(spawnPos.x) + 2, y, z))
      const before = [...wall, targetBlock].map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of wall) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      const { dig, equip } = bot
      const { tickTimeout } = bot.pathfinder
      bot.equip = async () => {}
      let dug = 0
      bot.dig = async (block) => {
        for (let i = 0; i < 6; i++) await once(bot, 'physicsTick')
        dug++
        bot.world.setBlockStateId(block.position, mcData.blocksByName.air.defaultState)
        bot.emit('diggingCompleted', bot.blockAt(block.position))
      }
      // A search a sliver at a time, so the route comes in parts while the bot digs. Each step of the search is
      // made a little slow as well, or on a fast machine the whole search fits in one sliver.
      bot.pathfinder.tickTimeout = 1
      const { movements } = bot.pathfinder
      const { getNeighbors } = movements
      movements.getNeighbors = function (...args) {
        const until = performance.now() + 0.1
        while (performance.now() < until);
        return getNeighbors.apply(this, args)
      }
      let partsWhileDigging = 0
      // Each update hands back the same node objects; a node must never go up between one update and the next.
      // (A route may well climb, over a block it places or along the top of a wall it has dug into: that is
      // a node planned up there, not one moved up.)
      const lastY = new WeakMap()
      const raised = []
      const onUpdate = r => {
        if (r.status === 'partial' && dug > 0) partsWhileDigging++
        for (const node of r.path) {
          if (lastY.has(node) && node.y > lastY.get(node) + 0.5) raised.push(`${node.x},${lastY.get(node)},${node.z} to y ${node.y}`)
          lastY.set(node, node.y)
        }
      }
      bot.on('path_update', onUpdate)
      try {
        const goal = new goals.GoalBlock(Math.floor(spawnPos.x) + 4, 1, Math.floor(spawnPos.z))
        await within(12000, bot.pathfinder.goto(goal), 'never got through the wall')
        assert.ok(dug >= 1, 'it dug its way through')
        assert.ok(partsWhileDigging > 0, 'the route came in parts while it dug')
        assert.deepStrictEqual(raised, [], 'no node is moved up while its block is dug')
      } finally {
        bot.removeListener('path_update', onUpdate)
        bot.pathfinder.setGoal(null)
        bot.pathfinder.tickTimeout = tickTimeout
        movements.getNeighbors = getNeighbors
        bot.dig = dig
        bot.equip = equip
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
      }
    })

    // Digging straight down while the search still runs, the route comes in parts, and each part begins with the
    // nodes already dug: with nothing left to do, each is put on the spot to stand on, and the cells the bot has
    // dug out and dropped through are both on the spot where it now stands. Only the first of the two was passed
    // by, so each part began at the bot's own feet: it was there, took that node off, saw a dig next and stopped
    // for the tick, and the next part did the same. The bot stood still, a dig in front of it, until the search
    // ended. The search here hands back such a part every tick and never ends.
    it('digs on down while the route comes in parts', async function () {
      this.timeout(5000)
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // Dirt two deep under the bot, standing where it has dug two blocks down from y 5
      const column = [new Vec3(x, 1, z), new Vec3(x, 2, z)]
      const before = column.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of column) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      bot.entity.position = new Vec3(x + 0.5, 3, z + 0.5)
      for (let i = 0; i < 5; i++) await once(bot, 'physicsTick')
      const part = () => ({
        status: 'partial',
        path: [
          new Move(x, 4, z, 0, 2, [], []),
          new Move(x, 3, z, 0, 2, [], []),
          new Move(x, 2, z, 0, 2, [new Vec3(x, 2, z)], []),
          new Move(x, 1, z, 0, 2, [new Vec3(x, 1, z)], [])
        ]
      })
      const { getPathFromTo } = bot.pathfinder
      bot.pathfinder.getPathFromTo = function * () {
        yield { result: part(), astarContext: { compute: part } }
      }
      const { dig, equip } = bot
      bot.equip = async () => {}
      const dug = []
      bot.dig = async (block) => { dug.push(block.position) }
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(x, 1, z))
        for (let i = 0; i < 20 && dug.length === 0; i++) await once(bot, 'physicsTick')
        assert.ok(dug.length > 0 && dug[0].equals(new Vec3(x, 2, z)), 'it began the next dig')
      } finally {
        bot.pathfinder.setGoal(null)
        bot.pathfinder.getPathFromTo = getPathFromTo
        bot.dig = dig
        bot.equip = equip
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        bot.entity.position = spawnPos.clone()
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
      }
    })

    // Placing the block under the next cell, the bot backs up to the edge of its own, sneaking so it can't step
    // off, and keeps doing so until the block is there. Once it is, the bot stops sneaking; it must stop backing
    // up too, or it walks backwards off the edge behind it with nothing to stop it (a long fall on a hillside).
    it('stops backing up once the block it backed up to the edge to place is there', async function () {
      this.timeout(10000)
      const hole = new Vec3(Math.floor(spawnPos.x) + 1, 0, Math.floor(spawnPos.z))
      const floor = bot.blockAt(hole).stateId
      bot.world.setBlockStateId(hole, mcData.blocksByName.air.defaultState)
      const noTowers = new Movements(bot, mcData)
      noTowers.allow1by1towers = false // so the way up is the jump, placing a block under it first
      bot.pathfinder.setMovements(noTowers)
      const { equip, placeBlock } = bot
      const placing = { started: false, done: false }
      bot.equip = async () => {}
      // The server takes a few ticks to answer, and meanwhile the bot drifts from the edge (here, moved back to
      // the middle of its cell), so it backs up to the edge again while it waits.
      bot.placeBlock = async () => {
        placing.started = true
        bot.entity.position = spawnPos.clone()
        for (let i = 0; i < 3; i++) await once(bot, 'physicsTick')
        placing.done = true
      }
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(hole.x, 2, hole.z))
        for (let i = 0; i < 100 && !placing.done; i++) await once(bot, 'physicsTick')
        assert.ok(placing.done, 'the block under the next cell was placed')
        await once(bot, 'physicsTick')
        assert.ok(!(bot.controlState.back && !bot.controlState.sneak), 'it backs up only while sneaking')
        assert.strictEqual(bot.controlState.back, false, 'and it stopped backing up')
      } finally {
        // Stopped before the real placeBlock is back: one left waiting on this test's server would hold the lock.
        bot.pathfinder.setGoal(null)
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick') // settled before the next test
        bot.equip = equip
        bot.placeBlock = placeBlock
        bot.world.setBlockStateId(hole, floor)
        bot.pathfinder.setMovements(new Movements(bot, mcData))
        bot.clearControlStates()
      }
    })

    // A pillar goes up from the middle of its cell. A bot standing near the edge of its cell has its body in the
    // next column too, and a block over that column at head height stops its jump a fifth of a block up: high
    // enough for the pathfinder to place, too low to be out of the way of the block it places, so the server
    // refuses it, the path is planned again from the same spot, and the bot never gets up.
    it('builds a pillar from the middle of its cell, not from where it stands', async function () {
      this.timeout(10000)
      const cell = new Vec3(Math.floor(spawnPos.x), 1, Math.floor(spawnPos.z))
      const overhang = cell.offset(0, 2, 1) // over the next column, at the height of the bot's head
      bot.world.setBlockStateId(overhang, mcData.blocksByName.stone.defaultState)
      const { equip, placeBlock } = bot
      const placed = { at: null }
      bot.equip = async () => {}
      bot.placeBlock = async () => { placed.at = bot.entity.position.clone(); bot.pathfinder.setGoal(null) }
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(cell.x, 2, cell.z)) // on top of a block in its own cell
        // Setting a goal stops the bot first, and on Java a stop moves it to the middle of its cell; on Bedrock
        // it doesn't, so it starts the pillar where it stood. Moved there after the stop, as on Bedrock:
        await once(bot, 'physicsTick')
        bot.entity.position = new Vec3(cell.x + 0.5, 1, cell.z + 0.92) // its body reaches under the overhang
        bot.entity.velocity = new Vec3(0, 0, 0)
        bot.entity.onGround = true
        bot.clearControlStates() // standing there, not yet jumping
        bot.jumpQueued = false
        for (let i = 0; i < 100 && !placed.at; i++) await once(bot, 'physicsTick')
        assert.ok(placed.at, 'it placed the block')
        assert.ok(Math.abs(placed.at.x - cell.x - 0.5) <= 0.2 && Math.abs(placed.at.z - cell.z - 0.5) <= 0.2,
          `it placed from ${placed.at}, with its body out of the cell`)
        assert.ok(placed.at.y >= 1.4, `it placed with its feet at ${placed.at.y}: its jump was stopped`)
      } finally {
        bot.equip = equip
        bot.placeBlock = placeBlock
        bot.world.setBlockStateId(overhang, mcData.blocksByName.air.defaultState)
        bot.clearControlStates()
      }
    })

    // A placement can still be waiting for its answer when the path it was for is reset (a block changed
    // nearby, the goal moved). Its failure is about a path that is gone, and must not reset the next one, which
    // may already be digging or placing a block of its own.
    it('a placement that fails after its path was reset does not reset the next path', async function () {
      this.timeout(5000)
      const { equip, placeBlock } = bot
      const resets = []
      const onReset = reason => resets.push(reason)
      const goal = new goals.GoalBlock(Math.floor(spawnPos.x), spawnPos.y + 2, Math.floor(spawnPos.z))
      let calls = 0
      bot.equip = async () => {}
      bot.placeBlock = async () => {
        calls++
        if (calls === 1) {
          bot.pathfinder.setGoal(goal) // the path is reset while this placement waits for its answer
          for (let i = 0; i < 3; i++) await once(bot, 'physicsTick')
          throw new Error('the server refused the block')
        }
        await once(bot, 'physicsTick')
      }
      bot.on('path_reset', onReset)
      try {
        // The bot lands where the test before left it first
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
        bot.pathfinder.setGoal(goal)
        for (let i = 0; i < 100; i++) {
          if (calls >= 2) break
          await once(bot, 'physicsTick')
        }
        for (let i = 0; i < 5; i++) await once(bot, 'physicsTick')
        assert.ok(calls >= 1, 'it tried to place')
        assert.ok(!resets.includes('place_error'), `the old placement reset the new path: ${resets.join(', ')}`)
      } finally {
        bot.removeListener('path_reset', onReset)
        bot.pathfinder.setGoal(null)
        bot.equip = equip
        bot.placeBlock = placeBlock
      }
    })

    // In the same way, a dig stopped because its path was reset is no fault of the next path.
    it('a dig stopped by a path reset does not reset the next path', async function () {
      this.timeout(5000)
      const { equip, dig, stopDigging } = bot
      const resets = []
      const onReset = reason => resets.push(reason)
      const goal = new goals.GoalBlock(targetBlock.x, targetBlock.y, targetBlock.z)
      let digs = 0
      let abort = null
      bot.equip = async () => {}
      bot.dig = (block) => new Promise((resolve, reject) => {
        digs++
        // Stopped, the dig's failure comes a few ticks later, once the next path has been planned
        abort = async () => {
          for (let i = 0; i < 3; i++) await once(bot, 'physicsTick')
          reject(new Error('Digging aborted'))
          bot.emit('diggingAborted', block)
        }
        if (digs === 1) setImmediate(() => bot.pathfinder.setGoal(goal)) // a reset while the dig is under way
      })
      bot.stopDigging = () => { if (abort) { const a = abort; abort = null; a() } }
      bot.on('path_reset', onReset)
      try {
        // The bot lands where the test before left it first
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
        bot.pathfinder.setGoal(goal)
        for (let i = 0; i < 100; i++) {
          if (digs >= 1) break
          await once(bot, 'physicsTick')
        }
        for (let i = 0; i < 10; i++) await once(bot, 'physicsTick')
        assert.ok(digs >= 1, 'it began to dig')
        assert.ok(!resets.includes('dig_error'), `the stopped dig reset the new path: ${resets.join(', ')}`)
      } finally {
        bot.removeListener('path_reset', onReset)
        bot.pathfinder.setGoal(null)
        bot.equip = equip
        bot.dig = dig
        bot.stopDigging = stopDigging
      }
    })

    // A long search sends the route in parts, and each part goes through the same pass that puts every node on the
    // spot to stand on, over and over on the same node objects. A node with nothing to stand on in its cell or under
    // it (the floor the search planned over is gone) is put a block lower. That must happen once: lowered again on
    // each later part, the node sank a block at a time, the bot was taken to be past it, and the walk went on to the
    // next step, which began by digging out the block under the bot.
    it('lowers a node over air only once, however many parts the route comes in', async function () {
      this.timeout(10000)
      const hole = new Vec3(Math.floor(spawnPos.x), 0, Math.floor(spawnPos.z) + 4)
      const floor = bot.blockAt(hole).stateId
      const inChunk = new Vec3(hole.x & 15, hole.y, hole.z & 15)
      const { tickTimeout } = bot.pathfinder
      const { setControlState } = bot
      // The bot stays where it is: what is looked at is the route, not the walk.
      bot.setControlState = () => {}
      // A search a sliver at a time, so the route keeps coming in parts. Each step of the search is made a little
      // slow as well, or on a fast machine the whole search fits in one sliver.
      bot.pathfinder.tickTimeout = 1
      const { movements } = bot.pathfinder
      const { getNeighbors } = movements
      movements.getNeighbors = function (...args) {
        const until = performance.now() + 0.1
        while (performance.now() < until);
        return getNeighbors.apply(this, args)
      }
      let holeMade = false
      let partsAfter = 0
      const sunk = []
      const onUpdate = r => {
        if (holeMade) partsAfter++
        for (const node of r.path) {
          const cellY = Number(node.hash.split(',')[1])
          if (node.y < cellY - 1) sunk.push(`${node.hash} at y ${node.y}`)
        }
        // Once the route goes over the cell, its floor goes, without a block update: the search has
        // already planned over it, as over a world that has changed since it looked.
        if (!holeMade && r.path.some(node => node.hash === `${hole.x},1,${hole.z}`)) {
          bot.world.getColumnAt(hole).setBlockStateId(inChunk, mcData.blocksByName.air.defaultState)
          holeMade = true
        }
      }
      bot.on('path_update', onUpdate)
      try {
        // A goal past the edge of the only chunk there is: the search goes on, and the route comes in parts.
        bot.pathfinder.setGoal(new goals.GoalBlock(hole.x, 1, 40))
        for (let i = 0; i < 200; i++) {
          if (partsAfter >= 10) break
          await once(bot, 'physicsTick')
        }
        assert.ok(holeMade, 'the route went over the cell')
        assert.ok(partsAfter >= 10, `the route came in parts after its floor went (${partsAfter})`)
        assert.deepStrictEqual([...new Set(sunk)], [], 'no node is put more than a block under its cell')
      } finally {
        bot.removeListener('path_update', onUpdate)
        bot.pathfinder.setGoal(null)
        bot.pathfinder.tickTimeout = tickTimeout
        movements.getNeighbors = getNeighbors
        bot.setControlState = setControlState
        bot.world.getColumnAt(hole).setBlockStateId(inChunk, floor)
        bot.clearControlStates()
      }
    })

    it('Goto rejects when there is no path to the goal', async function () {
      this.timeout(10000)
      const strict = new Movements(bot, mcData)
      strict.canDig = false
      strict.allow1by1towers = false
      strict.scafoldingBlocks = []
      bot.pathfinder.setMovements(strict)
      try {
        // Five blocks straight up with nothing to build or climb on: every neighbour is further from
        // the goal than the start, so A* gives back 'noPath' with an empty path.
        await assert.rejects(
          bot.pathfinder.goto(new goals.GoalBlock(Math.floor(spawnPos.x), spawnPos.y + 5, Math.floor(spawnPos.z))),
          { name: 'NoPath' }
        )
      } finally {
        bot.pathfinder.setMovements(new Movements(bot, mcData))
      }
    })

    it('stop() while the bot is not pathing does not abort the next goal', async function () {
      this.timeout(3000)
      this.slow(1500)
      bot.pathfinder.stop()
      await bot.pathfinder.goto(new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z))
    })

    it('isMoving', function (done) {
      bot.pathfinder.setGoal(new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z))
      const foo = () => {
        if (bot.pathfinder.isMoving()) {
          bot.removeListener('physicTick', foo)
          done()
        }
      }
      bot.on('physicTick', foo)
    })

    // A route is planned over the blocks as the search found them, and a block it was to dig can be gone by the time
    // the bot gets there: dug by someone else, fallen, or never there, where the movements were told of a block the
    // world doesn't have. Digging air failed and dropped the whole path to plan again, or, where the server
    // answers nothing for it, never finished.
    it('a block to dig that is already gone is passed by, not a reason to plan again', async function () {
      this.timeout(10000)
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A corridor one block wide, so the way ahead is straight through
      const walls = []
      for (let dx = -1; dx <= 4; dx++) {
        for (let y = 1; y <= 2; y++) walls.push(new Vec3(x + dx, y, z - 1), new Vec3(x + dx, y, z + 1))
      }
      const before = walls.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of walls) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      // The movements take the open cell a block ahead at head height for dirt, as one of the walls is
      const gone = new Vec3(x + 1, 2, z)
      const like = new Vec3(x + 1, 2, z + 1)
      const { movements } = bot.pathfinder
      const { getBlock } = movements
      movements.getBlock = function (pos, dx, dy, dz) {
        if (pos && gone.equals(new Vec3(pos.x + dx, pos.y + dy, pos.z + dz))) {
          const block = getBlock.call(this, like, 0, 0, 0)
          block.position = gone.clone()
          return block
        }
        return getBlock.call(this, pos, dx, dy, dz)
      }
      const resets = []
      const onReset = reason => resets.push(reason)
      bot.on('path_reset', onReset)
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 3, 1, z))
        // Through the cell where the block was taken to be
        for (let i = 0; i < 100 && bot.entity.position.x < x + 1.5; i++) await once(bot, 'physicsTick')
        assert.ok(bot.entity.position.x >= x + 1.5, `it went on past the gone block (at ${bot.entity.position})`)
        assert.deepStrictEqual(resets.filter(r => r === 'dig_error'), [], 'no dig failed')
      } finally {
        bot.pathfinder.setGoal(null)
        bot.removeListener('path_reset', onReset)
        movements.getBlock = getBlock
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // A block the route was to dig can also have turned into water: ice dug over water becomes water, and a search
    // that began before that still has the ice to dig. Water can't be dug, and the dig of it never finished: under
    // the ice of a frozen lake, the bot hung there until it drowned.
    it('a block to dig that has turned into water is passed by', async function () {
      this.timeout(10000)
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      const walls = []
      for (let dx = -1; dx <= 4; dx++) {
        for (let y = 1; y <= 2; y++) walls.push(new Vec3(x + dx, y, z - 1), new Vec3(x + dx, y, z + 1))
      }
      const gone = new Vec3(x + 1, 2, z)
      const before = [...walls, gone].map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of walls) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      // The world has water where the movements were told of a block of dirt, as one of the walls is
      bot.world.setBlockStateId(gone, mcData.blocksByName.water.defaultState)
      const like = new Vec3(x + 1, 2, z + 1)
      const { movements } = bot.pathfinder
      const { getBlock } = movements
      movements.getBlock = function (pos, dx, dy, dz) {
        if (pos && gone.equals(new Vec3(pos.x + dx, pos.y + dy, pos.z + dz))) {
          const block = getBlock.call(this, like, 0, 0, 0)
          block.position = gone.clone()
          return block
        }
        return getBlock.call(this, pos, dx, dy, dz)
      }
      const dug = []
      const { dig } = bot
      bot.dig = function (block, ...rest) {
        dug.push(block.name)
        return dig.call(this, block, ...rest)
      }
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 3, 1, z))
        for (let i = 0; i < 100 && bot.entity.position.x < x + 1.5; i++) await once(bot, 'physicsTick')
        assert.ok(!dug.includes('water'), 'water is not dug')
        assert.ok(bot.entity.position.x >= x + 1.5, `it went on past the water (at ${bot.entity.position})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.dig = dig
        if (bot.targetDigBlock) bot.stopDigging()
        movements.getBlock = getBlock
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // Note: Ordering seams to matter when running the isBuilding test. If run after isMining isBuilding does not seam to work.
    it('isBuilding', function (done) {
      this.timeout(5000)
      this.slow(1500)

      bot.pathfinder.setGoal(new goals.GoalBlock(targetBlock.x, targetBlock.y + 2, targetBlock.z))
      const foo = () => {
        if (bot.pathfinder.isBuilding()) {
          bot.removeListener('physicTick', foo)
          bot.stopDigging()
          done()
        }
      }
      bot.on('physicTick', foo)
    })

    it('isMining', function (done) {
      this.timeout(5000)
      this.slow(1500)

      bot.pathfinder.setGoal(new goals.GoalBlock(targetBlock.x, targetBlock.y, targetBlock.z))
      const foo = () => {
        if (bot.pathfinder.isMining()) {
          bot.removeListener('physicTick', foo)
          bot.stopDigging()
          done()
        }
      }
      bot.on('physicTick', foo)
    })

    // A long search sends the route in parts, and each part can begin with a different step. A part that begins
    // with a dig, coming while the block of an earlier part's step is still being placed, started the dig at once:
    // the pickaxe went into the hand the placement was about to click with. Climbing out of a shaft in solid
    // ground, where building a pillar up and digging a stair aside cost about the same, every block of the pillar
    // was lost that way and the path reset after it.
    it('does not start a dig while a block is being placed', async function () {
      this.timeout(15000)
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // Solid dirt all round and over the bot, standing at the bottom of a shaft two blocks deep
      const filled = []
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          for (let y = 1; y <= 7; y++) {
            if (dx === 0 && dz === 0 && y <= 2) continue
            filled.push(new Vec3(x + dx, y, z + dz))
          }
        }
      }
      const before = [...filled, targetBlock].map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of filled) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      const { dig, equip, placeBlock } = bot
      const { tickTimeout } = bot.pathfinder
      let placingNow = false
      let placed = 0
      let dug = 0
      const digsWhilePlacing = []
      bot.equip = async () => {}
      bot.dig = async (block) => {
        if (placingNow) digsWhilePlacing.push(block.position.toString())
        for (let i = 0; i < 4; i++) await once(bot, 'physicsTick')
        dug++
        bot.world.setBlockStateId(block.position, mcData.blocksByName.air.defaultState)
        bot.emit('diggingCompleted', bot.blockAt(block.position))
      }
      // A placement takes a few ticks, as one waiting for the jump to clear the cell does
      bot.placeBlock = async (refBlock, face) => {
        placingNow = true
        try {
          for (let i = 0; i < 6; i++) await once(bot, 'physicsTick')
          bot.world.setBlockStateId(refBlock.position.plus(face), mcData.blocksByName.dirt.defaultState)
          placed++
        } finally {
          placingNow = false
        }
      }
      // A search a sliver at a time, so the route comes in parts while the bot works
      bot.pathfinder.tickTimeout = 1
      const { movements } = bot.pathfinder
      const { getNeighbors } = movements
      movements.getNeighbors = function (...args) {
        const until = performance.now() + 0.1
        while (performance.now() < until);
        return getNeighbors.apply(this, args)
      }
      try {
        bot.pathfinder.setGoal(new goals.GoalBlock(x, 6, z))
        for (let i = 0; i < 400; i++) {
          if (placed >= 3) break
          await once(bot, 'physicsTick')
        }
        assert.ok(placed >= 1 && dug >= 1, `it built and dug its way up (${placed} placed, ${dug} dug)`)
        assert.deepStrictEqual(digsWhilePlacing, [], 'no dig began while a block was being placed')
      } finally {
        bot.pathfinder.setGoal(null)
        bot.pathfinder.tickTimeout = tickTimeout
        movements.getNeighbors = getNeighbors
        bot.dig = dig
        bot.equip = equip
        bot.placeBlock = placeBlock
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
        bot.clearControlStates()
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
      }
    })

    // A route can change while the bot swims, to one whose first step digs. The dig waits for the bot to be on the
    // ground, and a bot holding jump from its last stroke floats and never lands.
    it('a bot in water lets go of jump to land and dig the first step of its route', async function () {
      this.timeout(10000)
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A pool one block wide and two deep under a ceiling, closed all round, with dirt to dig through to the goal
      const cells = []
      for (let dx = -1; dx <= 2; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let y = 1; y <= 3; y++) cells.push(new Vec3(x + dx, y, z + dz))
        }
      }
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of cells) bot.world.setBlockStateId(pos, mcData.blocksByName.dirt.defaultState)
      for (const y of [1, 2]) bot.world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName.water.defaultState)
      bot.world.setBlockStateId(new Vec3(x + 2, 1, z), mcData.blocksByName.air.defaultState)
      bot.world.setBlockStateId(new Vec3(x + 2, 2, z), mcData.blocksByName.air.defaultState)
      // The dirt to dig is beside the water, and letting it flow out is fine here
      const { movements } = bot.pathfinder
      const { dontCreateFlow } = movements
      movements.dontCreateFlow = false
      try {
        bot.entity.position = new Vec3(x + 0.5, 1, z + 0.5)
        // Swimming up, as the walk does in water
        bot.setControlState('jump', true)
        for (let i = 0; i < 20; i++) await once(bot, 'physicsTick')
        assert.ok(!bot.entity.onGround && bot.entity.isInWater, 'the bot floats in the pool')
        // Setting a goal lets go of the keys; a new part of a route, or a path dropped for a block update, doesn't.
        // The stroke still held is pressed again here, as the walk had it when the route changed.
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 2, 1, z))
        bot.setControlState('jump', true)
        let mining = false
        for (let i = 0; i < 100 && !mining; i++) {
          await once(bot, 'physicsTick')
          mining = bot.pathfinder.isMining()
        }
        assert.ok(mining, `it began to dig (at ${bot.entity.position}, jump ${bot.getControlState('jump')})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.clearControlStates()
        movements.dontCreateFlow = dontCreateFlow
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // Under a roof of ice, the top cell of the water is as near as the bot's head lets it swim to, and the roof is
    // dug from there while it floats.
    it('a bot swimming up under a roof reaches the top of the water and digs the roof', async function () {
      this.timeout(30000)
      // A dig of the test before can still be under way: it ends first, so the dig looked for here is this one's
      for (let i = 0; i < 300 && bot.pathfinder.isMining(); i++) await once(bot, 'physicsTick')
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A shaft of water three deep in bedrock, with ice over it and the goal on the bedrock beside its top
      const cells = []
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let y = 1; y <= 7; y++) cells.push(new Vec3(x + dx, y, z + dz))
        }
      }
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of cells) {
        bot.world.setBlockStateId(pos, mcData.blocksByName[pos.y <= 5 ? 'bedrock' : 'air'].defaultState)
      }
      for (const y of [1, 2, 3]) bot.world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName.water.defaultState)
      bot.world.setBlockStateId(new Vec3(x, 4, z), mcData.blocksByName.ice.defaultState)
      bot.world.setBlockStateId(new Vec3(x, 5, z), mcData.blocksByName.air.defaultState)
      try {
        bot.entity.position = new Vec3(x + 0.5, 1, z + 0.5)
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 1, 6, z))
        // The block the walk digs, and where the bot was when it set out to (it sinks a little while it takes out
        // a tool)
        let dug = null
        let started = null
        const dig = bot.dig
        bot.dig = function (block, ...rest) {
          dug = dug ?? block
          return dig.call(this, block, ...rest)
        }
        try {
          for (let i = 0; i < 200; i++) {
            if (dug) break
            await once(bot, 'physicsTick')
            if (bot.pathfinder.isMining() && !started) started = { at: bot.entity.position.clone(), water: bot.entity.isInWater, ground: bot.entity.onGround }
          }
        } finally {
          bot.dig = dig
        }
        assert.ok(dug, `it began to dig (at ${bot.entity.position}, in water ${bot.entity.isInWater})`)
        assert.strictEqual(dug.name, 'ice', `the roof, not ${dug.position}`)
        assert.ok(started.water && !started.ground && started.at.y > 1.5, `from the water, floating (at ${started.at})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.stopDigging()
        bot.clearControlStates()
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // A bot is narrower than a block, and comes up through a hole one block wide only from near the middle of it.
    it('a bot swimming up to a hole in a roof swims to the middle of the hole', async function () {
      this.timeout(30000)
      for (let i = 0; i < 300 && bot.pathfinder.isMining(); i++) await once(bot, 'physicsTick')
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A pond three blocks square and three deep in bedrock, roofed with bedrock but for a hole over its middle,
      // and the goal on the roof beside the hole
      const cells = []
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          for (let y = 1; y <= 7; y++) cells.push(new Vec3(x + dx, y, z + dz))
        }
      }
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of cells) {
        const pond = Math.abs(pos.x - x) <= 1 && Math.abs(pos.z - z) <= 1 && pos.y <= 3
        bot.world.setBlockStateId(pos, mcData.blocksByName[pond ? 'water' : pos.y <= 4 ? 'bedrock' : 'air'].defaultState)
      }
      bot.world.setBlockStateId(new Vec3(x, 4, z), mcData.blocksByName.water.defaultState)
      try {
        // Under the hole, a quarter of a block off its middle each way: under the edge of the roof
        bot.entity.position = new Vec3(x + 0.75, 1, z + 0.25)
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 1, 5, z))
        let highest = 0
        for (let i = 0; i < 300 && highest < 4; i++) {
          await once(bot, 'physicsTick')
          highest = Math.max(highest, bot.entity.position.y)
        }
        assert.ok(highest >= 4, `it came up through the hole (at ${bot.entity.position})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.clearControlStates()
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // A bot rises as it swims across, and can be over the next node of its route by more than the block that
    // counts as reaching it. The nodes on up the column that it is past already are passed by.
    it('a bot that has swum up past the next nodes of its route goes on from the one it has yet to reach', async function () {
      this.timeout(30000)
      for (let i = 0; i < 300 && bot.pathfinder.isMining(); i++) await once(bot, 'physicsTick')
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A pond two blocks long and five deep in bedrock, with a step of bedrock on the floor at one end and ice
      // over that end, bedrock over the other, and the goal on the bedrock past the ice
      const cells = []
      for (let dx = -1; dx <= 3; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let y = 1; y <= 9; y++) cells.push(new Vec3(x + dx, y, z + dz))
        }
      }
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of cells) {
        const pond = (pos.x === x || pos.x === x + 1) && pos.z === z && pos.y <= 5 && !(pos.x === x + 1 && pos.y === 1)
        bot.world.setBlockStateId(pos, mcData.blocksByName[pond ? 'water' : pos.y <= 6 ? 'bedrock' : 'air'].defaultState)
      }
      bot.world.setBlockStateId(new Vec3(x + 1, 6, z), mcData.blocksByName.ice.defaultState)
      try {
        // On the floor, against the step: the route starts up onto the step, and the bot has risen well over it
        // by the time it is across
        bot.entity.position = new Vec3(x + 0.69, 1, z + 0.5)
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 2, 7, z))
        let mining = false
        let ticks = 0
        const track = []
        // Well inside the time a step is given before the route is dropped as stuck
        for (; ticks < 50 && !mining; ticks++) {
          await once(bot, 'physicsTick')
          mining = bot.pathfinder.isMining()
          if (ticks % 5 === 0) track.push(`${bot.entity.position.x.toFixed(2)},${bot.entity.position.y.toFixed(2)}`)
        }
        assert.ok(mining, `it began to dig the ice (at ${bot.entity.position} after ${ticks} ticks: ${track.join(' ')})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.stopDigging()
        bot.clearControlStates()
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // A route can lie along the bottom of deep water, planned from a bot that was on the bottom and is swimming
    // up: it comes over the first node a block too high to reach it, and no nearer by swimming.
    it('a bot floating over a route along the bottom sinks to it and keeps to the bottom', async function () {
      this.timeout(30000)
      for (let i = 0; i < 300 && bot.pathfinder.isMining(); i++) await once(bot, 'physicsTick')
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A pond four blocks long and four deep in bedrock, roofed with bedrock, with a doorway in its far end
      // at the bottom and a dry room past it
      const cells = []
      for (let dx = -1; dx <= 7; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let y = 1; y <= 6; y++) cells.push(new Vec3(x + dx, y, z + dz))
        }
      }
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of cells) {
        const pond = pos.x >= x && pos.x <= x + 3 && pos.z === z && pos.y <= 4
        const room = pos.x >= x + 4 && pos.x <= x + 6 && pos.z === z && pos.y <= 2
        bot.world.setBlockStateId(pos, mcData.blocksByName[pond ? 'water' : room ? 'air' : 'bedrock'].defaultState)
      }
      try {
        // Just off the bottom, and rising
        bot.entity.position = new Vec3(x + 0.5, 1.9, z + 0.5)
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 6, 1, z))
        let there = false
        let ticks = 0
        const track = []
        for (; ticks < 140 && !there; ticks++) {
          await once(bot, 'physicsTick')
          there = bot.entity.position.x >= x + 5
          if (ticks % 5 === 0) track.push(`${bot.entity.position.x.toFixed(2)},${bot.entity.position.y.toFixed(2)}`)
        }
        assert.ok(there, `it came out into the room (at ${bot.entity.position} after ${ticks} ticks: ${track.join(' ')})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.clearControlStates()
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // A route can step aside and then down into the bot's own column, digging the block the bot stands on from
    // the cell beside it. The bot goes to that cell first: it is nearer the node that digs than the cell beside
    // it is, and dug the block from under its own feet.
    it('a bot over the block its second step digs steps aside before it digs', async function () {
      this.timeout(30000)
      for (let i = 0; i < 300 && bot.pathfinder.isMining(); i++) await once(bot, 'physicsTick')
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A shaft in bedrock two cells long: the bot on two blocks of dirt, and beside it a cell to stand in
      const cells = []
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 2; dz++) {
          for (let y = 1; y <= 5; y++) cells.push(new Vec3(x + dx, y, z + dz))
        }
      }
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of cells) {
        const shaft = pos.x === x && (pos.z === z || pos.z === z + 1) && (pos.y === 3 || pos.y === 4)
        const dirt = pos.x === x && pos.z === z && pos.y <= 2
        bot.world.setBlockStateId(pos, mcData.blocksByName[shaft ? 'air' : dirt ? 'dirt' : 'bedrock'].defaultState)
      }
      const { movements } = bot.pathfinder
      const { getMoveDown } = movements
      // No digging straight down, so the way to the cell under the bot is aside and back down
      movements.getMoveDown = () => {}
      // A search that takes more than one tick, so its route is fitted to where the bot is when it comes
      const { tickTimeout } = bot.pathfinder
      bot.pathfinder.tickTimeout = 1
      const { getNeighbors } = movements
      movements.getNeighbors = function (...args) {
        const until = performance.now() + 2
        while (performance.now() < until);
        return getNeighbors.apply(this, args)
      }
      const { dig } = bot
      const dug = []
      bot.dig = async (block) => {
        dug.push({ block: block.position.clone(), feet: bot.entity.position.clone() })
        bot.world.setBlockStateId(block.position, mcData.blocksByName.air.defaultState)
      }
      try {
        bot.entity.position = new Vec3(x + 0.5, 3, z + 0.5)
        bot.pathfinder.setGoal(new goals.GoalBlock(x, 2, z))
        for (let i = 0; i < 200 && dug.length === 0; i++) await once(bot, 'physicsTick')
        assert.strictEqual(dug.length, 1, 'it dug the block')
        assert.ok(dug[0].block.equals(new Vec3(x, 2, z)), `the block under where it stood (${dug[0].block})`)
        assert.strictEqual(Math.floor(dug[0].feet.z), z + 1, `from the cell beside it (feet at ${dug[0].feet})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.clearControlStates()
        bot.dig = dig
        bot.pathfinder.tickTimeout = tickTimeout
        movements.getNeighbors = getNeighbors
        movements.getMoveDown = getMoveDown
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // A bot with its head in a block digs that block before anything on its route.
    it('a bot buried in gravel digs the block at its head first, without turning, and again when more falls in', async function () {
      this.timeout(30000)
      for (let i = 0; i < 300 && bot.pathfinder.isMining(); i++) await once(bot, 'physicsTick')
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // Gravel at the bot's head and over it
      const head = new Vec3(x, 2, z)
      const cells = [head, new Vec3(x, 3, z)]
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      const set = (pos, name) => bot.world.setBlockStateId(pos, mcData.blocksByName[name].defaultState)
      set(head, 'gravel')
      set(cells[1], 'gravel')
      const dig = bot.dig
      const bestHarvestTool = bot.pathfinder.bestHarvestTool
      bot.pathfinder.bestHarvestTool = () => null // by hand: nothing to wait for the server to put in hand
      const digs = []
      // Each dig takes the block away at once; the gravel over the head then falls into its place, once
      bot.dig = async function (block, forceLook) {
        digs.push({ at: block.position.clone(), name: block.name, forceLook })
        set(block.position, 'air')
        if (block.position.equals(head) && digs.length === 1) {
          set(cells[1], 'air')
          setTimeout(() => set(head, 'gravel'), 300)
        }
      }
      try {
        bot.entity.position = new Vec3(x + 0.5, 1, z + 0.5)
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 2, 1, z))
        let moved = Infinity
        for (let i = 0; i < 200 && bot.entity.position.x < x + 1.5; i++) {
          await once(bot, 'physicsTick')
          if (moved === Infinity && bot.entity.position.x > x + 0.8) moved = digs.length
        }
        assert.strictEqual(digs.length, 2, `it dug twice (${JSON.stringify(digs)})`)
        assert.ok(digs[0].at.equals(head) && digs[0].forceLook === 'ignore', `the block at its head first, without turning (${JSON.stringify(digs)})`)
        assert.ok(digs[1].at.equals(head), `and again when the gravel over it fell in (${JSON.stringify(digs)})`)
        assert.strictEqual(moved, 2, 'before it set off')
        assert.ok(bot.entity.position.x >= x + 1.5, `then it walked on (at ${bot.entity.position})`)
      } finally {
        bot.dig = dig
        bot.pathfinder.bestHarvestTool = bestHarvestTool
        bot.pathfinder.setGoal(null)
        bot.clearControlStates()
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    // A bot on a ladder digs from where it hangs, holding on.
    it('a bot on a ladder holds on and digs the blocks at its top from the ladder', async function () {
      this.timeout(30000)
      for (let i = 0; i < 300 && bot.pathfinder.isMining(); i++) await once(bot, 'physicsTick')
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      // A shaft in bedrock with a ladder up its east wall, and dirt where the bot would stand on top of the wall
      const cells = []
      for (let dx = -1; dx <= 2; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let y = 1; y <= 8; y++) cells.push(new Vec3(x + dx, y, z + dz))
        }
      }
      const before = cells.map(pos => [pos, bot.blockAt(pos).stateId])
      for (const pos of cells) {
        bot.world.setBlockStateId(pos, mcData.blocksByName[pos.y <= 7 ? 'bedrock' : 'air'].defaultState)
      }
      for (let y = 1; y <= 7; y++) {
        bot.world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[y <= 5 ? 'ladder' : 'air'].defaultState)
      }
      for (const y of [6, 7]) bot.world.setBlockStateId(new Vec3(x + 1, y, z), mcData.blocksByName.dirt.defaultState)
      try {
        bot.entity.position = new Vec3(x + 0.5, 1, z + 0.5)
        bot.pathfinder.setGoal(new goals.GoalBlock(x + 1, 6, z))
        // Where the bot is while it digs: the lowest it gets, from the first dig to the last
        const digs = []
        let lowest = Infinity
        const dig = bot.dig
        bot.dig = function (block, ...rest) {
          digs.push({ name: block.name, at: bot.entity.position.clone(), ground: bot.entity.onGround })
          return dig.call(this, block, ...rest)
        }
        try {
          for (let i = 0; i < 400; i++) {
            if (digs.length >= 2 && !bot.pathfinder.isMining()) break
            await once(bot, 'physicsTick')
            if (digs.length) lowest = Math.min(lowest, bot.entity.position.y)
          }
        } finally {
          bot.dig = dig
        }
        assert.strictEqual(digs.length, 2, `it dug both blocks (at ${bot.entity.position})`)
        assert.ok(digs.every(d => d.name === 'dirt' && !d.ground && d.at.y > 4), `from the ladder (${JSON.stringify(digs)})`)
        assert.ok(lowest > 4, `holding on while it dug (it sank to ${lowest})`)
        for (let i = 0; i < 100 && bot.entity.position.y < 6; i++) await once(bot, 'physicsTick')
        assert.ok(bot.entity.position.y >= 6, `and climbed out onto the top (at ${bot.entity.position})`)
      } finally {
        bot.pathfinder.setGoal(null)
        bot.stopDigging()
        bot.clearControlStates()
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })

    it('places no block under the next cell from a ladder or vine cell, where backing up to the edge climbs', function () {
      const movements = new Movements(bot, mcData)
      const x = Math.floor(spawnPos.x)
      const z = Math.floor(spawnPos.z)
      const gap = new Vec3(x + 1, 0, z)
      const cell = new Vec3(x, 1, z)
      const before = [gap, cell].map(pos => [pos, bot.blockAt(pos).stateId])
      const backing = () => movements.getNeighbors(new Move(x, 1, z, 10, 0)).filter(move => move.toPlace.some(place => place.dx || place.dz))
      try {
        bot.world.setBlockStateId(gap, mcData.blocksByName.air.defaultState)
        assert.ok(backing().length > 0, 'from plain ground it bridges the gap')
        for (const name of ['vine', 'ladder']) {
          bot.world.setBlockStateId(cell, mcData.blocksByName[name].defaultState)
          assert.deepStrictEqual(backing(), [], `not from a cell with a ${name}`)
        }
      } finally {
        for (const [pos, state] of before) bot.world.setBlockStateId(pos, state)
      }
    })
  })

  it('bestHarvestTool', function () {
    const block = bot.blockAt(targetBlock)
    const tool = bot.pathfinder.bestHarvestTool(block)
    assert.deepStrictEqual(tool, itemsToGive[0])
  })

  it('bestHarvestTool works a kind of block out once', function () {
    const first = bot.blockAt(targetBlock)
    bot.pathfinder.bestHarvestTool(first)
    // Another block of the same kind, as a search asks of each block it might break.
    const block = bot.blockAt(targetBlock)
    let tries = 0
    const digTime = block.digTime
    block.digTime = function (...args) { tries++; return digTime.apply(this, args) }
    assert.deepStrictEqual(bot.pathfinder.bestHarvestTool(block), itemsToGive[0])
    assert.strictEqual(tries, 0)
  })

  it('bestHarvestTool answers again when the items change', function () {
    const block = bot.blockAt(targetBlock)
    assert.deepStrictEqual(bot.pathfinder.bestHarvestTool(block), itemsToGive[0])
    const slot = bot.inventory.slots.indexOf(itemsToGive[0])
    try {
      // The pickaxe is gone: dirt (or nothing) is all there is to dig with.
      bot.inventory.slots[slot] = null
      assert.notStrictEqual(bot.pathfinder.bestHarvestTool(block), itemsToGive[0])
      // And a better pickaxe than none is taken as soon as it is there.
      const pickaxe = new Item(mcData.itemsByName.iron_pickaxe.id, 1)
      bot.inventory.slots[slot] = pickaxe
      assert.strictEqual(bot.pathfinder.bestHarvestTool(block), pickaxe)
    } finally {
      bot.inventory.slots[slot] = itemsToGive[0]
    }
    assert.deepStrictEqual(bot.pathfinder.bestHarvestTool(block), itemsToGive[0])
  })

  it('getPathTo', function () {
    const path = bot.pathfinder.getPathTo(bot.pathfinder.movements, new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z))
    // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
    assert.strictEqual(path.status, 'success')
    assert.ok(path.visitedNodes < 5, `Generated path visited nodes to high (${path.visitedNodes} < 5)`)
    assert.ok(path.generatedNodes < 30, `Generated path nodes to high (${path.generatedNodes} < 30)`)
    assert.ok(path.path.length === 3, `Generated path length wrong (${path.path.length} === 3)`)
    assert.ok(path.time < 50, `Generated path took too long (${path.time} < 50)`)
  })

  it('a search handed over a node at a time still ends at its goal', function () {
    // A clock that moves on a millisecond every time it is read: each tick of the search then looks at one
    // node and hands over the route so far, as a long search does on a busy machine. The node handed over
    // last is the one the search goes on from, the goal's own node among them.
    const { performance } = require('perf_hooks')
    let now = 0
    performance.now = () => now++
    try {
      const goal = new goals.GoalBlock(targetBlock.x, targetBlock.y, targetBlock.z + 2)
      const search = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, bot.entity.position, goal, { tickTimeout: 2.5, timeout: 1e6 })
      let result
      let parts = 0
      for (const step of search) {
        result = step.result
        if (++parts > 2000) break
      }
      assert.ok(parts > 1, 'the search was handed over in parts')
      assert.strictEqual(result.status, 'success')
      assert.ok(goal.isEnd(result.path[result.path.length - 1].floored()), 'the route ends at the goal')
    } finally {
      delete performance.now
    }
  })

  it('goes on after an entity that moved less than the range it is followed at', async function () {
    this.timeout(10000)
    bot.entity.position = spawnPos.clone()
    const entity = { position: new Vec3(8.5, 1, 3.5) }
    bot.pathfinder.setGoal(new goals.GoalFollow(entity, 2), true)
    const within = async (what) => {
      for (let i = 0; i < 80; i++) {
        if (bot.entity.position.floored().distanceTo(entity.position.floored()) <= 2) return
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.fail(`${what}: the bot at ${bot.entity.position}, the entity at ${entity.position}`)
    }
    await within('to the entity')
    await new Promise(resolve => setTimeout(resolve, 500)) // arrived, and standing
    entity.position = new Vec3(8.5, 1, 1.5)
    await within('to where it was knocked')
    bot.pathfinder.setGoal(null)
  })
})

describe('pathfinder Movement', function () {
  const mcData = require('minecraft-data')(Version)
  const Item = require('prismarine-item')(Version)
  const Block = require('prismarine-block')(Version)

  const targetBlock = new Vec3(12, 1, 8) // a gold block away from the spawn position
  const spawnPos = new Vec3(8.5, 1, 8.5) // Center of the chunk & center of the block

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server
  /** @type { import('mineflayer-pathfinder').Movements } */
  let defaultMovement

  const itemsToGive = [new Item(mcData.itemsByName.diamond_pickaxe.id, 1), new Item(mcData.itemsByName.dirt.id, 64)]

  before(async () => {
    const chunk = flatMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
    itemsToGive.forEach(item => {
      const slot = bot.inventory.firstEmptyHotbarSlot()
      bot.inventory.slots[slot] = item
    })
    defaultMovement = new Movements(bot, mcData)
    bot.loadPlugin(pathfinder)
    bot.pathfinder.setMovements(defaultMovement)
  })
  after(() => server.close())

  it('countScaffoldingItems', function () {
    assert.strictEqual(defaultMovement.countScaffoldingItems(), 64)
  })

  it('getScaffoldingItem', function () {
    assert.strictEqual(defaultMovement.getScaffoldingItem(), itemsToGive[1])
  })

  it('getBlock', function () {
    assert.ok(defaultMovement.getBlock(targetBlock, 0, 0, 0).type === mcData.blocksByName.gold_block.id)
  })

  describe('safeToBreak world editing', function () {
    this.afterAll(async () => {
      defaultMovement.canDig = true
      await bot.world.setBlock(targetBlock.offset(1, 0, 0), new Block(mcData.blocksByName.air.id, 0))
    })

    it('safeToBreak', async function () {
      const block = bot.blockAt(targetBlock)
      assert.ok(defaultMovement.safeToBreak(block))
      defaultMovement.canDig = false
      assert.ok(!defaultMovement.safeToBreak(block))
      defaultMovement.canDig = true
      await bot.world.setBlock(targetBlock.offset(1, 0, 0), new Block(mcData.blocksByName.water.id, 0, 0))
      assert.ok(!defaultMovement.safeToBreak(block))
    })
  })

  it('safeOrBreak', function () {
    const block = defaultMovement.getBlock(targetBlock, 0, 0, 0)
    const toBreak = []
    const extraValue = defaultMovement.safeOrBreak(block, toBreak)
    assert.ok(extraValue < 100, `safeOrBreak to high for block (${extraValue} < 100)`)
    assert.ok(toBreak.length === 1, `safeOrBreak toBreak array wrong length ${toBreak.length} (${toBreak.length} === 1)`)
  })

  it('getMoveJumpUp', function () {
    const block = defaultMovement.getBlock(targetBlock, -1, 0, 0)
    const dir = new Vec3(1, 0, 0)
    const neighbors = []
    defaultMovement.getMoveJumpUp(block.position, dir, neighbors)
    assert.ok(neighbors.length === 1, `getMoveJumpUp neighbors not right length (${neighbors.length} === 1)`)
  })

  it('getMoveForward', function () {
    const dir = new Vec3(1, 0, 0)
    const neighbors = []
    defaultMovement.getMoveForward(targetBlock, dir, neighbors)
    assert.ok(neighbors.length === 1, `getMoveForward neighbors not right length (${neighbors.length} === 1)`)
  })

  it('getMoveDiagonal', function () {
    const dir = new Vec3(1, 0, 1)
    const neighbors = []
    defaultMovement.getMoveDiagonal(targetBlock.offset(-2, 0, -2), dir, neighbors)
    assert.ok(neighbors.length === 1, `getMoveDiagonal neighbors not right length (${neighbors.length} === 1)`)
  })

  it('getLandingBlock', function () {
    const node = targetBlock.offset(-1, 3, 0)
    const dir = new Vec3(1, 0, 0)
    const block = defaultMovement.getLandingBlock(node, dir)
    assert.ok(block != null, 'Landing block is null')
    if (!block) return
    assert.ok(block.type === mcData.blocksByName.air.id, `getLandingBlock not the right block (${block.name} === air)`)
    assert.ok(block.position.offset(0, -1, 0).distanceSquared(targetBlock) === 0, `getLandingBlock not landing (${block.position.offset(0, -1, 0).distanceSquared(targetBlock)}) on target block: ${defaultMovement.getBlock(block.position, 0, -1, 0).name}`)
  })

  it('getMoveDropDown', function () {
    const dir = new Vec3(1, 0, 0)
    const neighbors = []
    defaultMovement.getMoveDropDown(targetBlock.offset(-1, 4, 0), dir, neighbors)
    assert.ok(neighbors.length === 1, `getMoveDropDown neighbors not right length (${neighbors.length} === 1)`)
  })

  it('getMoveDown', function () {
    const neighbors = []
    defaultMovement.getMoveDown(targetBlock.offset(0, 4, 0), neighbors)
    assert.ok(neighbors.length === 1, `getMoveDown neighbors not right length (${neighbors.length} === 1)`)
  })

  it('getMoveUp', function () {
    const neighbors = []
    defaultMovement.getMoveUp(targetBlock.offset(0, 1, 0), neighbors)
    assert.ok(neighbors.length === 1, `getMoveUp neighbors not right length (${neighbors.length} === 1)`)
  })

  it('getNeighbors', function () {
    const neighbors = defaultMovement.getNeighbors(targetBlock.offset(0, 1, 0))
    assert.ok(neighbors.length > 0, 'getNeighbors length 0')
  })
})

describe('Parkour path test', function () {
  const mcData = require('minecraft-data')(Version)

  const spawnPos = new Vec3(8.5, 1, 8.5) // Center of the chunk & center of the block

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server
  /** @type { import('mineflayer-pathfinder').Movements } */
  let defaultMovement

  const parkourSpawn1 = new Vec3(0.5, 3, 12.5)
  const parkourSpawn2 = new Vec3(5.5, 3, 12.5)

  before(async () => {
    this.timeout(5000)
    const chunk = await parkourMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
    defaultMovement = new Movements(bot, mcData)
    bot.loadPlugin(pathfinder)
    bot.pathfinder.setMovements(defaultMovement)
  })
  after(() => server.close())

  it('getMoveParkourForward-1', function () {
    const dirs = [new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
    for (let i = 0; i < dirs.length; i++) {
      const dir = dirs[i] // only 2 dirs as the schematic parkour1.schem only has 2 other blocks to path to.
      const neighbors = []
      defaultMovement.getMoveParkourForward(parkourSpawn1, dir, neighbors)
      assert.ok(neighbors.length === 1, `getMoveParkourForward jump off gold block neighbors not right length (${neighbors.length} === 1)`)
    }
  })

  it('getMoveParkourForward-2', function () {
    const dirs = [new Vec3(1, 0, 0), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(0, 0, -1)]
    for (let i = 0; i < dirs.length; i++) {
      const dir = dirs[i]
      const neighbors = []
      defaultMovement.getMoveParkourForward(parkourSpawn2, dir, neighbors)
      assert.ok(neighbors.length === 1, `getMoveParkourForward jump off gold block neighbors not right length (${neighbors.length} === 1)`)
    }
  })
})

describe('Physics test', function () {
  const mcData = require('minecraft-data')(Version)

  const spawnPos = new Vec3(8.5, 1, 8.5) // Center of the chunk & center of the block

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server
  /** @type { import('mineflayer-pathfinder').Movements } */
  let defaultMovement

  const parkourSpawn1 = new Vec3(0.5, 3, 12.5)
  // const parkourSpawn2 = new Vec3(5.5, 3, 12.5)

  before(async () => {
    this.timeout(5000)
    const chunk = await parkourMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
    defaultMovement = new Movements(bot, mcData)
    bot.loadPlugin(pathfinder)
    bot.pathfinder.setMovements(defaultMovement)
  })
  after(() => server.close())

  it('simulateUntil', async function () {
    this.slow(1000)
    this.timeout(2000)
    const ticksToSimulate = 10
    const ticksPressForward = 5

    bot.entity.position = parkourSpawn1.clone()
    bot.entity.velocity = new Vec3(0, 0, 0)

    // Wait for the bot to be on the ground so bot.entity.onGround == true
    bot.clearControlStates()
    await once(bot, 'physicTick')
    await once(bot, 'physicTick')

    const physics = new Physics(bot)

    const simulatedSteps = []
    const realSteps = []

    const controller = (state, counter) => {
      state.control.forward = counter <= ticksPressForward
      state.control.jump = counter <= ticksPressForward
      simulatedSteps.push(state.pos.toString() + ' Input:' + String(counter <= ticksPressForward))
    }
    const state = physics.simulateUntil(() => false, controller, ticksToSimulate)
    simulatedSteps.push(state.pos.toString() + ' Input:false')

    // We have to be carful to not mess up the event scheduling. for await on(bot, 'physicTick') seams to work.
    // A for loop with just await once(bot, 'physicTick') does not always seam to work. What also works is attaching
    // a listener to bot with bot.on('physicTick', listener) but this is a lot nicer.
    let tick = 0
    for await (const _ of on(bot, 'physicTick')) { // eslint-disable-line no-unused-vars
      bot.setControlState('forward', tick <= ticksPressForward)
      bot.setControlState('jump', tick <= ticksPressForward)
      realSteps.push(bot.entity.position.toString() + ' Input:' + String(tick <= ticksPressForward))
      tick++
      if (tick > ticksToSimulate) break
    }

    bot.clearControlStates()
    // console.info(bot.entity.position.toString(), console.info(state.pos.toString()))
    assert.ok(bot.entity.position.distanceSquared(state.pos) < 0.01,
      `Simulated states don't match Bot: ${bot.entity.position.toString()} !== Simulation: ${state.pos.toString()}`
      // + '\nSimulated Steps:\n'
      // + simulatedSteps.join('\n') + '\n'
      // + 'Real steps:\n'
      // + realSteps.join('\n')
    )
  })

  // TODO: write test for simulateUntilNextTick
})

describe('pathfinder entity avoidance test', function () {
  const mcData = require('minecraft-data')(Version)

  const patherOptions = { resetEntityIntersects: false }
  const maxPathTime = 50

  const spawnPos = new Vec3(8.5, 1.0, 8.5) // Center of the chunk & center of the block

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server
  /** @type { import('prismarine-chunk').Chunk } */
  let chunk

  before(async () => {
    chunk = await parkourMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')

    bot.loadPlugin(pathfinder)
    bot.pathfinder.setMovements(new Movements(bot, mcData))
  })

  after(() => {
    bot.end()
    bot = null
    server.close()
  })

  /**
  * Ensure algorithm does not impede performance when handling a large number of entities
  */
  it('entityIndexPerformance', () => {
    const { performance } = require('perf_hooks')

    const targetBlock = new Vec3(11.5, 2.0, 10.5) // a gold block away from the spawn position
    const startPos = new Vec3(11.5, 2.0, 14.5) // Start point for test

    const goal = new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z)

    for (let i = 1; i <= 10000; i++) {
      const pos = (i % 2) === 0 ? new Vec3(10.5, 2.0, 12.5) : new Vec3(12.5, 2.0, 12.5)
      bot.entities[i] = { name: 'testEntity', position: pos, height: 2.0, width: 1.0 }
    }

    const beforeTime = performance.now()

    const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal)
    const { value: { result } } = generator.next()

    const timeElapsed = performance.now() - beforeTime

    bot.pathfinder.movements.clearCollisionIndex()
    for (let i = 1; i <= 10000; i++) {
      delete bot.entities[i]
    }

    assert.ok(timeElapsed < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
  })

  /**
   * Tests if bot will prefer a basic path with less entities
   * The test course is a 3x3x2 with a divider in the center
   * [O] = Open, [W] = Wall, [S] = Start, [E] = End
   *    W E W
   *  W O O O W
   *  W O W O W
   *  W O O O W
   *    W S W
   */
  describe('Weighted Path Avoidance', () => {
    const targetBlock = new Vec3(11.5, 2.0, 10.5) // a gold block away from the spawn position
    const startPos = new Vec3(11.5, 2.0, 14.5) // Start point for test
    const firstLeftNode = new Vec3(10.5, 2.0, 12.5)
    const firstRightNode = new Vec3(12.5, 2.0, 12.5)

    const goal = new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z)

    beforeEach((done) => {
      bot.pathfinder.movements.clearCollisionIndex()
      setTimeout(done, 100)
    })

    /**
     * Without entity weights, either equally short branch is valid.
     * [X] = Ent, [O] = Open, [W] = Wall
     *   O O O
     *   O W O
     *   O O O
     */
    it('defaultPath', () => {
      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      // A safe cardinal detour may reach the branch on the third node.
      const leftBranch = path.some(node => node.equals(firstLeftNode))
      const rightBranch = path.some(node => node.equals(firstRightNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      // The world can yield a clear diagonal or a five-node cardinal detour.
      assert.ok([3, 5].includes(path.length), `Generated path length wrong (${path.length} is neither 3 nor 5)`)
      assert.ok(leftBranch !== rightBranch, `Generated path did not follow exactly one branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}]`)
    })

    /**
     * Ensure path with weight is avoided
     * [X] = Ent, [O] = Open, [W] = Wall
     *   O O O
     *   O W X
     *   O O O
     */
    it('rightBranchObstructed', () => {
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 12, 2, 12)

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      const leftBranch = path.some(node => node.equals(firstLeftNode))
      const rightBranch = path.some(node => node.equals(firstRightNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok([3, 5].includes(path.length), `Generated path length wrong (${path.length} is neither 3 nor 5)`)
      assert.ok(leftBranch === true, `Generated path did not follow Left Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}]`)
    })

    /**
     * Ensure path with more weight is avoided
     * [X] = Ent, [O] = Open, [W] = Wall
     *   O O O
     *   X W X
     *   X O O
     */
    it('leftBranchMoreObstructed', () => {
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 12, 2, 12)
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 10, 2, 12)
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 10, 2, 13)

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      const leftBranch = path.some(node => node.equals(firstLeftNode))
      const rightBranch = path.some(node => node.equals(firstRightNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok([3, 5].includes(path.length), `Generated path length wrong (${path.length} is neither 3 nor 5)`)
      assert.ok(rightBranch === true, `Generated path did not follow Right Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}]`)
    })

    /**
     * Ensure blocks adjacent to diagonal nodes are detected
     * [X] = Ent, [O] = Open, [W] = Wall
     *   O O X
     *   X W O
     *   O O X
     */
    it('rightBranchDiagsClear', () => {
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 12, 2, 13)
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 12, 2, 11)
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 10, 2, 12)

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      const leftBranch = path.some(node => node.equals(firstLeftNode))
      const rightBranch = path.some(node => node.equals(firstRightNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok([3, 5].includes(path.length), `Generated path length wrong (${path.length} is neither 3 nor 5)`)
      assert.ok(leftBranch === true, `Generated path did not follow Left Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}]`)
    })

    /**
     * Ensure blocks adjacent to diagonal nodes are detected
     * [X] = Ent, [O] = Open, [W] = Wall
     *   X O O
     *   O W X
     *   X O O
     */
    it('leftBranchDiagsClear', () => {
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 12, 2, 12)
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 10, 2, 13)
      add1x2Weight(bot.pathfinder.movements.entityIntersections, 10, 2, 11)

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      const leftBranch = path.some(node => node.equals(firstLeftNode))
      const rightBranch = path.some(node => node.equals(firstRightNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok([3, 5].includes(path.length), `Generated path length wrong (${path.length} is neither 3 nor 5)`)
      assert.ok(rightBranch === true, `Generated path did not follow Right Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}]`)
    })
  })

  /**
   * Tests if bot will try to path where they cannot build due to an entity and whether it will
   * try to break a block that would potentially cause an entity to fall.
   * The test course is a 2x2x4 pit where the start is at the bottom and the end is at the top
   * [O] = Open, [W] = Wall, [S] = Start, [E] = End
   *   W W W E
   *   W O O W
   *   W S O W
   *   W W W W
   */
  describe('Construction Path Avoidance', () => {
    const Item = require('prismarine-item')(Version)

    const scaffoldItemId = mcData.itemsByName.dirt.id
    const groundYPos = 2
    const lidYPos = 5
    const forwardPos = { x: 11, z: 6 }
    const leftPos = { x: 10, z: 6 }
    const rightPos = { x: 11, z: 7 }
    const backPos = { x: 10, z: 7 }
    const targetBlock = new Vec3(forwardPos.x + 1.5, lidYPos + 1.0, forwardPos.z - 0.5) // a gold block away from the spawn position. One block diagonal from forward
    const startPos = new Vec3(backPos.x + 0.5, groundYPos, backPos.z + 0.5) // Start point for test
    const firstLeftNode = new Vec3(leftPos.x + 0.5, groundYPos, leftPos.z + 0.5)
    const firstRightNode = new Vec3(rightPos.x + 0.5, groundYPos, rightPos.z + 0.5)
    const firstForwardNode = new Vec3(forwardPos.x + 0.5, groundYPos, forwardPos.z + 0.5)
    const firstBackNode = startPos.clone().plus(new Vec3(-0.5, 1, -0.5)) // Jump up isn't going to half block and targets one block higher

    const blockersToPlace = [forwardPos, leftPos, rightPos, backPos]
    const goal = new goals.GoalGetToBlock(targetBlock.x, targetBlock.y, targetBlock.z)

    /** @type { import('minecraft-protocol').Client } */
    let serverClient
    /** @type { number } */
    let hotbarSlot

    before(() => {
      serverClient = Object.values(server.clients)[0]
      hotbarSlot = bot.inventory.firstEmptyHotbarSlot()
    })

    beforeEach((done) => {
      bot.pathfinder.movements.clearCollisionIndex()
      bot.inventory.slots[hotbarSlot] = new Item(scaffoldItemId, 64)
      setTimeout(done, 100)
    })

    afterEach(async () => {
      blockersToPlace.forEach(hPos => {
        const blockPos = { x: hPos.x, y: lidYPos, z: hPos.z }
        serverClient.write('block_change', { location: blockPos, type: mcData.blocksByName.air.id })
        chunk.setBlockType(new Vec3(blockPos.x, blockPos.y, blockPos.z), mcData.blocksByName.air.id)
      })
      serverClient.write('map_chunk', generateChunkPacket(chunk))
      await once(bot, 'chunkColumnLoad')
    })

    /**
     * By default, algorithm will favor the Backward Path
     * [X] = Ent Below, [+] = Ent Above a Block, [O] = Open, [W] = Wall
     *   W W W W
     *   W O O W
     *   W O O W
     *   W W W W
     */
    it('defaultPath', () => {
      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      // Look at first and second nodes incase diagonal movements are used
      const leftBranch = (path[0].equals(firstLeftNode) || path[1].equals(firstLeftNode))
      const rightBranch = (path[0].equals(firstRightNode) || path[1].equals(firstRightNode))
      const forwardBranch = (path[0].equals(firstForwardNode) || path[1].equals(firstForwardNode))
      const backwardBranch = (path[0].equals(firstBackNode) || path[1].equals(firstBackNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok(path.length === 6, `Generated path length wrong (${path.length} === 6)`)
      assert.ok(backwardBranch === true, `Generated path did not follow Backward Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}, Forward Branch: ${forwardBranch}, Backward Branch: ${backwardBranch}]`)
    })

    /**
     * Ensure bot finds a path when it cannot break left blocker with ent on top
     * [X] = Ent Below, [+] = Ent Above a Block, [O] = Open, [W] = Wall
     *   W W W W
     *   W O O W
     *   W + O W
     *   W W W W
     */
    it('backPathObstructed', async () => {
      const blockPos = { x: backPos.x, y: lidYPos, z: backPos.z }
      serverClient.write('block_change', { location: blockPos, type: mcData.blocksByName.dirt.id })
      chunk.setBlockType(new Vec3(blockPos.x, blockPos.y, blockPos.z), mcData.blocksByName.dirt.id)
      add1x2Weight(bot.pathfinder.movements.entityIntersections, blockPos.x, blockPos.y + 1, blockPos.z)

      serverClient.write('map_chunk', generateChunkPacket(chunk))
      await once(bot, 'chunkColumnLoad')

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      // Look at first and second nodes incase diagonal movements are used
      const leftBranch = (path[0].equals(firstLeftNode) || path[1].equals(firstLeftNode))
      const rightBranch = (path[0].equals(firstRightNode) || path[1].equals(firstRightNode))
      const forwardBranch = (path[0].equals(firstForwardNode) || path[1].equals(firstForwardNode))
      const backwardBranch = (path[0].equals(firstBackNode) || path[1].equals(firstBackNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok(path.length === 6, `Generated path length wrong (${path.length} === 6)`)
      assert.ok(rightBranch === true, `Generated path did not follow Right Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}, Forward Branch: ${forwardBranch}, Backward Branch: ${backwardBranch}]`)
    })

    /**
     * If there are blocks capping the pit with an entity above each block, ensure bot cannot path since
     * there are no blocks that can be broken without potentially dropping an entity. Bot is expected
     * to follow forward branch for as far as possible
     * [X] = Ent Below, [+] = Ent Above a Block, [O] = Open, [W] = Wall
     *   W W W W
     *   W + + W
     *   W + + W
     *   W W W W
     */
    it('noPathsBreakingObstructed', async () => {
      blockersToPlace.forEach(hPos => {
        const blockPos = { x: hPos.x, y: lidYPos, z: hPos.z }
        serverClient.write('block_change', { location: blockPos, type: mcData.blocksByName.dirt.id })
        chunk.setBlockType(new Vec3(blockPos.x, blockPos.y, blockPos.z), mcData.blocksByName.dirt.id)
        add1x2Weight(bot.pathfinder.movements.entityIntersections, blockPos.x, blockPos.y + 1, blockPos.z)
      })
      serverClient.write('map_chunk', generateChunkPacket(chunk))
      await once(bot, 'chunkColumnLoad')

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      // Look at first and second nodes incase diagonal movements are used
      const leftBranch = (path[0].equals(firstLeftNode) || path[1].equals(firstLeftNode))
      const rightBranch = (path[0].equals(firstRightNode) || path[1].equals(firstRightNode))
      const forwardBranch = (path[0].equals(firstForwardNode) || path[1].equals(firstForwardNode))
      const backwardBranch = (path[0].equals(firstBackNode) || path[1].equals(firstBackNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'noPath')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok(path.length === 2, `Generated path length wrong (${path.length} === 2)`)
      assert.ok(forwardBranch === true, `Generated path did not attempt to follow Forward Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}, Forward Branch: ${forwardBranch}, Backward Branch: ${backwardBranch}]`)
    })

    /**
     * If there are blocks capping the pit with an entity above each block, ensure bot can path
     * if allowed in the movements configuration
     * [X] = Ent Below, [+] = Ent Above a Block, [O] = Open, [W] = Wall
     *   W W W W
     *   W + + W
     *   W + + W
     *   W W W W
     */
    it('canPathWithBreakingObstructed', async () => {
      blockersToPlace.forEach(hPos => {
        const blockPos = { x: hPos.x, y: lidYPos, z: hPos.z }
        serverClient.write('block_change', { location: blockPos, type: mcData.blocksByName.dirt.id })
        chunk.setBlockType(new Vec3(blockPos.x, blockPos.y, blockPos.z), mcData.blocksByName.dirt.id)
        add1x2Weight(bot.pathfinder.movements.entityIntersections, blockPos.x, blockPos.y + 1, blockPos.z)
      })
      serverClient.write('map_chunk', generateChunkPacket(chunk))
      await once(bot, 'chunkColumnLoad')

      bot.pathfinder.movements.dontMineUnderFallingBlock = false
      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path
      bot.pathfinder.movements.dontMineUnderFallingBlock = true

      // Look at first and second nodes incase diagonal movements are used
      const leftBranch = (path[0].equals(firstLeftNode) || path[1].equals(firstLeftNode))
      const rightBranch = (path[0].equals(firstRightNode) || path[1].equals(firstRightNode))
      const forwardBranch = (path[0].equals(firstForwardNode) || path[1].equals(firstForwardNode))
      const backwardBranch = (path[0].equals(firstBackNode) || path[1].equals(firstBackNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok(path.length === 6, `Generated path length wrong (${path.length} === 6)`)
      assert.ok(forwardBranch === true, `Generated path did not follow Forward Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}, Forward Branch: ${forwardBranch}, Backward Branch: ${backwardBranch}]`)
    })

    /**
     * If there are entities filling the entire build area, ensure bot cannot path since
     * entities will prevent any block placement. Bot is expected to follow forward branch
     * for as far as possible
     * [X] = Ent Below, [+] = Ent Above a Block, [O] = Open, [W] = Wall
     *   W W W W
     *   W X X W
     *   W X X W
     *   W W W W
     */
    it('noPathsBuildingObstructed', () => {
      blockersToPlace.forEach(hPos => {
        add1x2Weight(bot.pathfinder.movements.entityIntersections, hPos.x, groundYPos, hPos.z)
      })

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      const leftBranch = path[0].equals(firstLeftNode)
      const rightBranch = path[0].equals(firstRightNode)
      const forwardBranch = path[0].equals(firstForwardNode)
      const backwardBranch = path[0].equals(firstBackNode)

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'noPath')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok(path.length === 1, `Generated path length wrong (${path.length} === 1)`)
      assert.ok(forwardBranch === true, `Generated path did not attempt to follow Forward Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}, Forward Branch: ${forwardBranch}, Backward Branch: ${backwardBranch}]`)
    })

    /**
     * If there are entities filling the entire build area except for one space, ensure bot finds a path
     * [X] = Ent Below, [+] = Ent Above a Block, [O] = Open, [W] = Wall
     *   W W W W
     *   W O X W
     *   W X X W
     *   W W W W
     */
    it('singlePathUnobstructed', () => {
      blockersToPlace.forEach(hPos => {
        if ((hPos.x !== leftPos.x) || (hPos.z !== leftPos.z)) {
          add1x2Weight(bot.pathfinder.movements.entityIntersections, hPos.x, groundYPos, hPos.z)
        }
      })

      const generator = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, startPos, goal, patherOptions)
      const { value: { result } } = generator.next()
      const path = result.path

      // Look at first and second nodes incase diagonal movements are used
      const leftBranch = (path[0].equals(firstLeftNode) || path[1].equals(firstLeftNode))
      const rightBranch = (path[0].equals(firstRightNode) || path[1].equals(firstRightNode))
      const forwardBranch = (path[0].equals(firstForwardNode) || path[1].equals(firstForwardNode))
      const backwardBranch = (path[0].equals(firstBackNode) || path[1].equals(firstBackNode))

      // All depends on the actually path that gets generated. If target block is moved some were else these values have to change.
      assert.strictEqual(result.status, 'success')
      assert.ok(result.time < maxPathTime, `Generated path took too long (${result.time} < ${maxPathTime})`)
      assert.ok(path.length === 6, `Generated path length wrong (${path.length} === 6)`)
      assert.ok(leftBranch === true, `Generated path did not follow Left Branch [Left Branch: ${leftBranch}, Right Branch: ${rightBranch}, Forward Branch: ${forwardBranch}, Backward Branch: ${backwardBranch}]`)
    })
  })
})

describe('human walker', function () {
  const spawnPos = new Vec3(8.5, 1, 8.5) // Center of the chunk & center of the block
  const goal = new Vec3(3.5, 1, 12.5)
  // Clearly above eye height for every valid arrival position.
  const faceAt = new Vec3(3.5, 3.2, 2.5)

  /** @type { import('mineflayer').Bot & { pathfinder: import('mineflayer-pathfinder').Pathfinder }} */
  let bot
  /** @type { import('minecraft-protocol').Server } */
  let server
  /** @type { import('mineflayer-pathfinder').Human } */
  let human

  before(async () => {
    const chunk = flatMap(Version)
    server = await newServer(server, chunk, spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
    bot.loadPlugin(pathfinder)
    human = createHuman(bot, { seed: 7, setback: false })
  })
  after(() => {
    human.active = false
    server.close()
  })

  it('seed reproduces a personality', function () {
    const a = createHuman(bot, { seed: 123 })
    const b = createHuman(bot, { seed: 123 })
    a.active = false
    b.active = false
    assert.deepStrictEqual(a.personality, b.personality)
    const c = createHuman(bot, { seed: 1, personality: { sprints: false } })
    c.active = false
    assert.strictEqual(c.personality.sprints, false)
  })

  it('walkTo stops at the goal facing faceAt, on the sensitivity grid', async function () {
    this.timeout(15000)
    this.slow(6000)
    const sens = 0.15 * Math.PI / 180
    const rotations = []
    const onMove = () => rotations.push([bot.entity.yaw, bot.entity.pitch])
    bot.on('move', onMove)
    await human.walkTo(goal, { faceAt })
    bot.off('move', onMove)

    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - goal.x, p.z - goal.z) < 1, `stopped ${p} away from ${goal}`)
    assert.ok(Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) < 0.02, 'still moving')
    assert.ok(human.route.length >= 2 && human.route[human.route.length - 1].equals(goal))

    const wantYaw = Math.atan2(-(faceAt.x - p.x), -(faceAt.z - p.z))
    const yawErr = Math.abs(Math.atan2(Math.sin(wantYaw - bot.entity.yaw), Math.cos(wantYaw - bot.entity.yaw)))
    assert.ok(yawErr < 2 * Math.PI / 180, `facing ${yawErr * 180 / Math.PI}° off faceAt`)
    assert.ok(bot.entity.pitch > 0, 'faceAt is above eye level, pitch should look up')

    for (const [y, pch] of rotations) {
      for (const a of [y, pch]) assert.ok(Math.abs(a / sens - Math.round(a / sens)) < 1e-6, `rotation ${a} off the sensitivity grid`)
    }
  })

  it('a rotation forced after the walk stands', async function () {
    this.timeout(15000)
    bot.entity.position = spawnPos.clone()
    await human.walkTo(goal)
    bot.entity.yaw = 1.25
    bot.entity.pitch = -0.5
    bot.emit('forcedMove')
    await bot.waitForTicks(10)
    assert.strictEqual(bot.entity.yaw, 1.25, 'yaw was pulled back after the walk')
    assert.strictEqual(bot.entity.pitch, -0.5, 'pitch was pulled back after the walk')

    await human.lookAt(faceAt)
    bot.entity.yaw = -0.75
    bot.entity.pitch = 0.25
    bot.emit('forcedMove')
    await bot.waitForTicks(10)
    assert.strictEqual(bot.entity.yaw, -0.75, 'yaw was pulled back after lookAt')
    assert.strictEqual(bot.entity.pitch, 0.25, 'pitch was pulled back after lookAt')
  })

  it('lookAt rejects when the ticks that move the head stop', async function () {
    this.timeout(10000)
    bot.entity.position = spawnPos.clone()
    bot.entity.yaw = 0
    bot.entity.pitch = 0
    const pending = human.lookAt(faceAt)
    await bot.waitForTicks(2)
    // A kick, an unloaded chunk or physicsEnabled = false all end the tick stream mid-gesture.
    bot.physicsEnabled = false
    try {
      await assert.rejects(pending, /head did not settle/)
    } finally {
      bot.physicsEnabled = true
    }
  })

  it('a faceAt walk rejects when the ticks that move the head stop', async function () {
    this.timeout(15000)
    bot.entity.position = spawnPos.clone()
    bot.entity.yaw = 0
    bot.entity.pitch = 0
    // Already at the goal: the walk goes straight to aiming at faceAt, which then loses its ticks.
    const pending = human.walkTo(spawnPos, { faceAt })
    await new Promise(resolve => {
      const check = () => {
        if (bot.entity.yaw === 0 && bot.entity.pitch === 0) return
        bot.off('move', check)
        resolve()
      }
      bot.on('move', check)
    })
    bot.physicsEnabled = false
    try {
      await assert.rejects(pending, /head did not settle/)
    } finally {
      bot.physicsEnabled = true
    }
  })

  it('walkTo rejects when superseded', async function () {
    this.timeout(15000)
    bot.entity.position = spawnPos.clone()
    const first = human.walkTo(goal)
    const second = human.walkTo(spawnPos.offset(2, 0, 0))
    await assert.rejects(first, /superseded/)
    await second
  })

  it('walkTo reissued for the goal in flight joins that walk instead of superseding it', async function () {
    this.timeout(15000)
    this.slow(6000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    const first = human.walkTo(goal)
    // Reissued while the search is still slicing, then on a timer for the rest of the walk.
    assert.strictEqual(human.walkTo(goal.offset(0.3, 0, -0.3)), first)
    let calls = 0
    const timer = setInterval(() => {
      calls++
      const again = human.walkTo(goal)
      again.catch(() => {})
      assert.strictEqual(again, first)
    }, 100)
    try {
      await first
    } finally {
      clearInterval(timer)
    }
    assert.ok(calls >= 5, `walk ended after ${calls} reissues, too few to exercise the join`)
    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - goal.x, p.z - goal.z) < 1, `stopped ${p} away from ${goal}`)
    const next = human.walkTo(goal)
    assert.notStrictEqual(next, first, 'a walk that finished was handed out again')
    await next
  })

  it('walkTo reissued for the goal in flight with different options supersedes it', async function () {
    this.timeout(15000)
    this.slow(6000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    const first = human.walkTo(goal, { radius: 5 })
    const second = human.walkTo(goal, { radius: 0.1, faceAt })
    assert.notStrictEqual(second, first, 'a tighter radius joined the loose walk')
    await assert.rejects(first, { message: 'superseded' })
    assert.strictEqual(human.walkTo(goal, { radius: 0.1, faceAt: faceAt.clone() }), second)
    const dropped = human.walkTo(goal, { radius: 0.1 })
    assert.notStrictEqual(dropped, second, 'dropping faceAt joined the walk')
    await assert.rejects(second, { message: 'superseded' })
    const third = human.walkTo(goal, { radius: 0.1, faceAt })
    await assert.rejects(dropped, { message: 'superseded' })
    await third
    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - goal.x, p.z - goal.z) < 1, `stopped ${p} away from ${goal}`)
  })

  it('walkTo issued in the same turn as stop starts a fresh walk', async function () {
    this.timeout(15000)
    this.slow(6000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    const before = human.route
    const first = human.walkTo(goal)
    // Stop once this walk is under way rather than still planning.
    while (human.route === before) await once(bot, 'physicsTick')
    human.stop()
    const next = human.walkTo(goal)
    assert.notStrictEqual(next, first, 'the stopped walk was handed out again')
    await assert.rejects(first, { message: 'stopped' })
    await next
    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - goal.x, p.z - goal.z) < 1, `stopped ${p} away from ${goal}`)
  })

  it('walkTo resolves when the bot already stands in the goal block', async function () {
    this.timeout(15000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    await human.walkTo(spawnPos.offset(0.2, 0, -0.2), { faceAt })
    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - spawnPos.x, p.z - spawnPos.z) < 1, `walked off to ${p}`)
    const wantYaw = Math.atan2(-(faceAt.x - p.x), -(faceAt.z - p.z))
    const yawErr = Math.abs(Math.atan2(Math.sin(wantYaw - bot.entity.yaw), Math.cos(wantYaw - bot.entity.yaw)))
    assert.ok(yawErr < 2 * Math.PI / 180, `facing ${yawErr * 180 / Math.PI} deg off faceAt`)
  })

  it('a superseded walkTo stops searching instead of running out its think timeout', async function () {
    this.timeout(15000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    const realGetPath = bot.pathfinder.getPathFromTo.bind(bot.pathfinder)
    let slices = 0
    let stubbed = false
    // A search that only converges after many slices, standing in for one that runs out its think timeout.
    const SLICES = 400
    bot.pathfinder.getPathFromTo = (...args) => {
      if (stubbed) return realGetPath(...args)
      stubbed = true
      return {
        next: () => {
          slices++
          const result = { status: slices < SLICES ? 'partial' : 'timeout', path: [] }
          return { done: slices >= SLICES, value: { result } }
        }
      }
    }
    const first = human.walkTo(spawnPos.offset(0, 0, 6))
    await new Promise(resolve => setImmediate(resolve))
    const second = human.walkTo(spawnPos.offset(1, 0, 0))
    const atSupersede = slices
    await assert.rejects(first, /superseded/)
    await second
    bot.pathfinder.getPathFromTo = realGetPath
    assert.ok(slices - atSupersede <= 1, `superseded search ran ${slices - atSupersede} more slices`)
  })

  it('walkTo rejects with no path when the route ends under an unreachable goal', async function () {
    this.timeout(20000)
    this.slow(8000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    // The goal's column is a short walk away, but its level is 20 blocks up in the air.
    const above = goal.offset(0, 20, 0)
    await assert.rejects(human.walkTo(above), /no path/)
    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - above.x, p.z - above.z) < 1.5, `stopped at ${p}, did not walk under the goal`)
    assert.ok(Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) < 0.02, 'still moving')
  })

  it('a setback storm ends the walk and holds walkTo until the server has been quiet', async function () {
    this.timeout(15000)
    human.active = false
    const guarded = createHuman(bot, { seed: 7, setback: { hold: 400, quiet: 200 } })
    try {
      bot.entity.position = spawnPos.clone()
      await once(bot, 'physicsTick')
      const walk = guarded.walkTo(goal)
      for (let i = 0; i < 60 && !bot.controlState.forward; i++) await once(bot, 'physicsTick')
      assert.ok(bot.controlState.forward, 'the walk never started')
      for (let i = 0; i < 3; i++) bot.emit('forcedMove')
      await assert.rejects(walk, /setback/)
      assert.strictEqual(bot.controlState.forward, false, 'controls stay held through the storm')
      assert.strictEqual(guarded.held, true)
      await assert.rejects(guarded.walkTo(goal), /setback/)
      await assert.rejects(guarded.lookAt(faceAt), /setback/)
      await new Promise(resolve => setTimeout(resolve, 700))
      await once(bot, 'physicsTick')
      assert.strictEqual(guarded.held, false, 'the hold ends once the server has been quiet')
      await guarded.walkTo(spawnPos.offset(1, 0, 0))
    } finally {
      guarded.active = false
      human.active = true
    }
  })

  it('a walk whose plan finishes inside a hold rejects with setback', async function () {
    this.timeout(15000)
    human.active = false
    const guarded = createHuman(bot, { seed: 7, setback: { hold: 300, quiet: 100 } })
    try {
      bot.entity.position = spawnPos.clone()
      await once(bot, 'physicsTick')
      const walk = guarded.walkTo(goal)
      for (let i = 0; i < 3; i++) bot.emit('forcedMove')
      await assert.rejects(walk, /setback/)
      assert.strictEqual(bot.controlState.forward, false)
    } finally {
      guarded.active = false
      human.active = true
    }
  })

  it('a look begun before a setback storm rejects without rotating the head', async function () {
    this.timeout(15000)
    human.active = false
    const guarded = createHuman(bot, { seed: 7, setback: { hold: 300, quiet: 100 } })
    const look = bot.look
    let looks = 0
    try {
      bot.entity.position = spawnPos.clone()
      await once(bot, 'physicsTick')
      const pending = guarded.lookAt(faceAt)
      for (let i = 0; i < 3; i++) bot.emit('forcedMove')
      bot.look = (...args) => { looks++; return look.apply(bot, args) }
      await assert.rejects(pending, /setback/)
      for (let i = 0; i < 10; i++) await once(bot, 'physicsTick')
      assert.strictEqual(looks, 0, 'the head turned during the hold')
    } finally {
      bot.look = look
      guarded.active = false
      human.active = true
    }
  })

  it('walkTo walks to the closest reachable point before rejecting with no path', async function () {
    this.timeout(20000)
    this.slow(8000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    // Beyond the loaded chunk: the search ends without reaching it.
    await assert.rejects(human.walkTo(spawnPos.offset(0, 0, 60)), /no path/)
    const p = bot.entity.position
    assert.ok(p.z > spawnPos.z + 3, `stopped at ${p}, did not head for the goal`)
    assert.ok(human.route.length >= 2 && !human.route[human.route.length - 1].equals(spawnPos.offset(0, 0, 60)), 'route must end at the closest node, not the goal')
  })

  it('walkTo and lookAt reject at once while physics is disabled', async function () {
    this.timeout(20000)
    this.slow(8000)
    bot.entity.position = spawnPos.clone()
    await once(bot, 'physicsTick')
    const from = bot.entity.position.clone()
    const yaw = bot.entity.yaw
    bot.physicsEnabled = false
    const t0 = Date.now()
    try {
      await assert.rejects(human.walkTo(goal, { timeout: 60000 }), /physicsEnabled is false/)
      await assert.rejects(human.lookAt(faceAt), /physicsEnabled is false/)
    } finally {
      bot.physicsEnabled = true
    }
    // The point of the guard: the caller hears back now, not when the walk timeout expires.
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms to report physics was off`)
    assert.ok(bot.entity.position.distanceTo(from) < 0.01, `moved to ${bot.entity.position} with physics disabled`)
    assert.strictEqual(bot.entity.yaw, yaw, 'turned the head with physics disabled')

    // ...and the controller is still usable once physics comes back.
    await once(bot, 'physicsTick')
    await human.walkTo(goal)
    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - goal.x, p.z - goal.z) < 1, `stopped ${p} away from ${goal}`)
  })
})

describe('human walker on an island', function () {
  const spawnPos = new Vec3(8.5, 57, 2.5)
  const goal = new Vec3(8.5, 57, 12.5)

  let bot
  let server
  let human

  before(async () => {
    server = await newServer(server, trenchMap(Version), spawnPos, Version, true)
    bot = mineflayer.createBot({
      username: 'player',
      version: Version,
      port: ServerPort
    })
    await once(bot, 'chunkColumnLoad')
    bot.loadPlugin(pathfinder)
    human = createHuman(bot, { seed: 7 })
  })
  after(() => {
    human.active = false
    server.close()
  })

  it('walkTo drops three blocks into a trench and climbs the steps out', async function () {
    this.timeout(20000)
    this.slow(8000)
    await once(bot, 'physicsTick')
    await human.walkTo(goal, { timeout: 15000 })
    const p = bot.entity.position
    assert.ok(Math.hypot(p.x - goal.x, p.z - goal.z) < 1, `stopped ${p} away from ${goal}`)
    assert.strictEqual(p.y, goal.y)
    assert.ok(human.route.some(w => w.y === 54), `route ${human.route} did not go through the trench floor`)
    assert.ok(human.route[human.route.length - 1].equals(goal), 'route must end at the goal')
  })
})
