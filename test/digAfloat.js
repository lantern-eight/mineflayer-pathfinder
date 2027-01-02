/* eslint-env mocha */

const assert = require('assert')
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { Physics, PlayerState } = require('prismarine-physics')
const { pathfinder, goals } = require('mineflayer-pathfinder')

const VERSION = '1.21.4'
const SURFACE = 73 // the first cell over the water
const DIG_TICKS = 75

// A pool in the dirt with a bank three blocks high, with or without a roof of ice on the water
const pool = ({ bottom, roof }) => (x, y, z) => {
  if (x < 0 || x > 4 || z < 0 || z > 4 || y < bottom) return y < SURFACE + 3 ? 'dirt' : 'air'
  if (y < SURFACE) return 'water'
  return roof && y === SURFACE ? 'ice' : 'air'
}

// A bot in the water, its feet at the height `y`, with the game's own physics and no server. Its digs wait in `bot.digs` until
// they are finished.
function swimmer (blocks, y) {
  const registry = require('minecraft-data')(VERSION)
  const Block = require('prismarine-block')(VERSION)
  const changed = new Map()
  const world = {
    getBlock (pos) {
      const at = pos.floored()
      const name = changed.get(at.toString()) ?? blocks(at.x, at.y, at.z)
      const { defaultState, minStateId } = registry.blocksByName[name]
      const b = Block.fromStateId(name === 'water' ? minStateId : defaultState, 0) // a source block
      b.position = at
      return b
    }
  }
  const bot = new EventEmitter()
  bot.setMaxListeners(0)
  Object.assign(bot, {
    version: VERSION,
    registry,
    game: { gameMode: 'survival', minY: 0, height: 256 },
    inventory: { items: () => [], slots: [] },
    entities: {},
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    controlState: {},
    digs: [],
    physics: Physics(registry, world),
    entity: {
      position: new Vec3(0.5, y, 2.5),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      height: 1.8,
      eyeHeight: 1.62,
      onGround: false,
      isInWater: true,
      isInLava: false,
      isInWeb: false,
      isCollidedHorizontally: false,
      isCollidedVertically: false,
      elytraFlying: false,
      effects: {},
      attributes: {}
    }
  })
  bot.blockAt = pos => world.getBlock(pos)
  bot.setControlState = (control, state) => { bot.controlState[control] = state }
  bot.getControlState = control => bot.controlState[control] === true
  bot.clearControlStates = () => {
    for (const control of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) bot.controlState[control] = false
  }
  bot.clearControlStates()
  bot.look = async yaw => { bot.entity.yaw = yaw }
  bot.lookAt = async () => {}
  bot.dig = block => new Promise(resolve => {
    bot.digs.push({
      finish () {
        changed.set(block.position.toString(), block.name === 'ice' ? 'water' : 'air')
        bot.emit('blockUpdate', block, bot.blockAt(block.position))
        bot.emit('diggingCompleted', block)
        resolve()
      }
    })
  })
  bot.stopDigging = () => {}
  pathfinder(bot)
  bot.on('physicsTick', () => {
    const state = new PlayerState(bot, { ...bot.controlState })
    bot.physics.simulatePlayer(state, world).apply(bot)
  })
  return bot
}

describe('a bot that digs while it swims', () => {
  const realNow = performance.now
  let clock
  beforeEach(() => {
    clock = 0
    performance.now = () => (clock += 0.2)
  })
  afterEach(() => { performance.now = realNow })

  // Walks to the goal, or until it has dug from the water `most` times. Each dig takes DIG_TICKS, and what the bot did while it
  // dug from the water is told: how far it sank, how many ticks its eyes were under water, and whether it stood at the end.
  async function digs (bot, goal, most = Infinity) {
    const settle = () => new Promise(resolve => setImmediate(resolve))
    const tick = async () => {
      await settle()
      bot.emit('physicsTick')
      await settle()
      clock = Math.floor(clock / 50 + 1) * 50
    }
    const inWater = height => bot.blockAt(bot.entity.position.offset(0, height, 0)).name === 'water'
    const seen = []
    bot.pathfinder.setGoal(goal)
    for (let i = 0; i < 1500 && bot.pathfinder.goal && seen.length < most; i++) {
      const dig = bot.digs.shift()
      if (!dig || !bot.entity.isInWater) {
        if (dig) dig.finish()
        await tick()
        continue
      }
      const from = bot.entity.position.y
      const afloat = { sank: 0, eyesWet: 0 }
      for (let i = 0; i < DIG_TICKS; i++) {
        await tick()
        afloat.sank = Math.max(afloat.sank, from - bot.entity.position.y)
        if (inWater(bot.entity.eyeHeight)) afloat.eyesWet++
      }
      afloat.stands = bot.entity.onGround
      seen.push(afloat)
      dig.finish()
    }
    assert.ok(seen.length > 0, 'it dug from the water')
    return seen
  }

  it('keeps its head out by a bank over deep water', async () => {
    const bot = swimmer(pool({ bottom: 63 }), 71.4)
    for (const { sank, eyesWet } of await digs(bot, new goals.GoalBlock(-3, SURFACE, 2))) {
      assert.ok(sank < 1, `it sank ${sank.toFixed(1)} blocks`)
      assert.ok(eyesWet < 10, `its eyes were under water for ${eyesWet} ticks`)
    }
    assert.strictEqual(bot.entity.position.floored().toString(), `(-3, ${SURFACE}, 2)`)
    assert.strictEqual(bot.controlState.jump, false)
  })

  it('stands in water one block deep', async () => {
    const bot = swimmer(pool({ bottom: SURFACE - 1 }), SURFACE - 0.6)
    for (const { stands, eyesWet } of await digs(bot, new goals.GoalBlock(-3, SURFACE, 2))) {
      assert.deepStrictEqual({ stands, eyesWet }, { stands: true, eyesWet: 0 })
    }
  })

  it('keeps its depth under a roof over deep water', async () => {
    const bot = swimmer(pool({ bottom: 63, roof: true }), 71.1)
    const [{ sank }] = await digs(bot, new goals.GoalBlock(0, SURFACE, 2), 1)
    assert.ok(sank < 1, `it sank ${sank.toFixed(1)} blocks`)
  })

  it('sinks to the bottom under a roof it can reach from there', async () => {
    const bot = swimmer(pool({ bottom: 70, roof: true }), 71.1)
    const [{ stands }] = await digs(bot, new goals.GoalBlock(0, SURFACE, 2), 1)
    assert.strictEqual(stands, true)
  })

  it('keeps its depth out of reach of both the top of the water and the bottom', async () => {
    const bot = swimmer(pool({ bottom: 61 }), 67.5)
    const [{ sank }] = await digs(bot, new goals.GoalBlock(-3, 67, 2), 1)
    assert.ok(sank < 1, `it sank ${sank.toFixed(1)} blocks`)
  })
})
