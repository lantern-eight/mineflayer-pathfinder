/* eslint-env mocha */

const assert = require('assert')
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { pathfinder, goals } = require('mineflayer-pathfinder')

const GATE = 900 // the type of a gate a hand opens
const node = (x, y, z, toPlace = []) => Object.assign(new Vec3(x, y, z), { toBreak: [], toPlace })
const click = (more = {}) => ({ x: 1, y: 64, z: 0, dx: 0, dy: 0, dz: 0, useOne: true, ...more })

// The real pathfinder on a bot that stands in front of a gate, with one step left: a click on it
function createBot (step, state) {
  const bot = new EventEmitter()
  bot.version = '1.16.5'
  bot.registry = require('minecraft-data')(bot.version)
  bot.entity = { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, effects: {}, attributes: {}, yaw: 0, pitch: 0 }
  bot.inventory = { items: () => [], slots: [] }
  bot.game = { gameMode: 'survival', minY: 0, height: 256 }
  bot.controlState = {}
  bot.setControlState = (control, state) => { bot.controlState[control] = state }
  bot.clearControlStates = () => { bot.controlState = {} }
  bot.blockAt = pos => {
    if (pos.floored().equals(new Vec3(1, 64, 0))) return { type: GATE, name: 'fence_gate', boundingBox: 'empty', getProperties: () => state }
    return pos.y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }
  }
  bot.look = async () => {}
  bot.physics = { simulatePlayer: () => {} }
  bot.clicks = 0
  bot.activateBlock = async () => { bot.clicks++ }
  pathfinder(bot)
  bot.pathfinder.movements.openable.add(GATE)
  let planned = false
  bot.pathfinder.getPathTo = () => {
    const path = planned ? [] : [node(1.5, 64, 0.5, [step])]
    planned = true
    return { status: 'success', path }
  }
  return bot
}

async function clicksOn (step, state) {
  const bot = createBot(step, state)
  bot.pathfinder.setGoal(new goals.GoalBlock(1, 64, 0))
  for (let i = 0; i < 5; i++) {
    bot.emit('physicsTick')
    await new Promise(resolve => setImmediate(resolve))
  }
  bot.pathfinder.setGoal(null)
  return bot.clicks
}

describe('a click on a gate', () => {
  it('is made to open a shut one, on either edition', async () => {
    assert.strictEqual(await clicksOn(click(), { open: false }), 1, 'Java')
    assert.strictEqual(await clicksOn(click(), { open_bit: 0 }), 1, 'Bedrock')
  })

  it('is not made to open an open one, on either edition', async () => {
    assert.strictEqual(await clicksOn(click(), { open: true }), 0, 'Java')
    assert.strictEqual(await clicksOn(click(), { open_bit: 1 }), 0, 'Bedrock, as a number')
    assert.strictEqual(await clicksOn(click(), { open_bit: true }), 0, 'Bedrock, as a boolean')
  })

  it('is made to shut an open one, when the step is there for that', async () => {
    assert.strictEqual(await clicksOn(click({ closing: true }), { open: true }), 1, 'Java')
    assert.strictEqual(await clicksOn(click({ closing: true }), { open_bit: 1 }), 1, 'Bedrock')
  })
})
