/* eslint-env mocha */

const assert = require('assert')
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { Physics, PlayerState } = require('prismarine-physics')
const { pathfinder, goals } = require('mineflayer-pathfinder')

const VERSION = '1.21.4'

// A bot at the eave of a roof, ten blocks over the ground. The roof is stone north of z = 0, and along its south side runs a
// row of `edge`, whose low side is half a block high. The bot has the game's own physics and no server, and the clock is the
// test's: a tick is 50 ms.
function onEave (edge, properties, z) {
  const registry = require('minecraft-data')(VERSION)
  const Block = require('prismarine-block')(VERSION)
  const edgeState = Block.fromProperties(edge, properties, 0).stateId
  const world = {
    getBlock (pos) {
      const at = pos.floored()
      let state = at.y < 50 || (at.y === 60 && at.z < 0) ? registry.blocksByName.stone.defaultState : 0
      if (at.y === 60 && at.z === 0) state = edgeState
      const b = Block.fromStateId(state, 0)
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
    physics: Physics(registry, world),
    entity: {
      position: new Vec3(0.5, 60.5, z),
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
  bot.look = async yaw => { bot.entity.yaw = yaw }
  bot.lookAt = async () => {}
  pathfinder(bot)
  bot.pathfinder.movements.canDig = false
  bot.on('physicsTick', () => {
    const state = new PlayerState(bot, { ...bot.controlState })
    bot.physics.simulatePlayer(state, world).apply(bot)
  })
  return bot
}

describe('starting on the edge of a low block', () => {
  const realNow = performance.now
  let clock
  beforeEach(() => {
    clock = 0
    performance.now = () => (clock += 0.02)
  })
  afterEach(() => { performance.now = realNow })

  const stairs = ['oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false }]
  const slab = ['oak_slab', { type: 'bottom', waterlogged: false }]
  // The middle of the bot is over the open air beside the block it stands on, as after it leaned out to place one.
  for (const [edge, z] of [[stairs, 0.9], [stairs, 1.1], [stairs, 1.25], [slab, 1.1], [slab, 1.25]]) {
    it(`walks back onto the roof from ${edge[0]}, from z = ${z}`, async () => {
      const bot = onEave(...edge, z)
      const statuses = []
      bot.on('path_update', ({ status }) => statuses.push(status))
      bot.pathfinder.setGoal(new goals.GoalBlock(0, 61, -2))
      for (let tick = 0; tick < 80 && bot.pathfinder.goal; tick++) {
        clock = (tick + 1) * 50
        bot.emit('physicsTick')
        await new Promise(resolve => setImmediate(resolve))
      }
      assert.strictEqual(bot.pathfinder.goal, null, `the bot is at ${bot.entity.position}: ${statuses}`)
      assert.ok(bot.entity.position.y >= 61, `the bot is at ${bot.entity.position}`)
    })
  }

  it('puts a block down against the one it stands on, and not against the air under it', () => {
    const bot = onEave(...stairs, 1.25)
    const { movements } = bot.pathfinder
    movements.countScaffoldingItems = () => 8
    const { status, path } = bot.pathfinder.getPathTo(movements, new goals.GoalBlock(0, 61, 2))
    assert.strictEqual(status, 'success')
    const [{ toPlace: [place] }] = path
    assert.strictEqual(bot.blockAt(new Vec3(place.x, place.y, place.z)).name, 'oak_stairs')
  })
})
