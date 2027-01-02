/* eslint-env mocha */

const assert = require('assert')
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { Physics, PlayerState } = require('prismarine-physics')
const { pathfinder, goals } = require('mineflayer-pathfinder')

const VERSION = '1.21.4'
const TURN = 0.15 // how far the head turns in a tick, in radians

// A bot at the rim of a cliff of dirt, x = 1 and on being air all the way down, with the game's own physics and no server. Its
// digs wait in `bot.digs` until they are finished.
function onRim (x) {
  const registry = require('minecraft-data')(VERSION)
  const Block = require('prismarine-block')(VERSION)
  const gone = new Set()
  const world = {
    getBlock (pos) {
      const at = pos.floored()
      const dirt = at.x <= 0 && at.y <= 69 && !gone.has(at.toString())
      const b = Block.fromStateId(dirt ? registry.blocksByName.dirt.defaultState : 0, 0)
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
      position: new Vec3(x, 70, 0.5),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      height: 1.8,
      onGround: true,
      isInWater: false,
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
  let facing = 0
  bot.look = async yaw => { facing = yaw }
  bot.lookAt = async () => {}
  bot.dig = block => new Promise(resolve => {
    bot.digs.push({
      position: block.position,
      finish () {
        gone.add(block.position.toString())
        bot.emit('blockUpdate', block, bot.blockAt(block.position))
        bot.emit('diggingCompleted', block)
        resolve()
      }
    })
  })
  bot.stopDigging = () => {}
  pathfinder(bot)
  bot.on('physicsTick', () => {
    const left = Math.atan2(Math.sin(facing - bot.entity.yaw), Math.cos(facing - bot.entity.yaw))
    bot.entity.yaw += Math.sign(left) * Math.min(TURN, Math.abs(left))
    const state = new PlayerState(bot, { ...bot.controlState })
    bot.physics.simulatePlayer(state, world).apply(bot)
  })
  return bot
}

describe('a way down through the block that holds the bot up by its edge', () => {
  const realNow = performance.now
  let clock
  beforeEach(() => {
    clock = 0
    performance.now = () => (clock += 0.02)
  })
  afterEach(() => { performance.now = realNow })

  for (const x of [1.27, 1.15]) {
    it(`is dug from the middle of it, from x = ${x}`, async () => {
      const bot = onRim(x)
      bot.pathfinder.setGoal(new goals.GoalBlock(0, 67, 0))
      const dug = []
      for (let tick = 0; tick < 400; tick++) {
        const dig = bot.digs.shift()
        if (dig) {
          dug.push(dig.position.toString())
          assert.ok(bot.entity.position.x <= 0.7, `${dug[dug.length - 1]} is dug from x = ${bot.entity.position.x}`)
          dig.finish()
        }
        bot.emit('physicsTick')
        await new Promise(resolve => setImmediate(resolve))
        clock = (tick + 1) * 50
      }
      assert.ok(dug.includes('(0, 69, 0)'), `it dug ${dug}`)
      assert.strictEqual(bot.pathfinder.goal, null)
      assert.strictEqual(bot.entity.position.y, 67)
    })
  }
})
