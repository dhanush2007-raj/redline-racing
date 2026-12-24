import { elevation, roadPose } from './elevation.js'
import { drapeRoad } from './roadmesh.js'
import { roadHeight, roadSpan } from './surface.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Simulation, tracks, LAPS, angle, DEFAULT_SENSITIVITY } from './simulation.js'

import * as T from './vendor/three.module.min.js'
import { bodyDamage, crush } from './deformation.js'
import { damageState, impactAt, accumulate } from './damage.js'

const run = (sim, seconds, actions = {}, trans = 'auto') => {
  const input = { gas: false, brake: false, left: false, right: false, hand: false, ...actions }
  for (let i = 0; i < seconds * 120; i++) sim.tick(1 / 120, input, { trans, sens: DEFAULT_SENSITIVITY })
}
test('automatic acceleration, braking, reverse and reset', () => {
  const s = new Simulation(tracks[0])
  s.cars = []
  run(s, 6, { gas: true })
  assert(s.p.speed > 27 && s.p.speed < 38)
  assert(s.p.gear >= 3)
  run(s, 5, { brake: true })
  assert(s.p.speed < 0)
  s.reset()
  assert.equal(s.p.speed, 0)
  assert.equal(s.p.gear, 1)
})
test('manual limiter, shifting and steering', () => {
  const s = new Simulation(tracks[0])
  s.cars = []
  run(s, 4, { gas: true }, 'manual')
  assert.equal(s.p.gear, 1)
  assert(s.p.speed * 3.6 < 69)
  s.gear(1)
  run(s, 1, { gas: true, right: true }, 'manual')
  assert(s.p.speed * 3.6 > 70 && s.p.yaw > 0)
  s.gear(-1)
  assert.equal(s.p.gear, 2)
})
for (const t of tracks.slice(0, 2))
  test(t.name + ' traffic stays in bounds and player hits barriers', () => {
    const s = new Simulation(t)
    let impacts = 0
    s.hit = () => impacts++
    for (let i = 0; i < 30; i++) {
      run(s, 1, { gas: true })
      // Road boundaries live in the local coordinates of each curved block.
      for (const car of [s.p, ...s.cars]) {
        if (car.hidden) continue
        if (s.city.outside(car.x, car.z)) {
          assert(Math.abs(s.city.region.nearest(car.x, car.z).offset) < 10)
          continue
        }
        if (s.city.bypass(car.x, car.z)) {
          assert(Math.abs(s.city.nearest(car.x, car.z).offset) < 10)
          continue
        }
        const { x, z } = s.city.local(car.x, car.z)
        assert(Math.abs(x) <= s.X + 10 && Math.abs(z) <= s.Z + 10)
        assert(
          Math.min(
            Math.abs(x - Math.round(x / s.stepX) * s.stepX),
            Math.abs(z - Math.round(z / s.stepZ) * s.stepZ),
          ) < 10,
        )
      }
    }
    assert(impacts > 0)
  })
for (const t of tracks.slice(2))
  test(t.name + ' start grid, lap wrap and finish', () => {
    const s = new Simulation(t)
    run(s, 2, { gas: true })
    assert.equal(s.p.progress, -45)
    run(s, 4, { gas: true })
    assert(s.p.progress > 0 && s.cars.every((c) => c.progress > 0))
    const { length, at } = s.road
    for (let i = 0; i <= 3; i++) {
      const point = at(-0.2)
      Object.assign(s.p, point, { progress: length * i - 0.2, speed: 20, turn: 0, side: 0 })
      run(s, 0.1)
      assert.equal(Math.floor(s.p.progress / length), i)
      assert.equal(!!s.finished, i === LAPS)
    }
  })

// Follow a look-ahead point using only the player's digital inputs, without teleporting.
for (const t of tracks.slice(2))
  test(t.name + ' completes three continuous laps in traffic', () => {
    const sim = new Simulation(t),
      p = sim.p
    for (let i = 0; i < 120 * 230 && !sim.finished; i++) {
      const goal = sim.road.at(p.progress + 6 + p.speed * 0.47)
      const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
      let target = 74
      for (let d = 0; d <= 120; d += 10) {
        const curvature =
          Math.abs(angle(sim.road.at(p.progress + d + 10).yaw - sim.road.at(p.progress + d - 10).yaw)) /
          20
        target = Math.min(target, Math.sqrt(10 / (curvature + 0.0005) + 23 * d))
      }
      const controls = {
        gas: p.speed < target,
        brake: p.speed > target + 1,
        left: diff < -0.007,
        right: diff > 0.007,
        hand: false,
      }
      sim.tick(1 / 120, controls, { trans: 'auto', sens: DEFAULT_SENSITIVITY })
    }
    assert(sim.finished)
    assert(sim.position >= 1 && sim.position <= 6)
    assert(sim.cars.every((c) => c.progress > sim.road.length))
  })

test('head-on hit stops at the wall without bounce, creep or automatic reverse', () => {
  const s = new Simulation(tracks[0])
  s.cars = []
  const p = s.p
  Object.assign(p, { z: -s.Z - 7.5, speed: 49, gear: 4 })
  const hits = []
  s.hit = (m, n) => hits.push([m, n])
  run(s, 0.15, { gas: true })
  const atImpact = p.z
  assert.equal(p.speed, 0)
  assert.equal(p.side, 0)
  assert.equal(p.reverse, false)
  assert.equal(hits.length, 1)
  assert.ok(hits[0][0] > 47)
  run(s, 2, { gas: true })
  assert.equal(p.z, atImpact)
  assert.equal(p.speed, 0)
  assert.equal(hits.length, 1)
  run(s, 1, { brake: true })
  assert(p.reverse && p.z > atImpact)
})
test('glancing impact removes normal velocity and reduces tangential energy', () => {
  const s = new Simulation(tracks[0])
  Object.assign(s.p, { speed: 28, side: 9 })
  s.wall(-1, 0, 0.15)
  assert.equal(Math.abs(s.p.side), 0)
  assert(s.p.speed > 20 && s.p.speed < 28)
  assert(s.p.scrape > 0)
})
test('rear end collision distributes momentum between both vehicles', () => {
  const s = new Simulation(tracks[0]),
    p = s.p
  p.speed = 20
  s.impact = 0
  const c = { x: p.x, z: p.z - 4.41, yaw: 0, speed: 4 }
  const initial = p.speed * s.spec.mass + c.speed * 1450
  s.collide(c)
  assert(Math.abs(c.speed - p.speed) < 1e-6)
  assert(c.speed > 4 && p.speed < 20)
  assert(Math.abs(p.speed * s.spec.mass + c.speed * 1450 - initial) < 1e-5)
  assert(p.z - c.z >= 4.479)
})
test('short handbrake input creates slip and transitions back to grip', () => {
  const s = new Simulation(tracks[0])
  s.cars = []
  Object.assign(s.p, { speed: 20, z: 3, gear: 2 })
  run(s, 20 / 120, { right: true })
  run(s, 36 / 120, { right: true, hand: true })
  run(s, 14 / 120, { right: true })
  run(s, 20 / 120)
  assert(s.p.slip > 0.2)
  run(s, 110 / 120)
  assert(s.p.slip < 0.04 && Math.abs(s.p.turn) < 0.12)
  assert(s.p.speed > 13)
})
test('steering changes lock progressively and recentres', () => {
  const s = new Simulation(tracks[0])
  s.cars = []
  run(s, 0.4, { left: true })
  assert(s.p.steer < -0.43)
  run(s, 1 / 120, { right: true })
  assert(s.p.steer < 0)
  run(s, 0.6)
  assert(Math.abs(s.p.steer) < 0.01)
})

test('damage uses normal closing speed, stays on the struck corner and accumulates', () => {
  const s = new Simulation(tracks[0])
  const p = s.p
  p.speed = 1.4
  s.wall(0, 1, 0.01)
  assert.equal(p.damage.events.length, 0)
  p.speed = 11
  s.wall(0, 1, 0.01)
  const mild = p.damage.events[0]
  p.speed = 32
  p.yaw = 0.35
  s.wall(0, 1, 0.01)
  const hard = p.damage.events[1]
  assert(hard.depth > mild.depth * 3)
  assert(hard.x < -0.7 && hard.nzLocal > 0.9)
  const dent = new T.Vector3()
  crush(dent, -0.8, 0.54, -2.24, hard)
  const left = dent.z
  crush(dent, 0.8, 0.54, -2.24, hard)
  assert(left > 0.4 && left > 5 * dent.z)
  assert.equal(crush(dent, 0.8, 0.54, 2, hard), 0)
  assert(p.damage.power < 1 && p.damage.aero < 1)
  assert(p.suspension.wheels[0].damage > p.suspension.wheels[1].damage)
  const skim = impactAt({ yaw: 0 }, false, 4, -1, 0, 31)
  assert(skim.depth < mild.depth)
  s.reset()
  assert.equal(p.damage.power, 1)
  assert.equal(p.damage.events.length, 0)
  assert(p.suspension.wheels.every((w) => !w.damage && !w.toe))
})

test('offset car collision damages opposite faces of both vehicles', () => {
  const s = new Simulation(tracks[0]),
    p = s.p
  const c = { x: p.x + 0.92, z: p.z - 4.42, yaw: 0, speed: 1 }
  p.speed = 26
  s.collide(c)
  assert(p.damage.front > 0 && p.damage.right > 0)
  assert(c.damage.rear > 0 && c.damage.left > 0)
  assert.equal(c.damage.front, 0)
})

test('deformation changes real vertices, isolates shared instances and restores the exact source', () => {
  const original = new T.BoxGeometry(1.8, 0.9, 4.48, 10, 6, 20)
  const body = new T.Group(),
    mesh = new T.Mesh(original),
    other = new T.Mesh(original)
  mesh.position.set(0, 0.55, 0)
  mesh.scale.x = -1
  body.add(mesh)
  const update = bodyDamage(body)
  const state = damageState()
  const hit = impactAt({ yaw: 0.31 }, false, 29, 0, 1, 7)
  accumulate(state, hit)
  const source = original.attributes.position.array.slice()
  update(state)
  const g = mesh.geometry
  assert.notEqual(g, original)
  const moved = g.attributes.position.array
  assert(moved.some((v, i) => Math.abs(v - source[i]) > 0.35))
  assert(g.attributes.normal.array.every(Number.isFinite))
  const after = moved.slice()
  update(state)
  assert.deepEqual(moved, after)
  accumulate(state, hit)
  update(state)
  assert.notDeepEqual(moved, after)
  for (let i = 0; i < 20; i++) accumulate(state, hit)
  update(state)
  assert(moved.every((v, i) => Math.abs(v - source[i]) < 0.9))
  assert.deepEqual(other.geometry.attributes.position.array, source)
  update(damageState())
  assert.equal(mesh.geometry, original)
  assert.deepEqual(mesh.geometry.attributes.position.array, source)
})

for (const track of [tracks[0], tracks[2]]) {
  test(track.model + ' settles after a bump, unloads a tire and transfers weight', () => {
    const s = new Simulation(track),
      sus = s.p.suspension
    const [fl, fr, rl, rr] = sus.wheels
    const hold = (ax, ay, down = 0) => {
      for (let n = 0; n < 360; n++) sus.integrate(1 / 120, ax, ay, down)
      const load = sus.wheels.reduce((sum, w) => sum + w.load, 0)
      assert(Math.abs(load - s.spec.mass * 9.81 - down) < 0.1)
    }
    hold(-8, 0)
    assert(sus.pitch < 0 && fl.load > fl.staticLoad && rr.load < rr.staticLoad)
    hold(6, 0)
    assert(sus.pitch > 0 && fl.load < fl.staticLoad && rl.load > rl.staticLoad)
    hold(0, 9)
    assert(sus.roll > 0 && fl.grip > fr.grip && rl.grip > rr.grip)
    if (track.race) {
      hold(0, 0, 12500)
      assert(sus.heave < -0.02 && rr.grip > rr.staticLoad)
    }
    sus.reset()
    fl.terrain = 0.042
    for (let n = 0; n < 6; n++) sus.integrate(1 / 120, 0, 0, 0)
    assert(fl.height > fr.height + 0.024)
    fl.terrain = -0.06
    sus.integrate(1 / 120, 0, 0, 0)
    assert.equal(fl.load, 0)
    assert.equal(fl.grip, 0)
    fl.terrain = 0
    hold(0, 0)
    assert(Math.abs(sus.heave) < 0.00001 && Math.abs(sus.roll) < 0.00001)
    for (const w of sus.wheels) assert(Math.abs(w.height) < 0.00001)
  })
}
test('curbs are sampled independently on both sides of the racing line', () => {
  const s = new Simulation(tracks[2])
  for (const sign of [1, -1]) {
    Object.assign(s.p, s.road.at(43, sign * 8.53))
    const sus = s.p.suspension
    sus.sample(s)
    for (const w of sus.wheels) {
      assert.equal(w.curb, w.side === sign)
      if (w.curb) assert(w.terrain > 0.028)
    }
  }
})

test('wing damage shifts aerodynamic grip away from the damaged axle', () => {
  const loadAtSpeed = (nz) => {
    const s = new Simulation(tracks[2]),
      p = s.p
    if (nz) accumulate(p.damage, impactAt({ yaw: 0 }, true, 31, 0, nz))
    s.cars = []
    s.countdown = 0
    for (let i = 0; i < 180; i++) {
      Object.assign(p, s.road.at(36), { speed: 67, gear: 6, turn: 0, side: 0 })
      run(s, 1 / 120)
    }
    return p.suspension.wheels.map((w) => w.load)
  }
  const clean = loadAtSpeed(0),
    nose = loadAtSpeed(1),
    tail = loadAtSpeed(-1)
  assert(nose[0] < clean[0] * 0.8 && tail[2] < clean[2] * 0.8)
  assert(nose[2] > tail[2] && tail[0] > nose[0])
})

for (const track of tracks.slice(0, 2)) {
  test(track.name + ' maps lane positions back to the correct block and keeps the bypass open', () => {
    const sim = new Simulation(track),
      city = sim.city
    for (let x = -sim.X; x <= sim.X; x += 25)
      for (let z = -sim.Z; z <= sim.Z; z += 17) {
        const q = city.world(x, z),
          b = city.local(q.x, q.z)
        assert(Math.hypot(x - b.x, z - b.z) < 1e-8)
      }
    for (let s = 0; s <= city.length; s += 2) {
      const q = city.at(s)
      city.wall(q.x, q.z, () => assert.fail('Barrier in scenic lane at ' + s))
    }
    for (const side of [1, -1]) {
      const q = city.at(190, side * 10),
        hits = []
      city.wall(q.x, q.z, (x, z, d) => hits.push({ x, z, d }))
      assert.equal(hits.length, 1)
      assert(hits[0].d > 0.8 && hits[0].d < 1.4)
      assert((hits[0].x * Math.cos(q.yaw) + hits[0].z * Math.sin(q.yaw)) * side < -0.95)
    }
  })

  for (const id of ['sprint', 'trap', 'drift', 'street', 'pass'])
    test(track.name + ' completes ' + id + ' using normal driving controls', () => {
      const sim = new Simulation(track),
        p = sim.p
      const events = sim.challenges
      events.start(id)
      const race = events.run.event.route,
        city = race || sim.city,
        gateCount = events.run.gates?.length
      const start = sim.rivals.map((c) => c.progress)
      run(sim, 0.3)
      if (race) {
        assert.deepEqual(
          start,
          sim.rivals.map((c) => c.progress),
        )
        assert.equal(events.run.rank, 4)
      }
      assert.equal(events.run.elapsed, 0)
      let gates = 0
      sim.cue = (type) => {
        if (type === 'gate') gates++
      }
      for (let i = 0; i < 120 * (id === 'pass' ? 510 : 110) && !events.result; i++) {
        const a = city.nearest(p.x, p.z)
        const goal = city.at(a.s + 5 + p.speed * 0.44)
        const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
        let target = id === 'drift' ? 21 : 51
        for (let d = 0; d < 90; d += 5) {
          const bend = Math.abs(angle(city.at(a.s + d + 10).yaw - city.at(a.s + d - 10).yaw)) / 20
          target = Math.min(target, Math.sqrt(8.2 / (bend + 0.0005) + 14 * d))
        }
        if (id === 'trap') target = 55
        if (id === 'drift') target = Math.max(target, 16)
        const hand = id === 'drift' && i % 327 < 43 && p.speed > 12
        run(sim, 1 / 120, {
          gas: p.speed < target,
          brake: p.speed > target + 1,
          left: diff < -0.015,
          right: diff > 0.015,
          hand,
        })
      }
      assert(events.result)
      assert(events.result.stars >= 1)
      if (race) {
        assert.equal(gates, gateCount - 1)
        assert(events.result.value >= 1 && events.result.value <= 4)
        assert(sim.rivals.every((c, i) => c.hidden && c.progress > start[i]))
        assert(sim.cars.every((c) => c.hidden === (c.rival != null)))
      }
      if (id === 'sprint') assert.equal(gates, 11)
      if (id === 'drift') assert(sim.time >= 45)
      assert(!events.run)
      sim.reset()
      assert(!events.result)
    })
}
test('gates reject backward passes and recovery cancels an active attempt', () => {
  const s = new Simulation(tracks[0]),
    c = s.challenges
  c.start('sprint')
  const q = c.gate
  c.lastX = q.x + Math.sin(q.yaw)
  c.lastZ = q.z - Math.cos(q.yaw)
  Object.assign(s.p, q, { x: q.x - 0.5 * Math.sin(q.yaw), z: q.z + 0.5 * Math.cos(q.yaw) })
  c.tick(1 / 120)
  assert.equal(c.run.index, 0)
  s.reset()
  assert(!c.run)
})

for (const t of tracks.slice(0, 2))
  test(t.name + ' responds to steering when pinned after the first bends', () => {
    const s = new Simulation(t)
    run(s, 19, { gas: true })
    const { x, z } = s.p
    run(s, 3, { gas: true, left: true })
    run(s, 3, { gas: true })
    assert(Math.hypot(s.p.x - x, s.p.z - z) > 10)
    assert(s.p.speed > 2)
  })

for (const track of tracks.slice(0, 2)) {
  test(track.name + ' has two open western entrances, continuous grades and covered tunnels', () => {
    const s = new Simulation(track),
      c = s.city,
      r = c.region
    assert(r.length > 10000)
    assert(Math.max(...r.path.map((q) => q.y)) > 125)
    for (const reverse of [false, true]) {
      const a = r.at(reverse ? r.length : 0),
        b = c.world(-c.X, reverse ? c.sz : -c.sz)
      assert(Math.hypot(a.x - b.x, a.z - b.z, a.y) < 0.01)
    }
    for (let i = 0; i < r.path.length; i += 4) {
      const q = r.path[i]
      assert(Math.abs(q.grade) < 0.13)
      for (const offset of [-6, 0, 6]) {
        const point = r.at(q.s, offset)
        const a = r.nearest(point.x, point.z)
        assert(Math.abs(a.s - q.s) < 0.25)
        assert(Math.abs(a.offset - offset) < 0.05)
        c.wall(point.x, point.z, () => assert.fail('Blocked at ' + q.s))
      }
    }
    for (const [a, b] of r.tunnels) {
      s.challenges.launch((a + b) * 0.5 * r.length, r)
      assert(s.tunnel)
      const y = s.p.y
      s.reset()
      assert(Math.abs(y - s.p.y) < 0.1)
      s.challenges.launch((b + 0.005) * r.length, r)
      assert(!s.tunnel)
    }
    s.challenges.start('pass')
    s.reset()
    assert(s.cars.every((c) => c.hidden === (c.rival != null)))
  })
}
test('weather fronts and daylight follow driving time and support manual overrides', () => {
  const c = new Simulation(tracks[0]).climate
  const start = c.hour
  assert.equal(c.day, 0)
  const states = new Set()
  for (let i = 0; i < 480; i++) {
    c.tick(1, {})
    states.add(c.label.split(' · ')[1])
    if (i === 80) assert(c.rain > 0.9 && c.wet > 0.9 && c.day === 1)
    if (i === 202) assert(c.rain === 0 && c.wet < 0.04)
  }
  assert.equal(states.size, 4)
  assert(Math.abs(c.hour - start) < 1e-6)
  c.tick(10, { daytime: 'day', weather: 'rain' })
  assert(c.hour === 12 && c.rain === 1 && c.wet > 0.9)
  c.tick(1, { daytime: 'night', weather: 'clear' })
  assert(c.hour === 23 && c.rain === 0 && c.wet > 0.5)
})

test('street patches wrap smoothly, repeat at the same location and are shallower on circuits', () => {
  let high = 0,
    low = 0
  for (let j = -48; j < 48; j++)
    for (let i = -48; i < 48; i++) {
      const x = i * 1.25,
        z = j * 1.25
      const value = roadHeight(x, z, false)
      high = Math.max(high, value)
      low = Math.min(low, value)
      assert.equal(value, roadHeight(x + roadSpan, z - roadSpan, false))
      assert(Math.abs(value) < 0.026)
      assert(Math.abs(roadHeight(x, z, true)) <= Math.abs(value) * 0.25)
    }
  assert(high > 0.009 && low < -0.009)
  assert(Math.abs(roadHeight(-0.001, 2, false) - roadHeight(0.001, 2, false)) < 0.0001)
})

for (const track of tracks) {
  test(track.name + ' suspension responds to uneven pavement, settles at rest and resets', () => {
    const sim = new Simulation(track)
    const sus = sim.p.suspension
    let bounce = 0,
      tilt = 0
    for (let i = 0; i < 1600; i++) {
      const pose = sim.race ? sim.road.at(i * 0.23) : sim.city.pose(0, i * 0.23 - 200, 0)
      Object.assign(sim.p, pose)
      sim.locate()
      sus.sample(sim)
      sus.integrate(1 / 120, 0, 0, 0)
      const { lift, pitch, roll } = sus.motion
      bounce = Math.max(bounce, Math.abs(lift))
      tilt = Math.max(tilt, Math.abs(pitch), Math.abs(roll))
    }
    assert(bounce > (sim.race ? 0.001 : 0.004) && bounce <= 0.024)
    assert(tilt > 0.0006 && tilt <= 0.008)
    for (let i = 0; i < 320; i++) sus.integrate(1 / 120, 0, 0, 0)
    for (const value of Object.values(sus.motion)) assert(Math.abs(value) < 1e-6)
    sus.reset()
    assert.deepEqual(sus.motion, { lift: 0, pitch: 0, roll: 0 })
  })
}

for (const track of tracks.slice(0, 2)) {
  test(track.name + ' excludes trees at junctions, curved roads and both connecting routes', () => {
    const { city, stepX, stepZ } = new Simulation(track)
    const nearCrossing = city.world(12, stepZ - 7)
    assert(!city.clearForTree(nearCrossing.x, nearCrossing.z))
    const inland = city.world(stepX / 2, stepZ / 2)
    assert(city.clearForTree(inland.x, inland.z))
    for (const line of city.lines)
      for (let i = 1; i < line.length; i += 11) {
        const a = line[i - 1],
          b = line[i]
        const yaw = Math.atan2(b.x - a.x, a.z - b.z)
        for (const side of [-1, 1]) {
          const x = (a.x + b.x) / 2 + side * 10 * Math.cos(yaw)
          const z = (a.z + b.z) / 2 + side * 10 * Math.sin(yaw)
          assert(!city.clearForTree(x, z))
        }
      }
  })
}

test('default steering responds faster while retaining finer control at speed', () => {
  const tap = (speed, sens) => {
    const s = new Simulation(tracks[1])
    s.cars = []
    s.p.speed = speed
    for (let i = 0; i < 12; i++) s.tick(1 / 120, { right: true }, { sens, trans: 'auto' })
    return s.p.steer
  }
  assert(tap(10) > tap(10, 50))
  assert(tap(10, 30) < tap(10, 50))
  assert(tap(40) < tap(10) * 0.25)
  assert(tap(40) / tap(40, 50) < tap(10) / tap(10, 50))
})

test('undulations follow the same grade in either direction and are milder on circuits', () => {
  let low = 0,
    high = 0
  for (let z = -200; z <= 200; z += 2) {
    const pose = { x: 3, z, yaw: 0, speed: 30 }
    const surface = roadPose({}, pose, false)
    const back = roadPose({}, { ...pose, yaw: Math.PI }, false)
    low = Math.min(low, surface.y)
    high = Math.max(high, surface.y)
    assert(Math.abs(surface.y - elevation(3, z)) < 1e-8)
    assert(Math.abs(surface.grade + back.grade) < 1e-8)
    assert(Math.abs(surface.grade) < 0.035)
    assert(Math.abs(surface.normalAccel - back.normalAccel) < 1e-8)
    assert(Math.abs(elevation(3, z, true)) <= Math.abs(surface.y) * 0.5 + 1e-8)
    const h = 0.01,
      ahead = elevation(3, z - h),
      behind = elevation(3, z + h)
    assert(Math.abs((ahead - behind) / (2 * h) - surface.grade) < 1e-6)
    assert(Math.abs((900 * (ahead + behind - 2 * surface.y)) / (h * h) - surface.normalAccel) < 1e-4)
  }
  assert(high - low > 0.5)
})

test('vertical curvature unloads the tyres over crests and compresses the suspension in dips', () => {
  const sim = new Simulation(tracks[1]),
    p = sim.p,
    sus = p.suspension
  const load = () => sus.wheels.reduce((sum, w) => sum + w.load, 0)
  const weight = load()
  let crest = false,
    dip = false
  for (let i = 0; i < 300; i++) {
    Object.assign(p, sim.city.region.at(45 + i, 2.4), { speed: 32 })
    sus.sample(sim)
    if (Math.abs(p.normalAccel) < 0.65) continue
    // Hold the local curvature until the dynamic wheel loads settle.
    for (let j = 0; j < 360; j++) sus.integrate(1 / 120, 0, 0, 0)
    const moving = load(),
      height = sus.heave
    p.speed = 0
    sus.sample(sim)
    for (let j = 0; j < 360; j++) sus.integrate(1 / 120, 0, 0, 0)
    assert(Math.abs(load() - weight) < 1)
    if (moving < weight * 0.94 && height > sus.heave) crest = true
    if (moving > weight * 1.06 && height < sus.heave) dip = true
    if (crest && dip) break
  }
  assert(crest && dip)
})

test('road mesh tracks the elevation under each lane and preserves paint coordinates', () => {
  const g = new T.BufferGeometry()
  g.setAttribute(
    'position',
    new T.Float32BufferAttribute([-10, 0, 20, 10, 0, 20, -10, 0, 17, 10, 0, 17], 3),
  )
  g.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
  drapeRoad(g)
  const { position, normal, uv } = g.attributes
  assert(position.count > 4)
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i),
      z = position.getZ(i)
    assert(Math.abs(position.getY(i) - elevation(x, z)) < 1e-6)
    assert(normal.getY(i) > 0.99)
    assert(Math.abs(uv.getX(i) * 20 - 10 - x) < 1e-6)
  }
})
