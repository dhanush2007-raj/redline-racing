import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  Simulation,
  tracks,
  LAPS,
  angle,
  DEFAULT_SENSITIVITY,
  DEFAULT_STEER_ANGLE,
  AUTO_STEER_ANGLE,
  AUTO_WHEEL_DEG,
  RACE_TIME_LIMITS,
  idmAccel,
  pickCircuitLane,
  POLICE_CRASH_THRESHOLD,
  POLICE_PURSUIT_SECONDS,
} from './simulation.js'
import { elevation, roadPose } from './elevation.js'
import { inferSmartRival, getSmartRivalModel, extractRivalFeatures, RIVAL_INPUT_DIM, RIVAL_HIDDEN_DIM } from './ml-rival.js'
import {
  getPoliceModel,
  inferPolicePolicy,
  computePursuitPlan,
  computePatrolPlan,
  extractPoliceFeatures,
  nextCityIntersection,
  hasPoliceLineOfSight,
  assignPoliceRoles,
  POLICE_INPUT_DIM,
  POLICE_HIDDEN_DIM,
  POLICE_SEARCH_SECONDS,
} from './police-ai.js'
import { createPoliceFleet } from './police-visual.js'
import { environment } from './scenery.js'
import { contactShadows } from './contact.js'
import { vehicle } from './vehicles.js'
import { Lite } from './lite.js'
import * as T from './vendor/three.module.min.js'
import { GLTFLoader } from './vendor/GLTFLoader.js'
import { MeshoptDecoder } from './vendor/meshopt_decoder.module.js'
import { bodyDamage } from './deformation.js'
import { damageState, impactAt, accumulate } from './damage.js'

const repoDir = path.dirname(fileURLToPath(import.meta.url))

const stepSim = (sim, seconds, input = {}, settings = {}) => {
  const fullIn = { gas: false, brake: false, left: false, right: false, hand: false, ...input }
  const fullSet = { trans: 'auto', sens: DEFAULT_SENSITIVITY, ...settings }
  for (let i = 0; i < Math.round(seconds * 120); i++) sim.tick(1 / 120, fullIn, fullSet)
}

test('spatial grid nearest() matches brute-force exactly on circuits, city bypasses and mountain routes', () => {
  for (const track of tracks.slice(2)) {
    const sim = new Simulation(track)
    const { points, length } = sim.road
    const brute = (x, z) => {
      let min = Infinity,
        p
      for (const a of points) {
        const d = (x - a.x) ** 2 + (z - a.z) ** 2
        if (d < min) {
          min = d
          p = a
        }
      }
      const dx = x - p.x,
        dz = z - p.z
      return {
        s: (((p.s + dx * Math.sin(p.yaw) - dz * Math.cos(p.yaw)) % length) + length) % length,
        offset: dx * Math.cos(p.yaw) + dz * Math.sin(p.yaw),
        yaw: p.yaw,
      }
    }
    for (let i = 0; i < 160; i++) {
      const base = points[(i * 7) % points.length]
      const off = ((i % 7) - 3) * 35 // includes on-track AND >90m far off-track queries
      const x = base.x + Math.cos(base.yaw) * off
      const z = base.z + Math.sin(base.yaw) * off
      const got = sim.road.nearest(x, z)
      const exp = brute(x, z)
      assert(Math.abs(got.offset - exp.offset) < 1e-9)
      assert(Math.abs(angle(got.yaw - exp.yaw)) < 1e-9)
    }
  }
  for (const track of tracks.slice(0, 2)) {
    const sim = new Simulation(track)
    for (const road of [sim.city, sim.city.region]) {
      for (let i = 0; i < 80; i++) {
        const base = road.path[(i * 19) % road.path.length]
        const off = ((i % 5) - 2) * 45
        const x = base.x + Math.cos(base.yaw) * off
        const z = base.z + Math.sin(base.yaw) * off
        const got = road.nearest(x, z)
        let best = Infinity,
          p
        for (const a of road.path) {
          const d = (a.x - x) ** 2 + (a.z - z) ** 2
          if (d < best) {
            best = d
            p = a
          }
        }
        let s = p.s + (x - p.x) * Math.sin(p.yaw) - (z - p.z) * Math.cos(p.yaw)
        if (road === sim.city.region) s = Math.max(0, Math.min(road.length, s))
        const expAt = road.at(s)
        const expOff = (x - expAt.x) * Math.cos(expAt.yaw) + (z - expAt.z) * Math.sin(expAt.yaw)
        assert(Math.abs(got.offset - expOff) < 1e-8)
      }
    }
  }
})

test('IDM traffic handles edge cases safely, brakes for bumper gaps and preserves contact stops', () => {
  // Edge cases: zero/negative gap, zero desired speed, huge closing rate
  for (const [v, v0, gap, dv] of [
    [15, 15, 0, 15],
    [20, 18, -3, 30],
    [0, 0, 0.01, 0],
    [12, 14, 100, 0],
    [10, 15, 4, -8],
  ]) {
    const acc = idmAccel(v, v0, gap, dv)
    assert(Number.isFinite(acc))
    assert(acc >= -9 && acc <= 3)
  }
  // Oncoming vehicle (larger dv) triggers stronger deceleration than same-direction vehicle at same gap
  const sameDir = idmAccel(14, 15, 16, 2)
  const oncoming = idmAccel(14, 15, 16, 28)
  assert(oncoming < sameDir)

  // Live traffic car approaching stopped player directly ahead in its own lane brakes smoothly without reversing
  const sim = new Simulation(tracks[0])
  const c = sim.cars.find((car) => !car.hidden && !car.country && car.rival == null)
  assert(c)
  c.speed = 14
  c.cruise = 14
  const probe = { ...c }
  c.follow(probe, 1.0) // exact point 14 m ahead along c's curved street lane
  sim.p.x = probe.x
  sim.p.z = probe.z
  sim.p.yaw = probe.yaw
  sim.p.speed = 0
  stepSim(sim, 1.5, {})
  assert(c.speed >= 0 && c.speed < 4)

  // Contact flag forces deceleration toward zero
  c.speed = 10
  c.contact = 0.5
  stepSim(sim, 0.3, {})
  assert(c.speed < 8 && c.speed >= 0)
})

test('far-traffic 10 Hz throttling keeps distant city cars moving and strictly in bounds', () => {
  const sim = new Simulation(tracks[0])
  const farCars = sim.cars.filter(
    (c) => !c.hidden && !c.country && c.rival == null && Math.hypot(c.x - sim.p.x, c.z - sim.p.z) > 260,
  )
  assert(farCars.length > 0)
  const initialPaths = farCars.map((c) => c.path)
  stepSim(sim, 2, {})
  let moved = 0
  for (let i = 0; i < farCars.length; i++) {
    const car = farCars[i]
    if (Math.abs(car.path - initialPaths[i]) > 0.5) moved++
    if (!sim.city.outside(car.x, car.z) && !sim.city.bypass(car.x, car.z)) {
      const { x, z } = sim.city.local(car.x, car.z)
      assert(Math.abs(x) <= sim.X + 10 && Math.abs(z) <= sim.Z + 10)
    }
  }
  assert(moved === farCars.length)
})

test('circuit pickCircuitLane avoids oscillation and brakes when boxed in; rival settings scale pace', () => {
  const sim = new Simulation(tracks[2])
  sim.countdown = 0
  const rival = sim.cars[1]
  // Symmetrical situation should not flip lanes tick-to-tick due to hysteresis
  const first = pickCircuitLane(sim, rival, rival.line, 0.5, 0)
  rival.laneHold = 0.5
  const second = pickCircuitLane(sim, rival, rival.line, 0.5, 0)
  assert.equal(first.lane, second.lane)

  // Rival Strength scaling: 120% vs 60% produces clearly faster progress for both ML and rail rivals
  const runStrength = (rivalStrength, rivalComp = 50) => {
    const s = new Simulation(tracks[2])
    s.countdown = 0
    stepSim(s, 18, {}, { rivalStrength, rivalComp, smartRival: true })
    return { mlProg: s.cars[0].progress, railProg: s.cars[1].progress }
  }
  const slow = runStrength(65, 50)
  const mid = runStrength(100, 50)
  const fast = runStrength(120, 50)
  assert(mid.mlProg > slow.mlProg + 60 && fast.mlProg > mid.mlProg + 25)
  assert(fast.mlProg > slow.mlProg + 120)
  assert(fast.railProg > slow.railProg + 150)

  // Rival Competitiveness scaling: comp=100 rubber-bands trailing rivals more strongly than comp=0
  const runComp = (rivalComp) => {
    const s = new Simulation(tracks[2])
    s.countdown = 0
    // Place player far ahead so rubber-banding pulls trailing rivals forward proportional to rivalComp
    s.p.progress = 420
    Object.assign(s.p, s.road.at(420, 0))
    stepSim(s, 12, {}, { rivalStrength: 100, rivalComp, smartRival: false })
    return s.cars[1].progress
  }
  assert(runComp(100) > runComp(0) + 15)

  // Street rivals also scale with rivalStrength
  const streetRun = (rivalStrength) => {
    const s = new Simulation(tracks[0])
    s.challenges.start('street')
    s.challenges.run.started = true
    stepSim(s, 10, {}, { rivalStrength, rivalComp: 50 })
    return s.rivals[1].progress
  }
  assert(streetRun(120) > streetRun(65) + 40)
})

test('trained 2x32 ML Smart Rival drives real physics cleanly for 3 laps on both circuits and recovers from perturbations', () => {
  const model = getSmartRivalModel()
  assert(model)
  assert.deepEqual(model.arch, [RIVAL_INPUT_DIM, RIVAL_HIDDEN_DIM, RIVAL_HIDDEN_DIM, 3])
  const jsonModel = JSON.parse(
    fs.readFileSync(path.join(repoDir, 'assets', 'smart-rival-model.json'), 'utf8'),
  )
  assert.equal(jsonModel.w1.length, RIVAL_INPUT_DIM * RIVAL_HIDDEN_DIM)
  assert.equal(jsonModel.w2.length, RIVAL_HIDDEN_DIM * RIVAL_HIDDEN_DIM)
  assert.equal(jsonModel.w3.length, RIVAL_HIDDEN_DIM * 3)
  assert.equal(jsonModel.meta.valSplit, 'by_episode')

  // Out-of-range inference inputs must remain finite and bounded
  const extreme = inferSmartRival(new Float32Array(RIVAL_INPUT_DIM).fill(99))
  assert(extreme.steer >= -1 && extreme.steer <= 1)
  assert(extreme.gas >= 0 && extreme.gas <= 1)
  assert(extreme.brake >= 0 && extreme.brake <= 1)

  for (const track of tracks.slice(2)) {
    const sim = new Simulation(track)
    sim.countdown = 0
    const mlCar = sim.cars[0]
    assert.equal(mlCar.ml, true)
    assert(mlCar.suspension)

    // Run until ML rival completes 3 full laps
    let maxOffset = 0
    for (let i = 0; i < 120 * 165 && !mlCar.finish; i++) {
      // Keep player cruising safely behind/clear so test measures autonomous ML driving
      sim.tick(1 / 120, { gas: false }, { trans: 'auto', rivalStrength: 100, rivalComp: 50, smartRival: true })
      assert(Number.isFinite(mlCar.x) && Number.isFinite(mlCar.z) && Number.isFinite(mlCar.speed))
      maxOffset = Math.max(maxOffset, Math.abs(mlCar.trackOffset || 0))
    }
    assert(mlCar.finish > 0, `${track.name} ML rival should finish 3 laps`)
    assert(mlCar.progress >= LAPS * sim.road.length)
    assert(maxOffset < 9.4, `${track.name} ML rival stayed on asphalt (maxOffset=${maxOffset.toFixed(2)})`)
  }

  // Perturbation recovery test: knock ML rival +7.5 m wide and +0.2 rad off-heading at 42 m/s
  const sim = new Simulation(tracks[2])
  sim.countdown = 0
  const mlCar = sim.cars[0]
  const pose = sim.road.at(80, 7.5)
  Object.assign(mlCar, pose, { progress: 80, yaw: pose.yaw + 0.2, speed: 42, side: 2.5, gear: 4 })
  stepSim(sim, 5, {}, { rivalStrength: 100, rivalComp: 50, smartRival: true })
  assert(Math.abs(mlCar.trackOffset) < 7.2 && mlCar.speed > 20)

  // Toggling smartRival: false switches car 0 cleanly to rail mode
  const simOff = new Simulation(tracks[2])
  simOff.countdown = 0
  stepSim(simOff, 3, {}, { smartRival: false })
  assert(simOff.cars[0].progress > 10)
})

test('accurate steering controls: analog steer/pedals, custom steering degrees, Ackermann geometry and assist toggle', () => {
  // Analog partial steering vs full steering
  const runAnalog = (steer, steerAngle = 33, wheelDeg = 'auto') => {
    const s = new Simulation(tracks[0])
    s.cars = []
    s.p.speed = 12
    stepSim(s, 0.35, { steer, gas: 0.4 }, { steerAngle, wheelDeg })
    return { steer: s.p.steer, deg: s.p.steerDeg, wheelDeg: s.p.wheelDeg, wheels: s.p.suspension.wheels }
  }
  const quarter = runAnalog(0.25)
  const full = runAnalog(1.0)
  assert(quarter.steer > 0 && quarter.steer < full.steer * 0.4)
  assert(Math.abs(full.deg - (full.steer * 180) / Math.PI) < 1e-6)
  // Ackermann check: turning right -> right (inner) wheel angle > left (outer) wheel angle
  assert(full.wheels[1].steer > full.wheels[0].steer)

  // Custom steering angle degrees: 42 deg gives larger lock than 33 deg, which gives larger lock than 24 deg
  const a24 = runAnalog(1.0, 24)
  const a33 = runAnalog(1.0, 33)
  const a42 = runAnalog(1.0, 42)
  assert(a24.deg < a33.deg && a33.deg < a42.deg)
  assert(Number.isFinite(a42.wheels[0].steer) && Number.isFinite(a42.wheels[1].steer))

  // Custom wheel rotation degrees (360 vs 900) scales wheelDeg accurately
  const w360 = runAnalog(1.0, 33, '360')
  const w900 = runAnalog(1.0, 33, '900')
  assert(Math.abs(w900.wheelDeg / w360.wheelDeg - 2.5) < 0.02)

  // Analog partial throttle accelerates less than full throttle
  const gasTest = (gas) => {
    const s = new Simulation(tracks[0])
    s.cars = []
    stepSim(s, 2, { gas })
    return s.p.speed
  }
  const lowGas = gasTest(0.35)
  const highGas = gasTest(1.0)
  assert(lowGas > 2 && lowGas < highGas * 0.7)

  // Countersteer assist toggle: disabling assist removes automatic steer response to pure lateral slide
  const slideSteer = (steerAssist) => {
    const s = new Simulation(tracks[0])
    s.cars = []
    Object.assign(s.p, { speed: 22, side: 6 })
    stepSim(s, 0.15, {}, { steerAssist })
    return s.p.steer
  }
  assert(Math.abs(slideSteer(true)) > 0.05)
  assert(Math.abs(slideSteer(false)) < 1e-5)
})

test('fixed-timestep interpolation blends positions, takes shortest yaw arc across pi and snaps on reset', () => {
  const sim = new Simulation(tracks[0])
  sim.cars = []
  Object.assign(sim.p, { x: 0, z: 0, yaw: 3.1, speed: 25 })
  sim.capturePrev()
  Object.assign(sim.p, { x: 0.6, z: -0.8, yaw: -3.1 })
  const out = { wheels: Array.from({ length: 4 }, () => ({ height: 0, spin: 0, steer: 0 })) }
  sim.poseAt(0, out)
  assert(Math.abs(out.x - 0) < 1e-9 && Math.abs(out.yaw - 3.1) < 1e-9)
  sim.poseAt(1, out)
  assert(Math.abs(out.x - 0.6) < 1e-9 && Math.abs(angle(out.yaw - -3.1)) < 1e-9)
  sim.poseAt(0.5, out)
  assert(Math.abs(out.x - 0.3) < 1e-9 && Math.abs(out.z - -0.4) < 1e-9)
  // Shortest arc between +3.1 and -3.1 passes through +/-PI, NOT through 0!
  assert(Math.abs(Math.abs(angle(out.yaw)) - Math.PI) < 0.01)

  // Large teleport jump (>15m) snaps immediately rather than smearing across the map
  Object.assign(sim.p, { x: 40, z: -50 })
  sim.poseAt(0.25, out)
  assert(Math.abs(out.x - 40) < 1e-9)

  // Reset snaps prevP so alpha=0 does not smear from old coordinates
  sim.p.x = 500
  sim.reset()
  sim.poseAt(0, out)
  assert(Math.abs(out.x - sim.p.x) < 1e-9)
})

test('compressed assets load cleanly via vendored GLTFLoader + MeshoptDecoder and road textures are 1K WebP', async () => {
  const supraPath = path.join(repoDir, 'assets', 'supra.glb')
  const supraSize = fs.statSync(supraPath).size
  assert(supraSize < 4 * 1024 * 1024, `supra.glb should be < 4 MB, got ${supraSize}`)

  let roadBytes = 0
  for (const name of ['diff', 'nor_gl', 'arm']) {
    assert(!fs.existsSync(path.join(repoDir, 'assets', name + '.jpg')), `${name}.jpg should be removed`)
    const p = path.join(repoDir, 'assets', name + '.webp')
    assert(fs.existsSync(p), `${name}.webp should exist`)
    roadBytes += fs.statSync(p).size
  }
  assert(roadBytes < 1.6 * 1024 * 1024, `road WebP textures should be < 1.6 MB total, got ${roadBytes}`)

  // Load compressed supra.glb through actual vendored GLTFLoader + MeshoptDecoder
  globalThis.self = globalThis
  globalThis.Image = class {
    set src(_) {
      this.width = 1
      this.height = 1
      queueMicrotask(() => this.onload?.())
    }
  }
  globalThis.createImageBitmap = async () => ({ width: 16, height: 16, close() {} })

  const buf = fs.readFileSync(supraPath)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  await MeshoptDecoder.ready
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject))
  gltf.scene.updateMatrixWorld(true)

  const mats = new Set(),
    parents = new Set()
  let meshCount = 0
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return
    meshCount++
    mats.add(o.material.name)
    parents.add(o.parent?.name || '')
  })
  assert.equal(meshCount, 142)
  for (const reqMat of ['esta80', 'esta80_glass', 'esta80_brake', 'mirror', 'sdd_leather']) {
    assert(mats.has(reqMat), `Missing required material ${reqMat}`)
  }
  assert(parents.has('esta80_steer'), 'Missing esta80_steer parent node for cockpit steering wheel')

  // Verify deformation works cleanly on quantized/meshopt geometry
  const body = new T.Group()
  const orient = new T.Matrix4().makeRotationY(Math.PI).setPosition(0, -0.01, 0)
  gltf.scene.traverse((o) => {
    if (!o.isMesh || /wheel/i.test(o.parent?.name || '')) return
    const m = new T.Mesh(o.geometry, o.material)
    m.matrixAutoUpdate = false
    m.matrix.copy(orient).multiply(o.matrixWorld)
    body.add(m)
  })
  const update = bodyDamage(body)
  const st = damageState()
  accumulate(st, impactAt({ yaw: 0 }, false, 24, 0, 1, 3))
  update(st)
  assert(body.children.some((ch) => ch.userData.pristine))
})

test('all DOM element IDs referenced in main.js exist in index.html', () => {
  const html = fs.readFileSync(path.join(repoDir, 'index.html'), 'utf8')
  const js = fs.readFileSync(path.join(repoDir, 'main.js'), 'utf8')
  const idsInHtml = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]))
  const idsInJs = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))
  // Also check settings loop keys in main.js
  for (const k of [
    'sens',
    'steerAngle',
    'wheelDeg',
    'steerAssist',
    'rivalStrength',
    'rivalComp',
    'smartRival',
    'roadMotion',
    'trans',
    'quality',
    'daytime',
    'weather',
    'audio',
    'haptic',
  ]) {
    idsInJs.add(k)
  }
  const missing = [...idsInJs].filter((id) => !idsInHtml.has(id))
  assert.deepEqual(missing, [], `IDs referenced in main.js missing from index.html: ${missing.join(', ')}`)
})

test('ML Smart Rival handles 125% strength / 100% comp in rain & dry traffic, recovers from backwards wall pins, and toggles mid-race cleanly', () => {
  // 1. Full 6-car race at extreme 125% strength + 100% comp in both clear and rain on both circuits
  for (const track of tracks.slice(2)) {
    for (const weather of ['clear', 'rain']) {
      const sim = new Simulation(track)
      sim.countdown = 0
      const ml = sim.cars[0]
      let maxOff = 0
      for (let i = 0; i < 120 * 170 && !ml.finish; i++) {
        sim.tick(1 / 120, { gas: i < 180 }, { trans: 'auto', weather, rivalStrength: 125, rivalComp: 100, smartRival: true })
        maxOff = Math.max(maxOff, Math.abs(ml.trackOffset || 0))
      }
      assert(ml.finish > 0, `${track.id} ${weather} 125%/100% should finish`)
      assert(maxOff < 9.4, `${track.id} ${weather} 125%/100% stayed on asphalt (maxOff=${maxOff.toFixed(2)})`)
    }
  }

  // 2. Backwards wall-pin unstick test in Marina GP
  {
    const sim = new Simulation(tracks[3])
    sim.countdown = 0
    const ml = sim.cars[0]
    const pose = sim.road.at(500, 12.0)
    Object.assign(ml, pose, { progress: 500, yaw: pose.yaw + Math.PI, speed: 0, side: 0, turn: 0, gear: 1 })
    stepSim(sim, 15, {}, { rivalStrength: 125, rivalComp: 100, smartRival: true })
    assert(ml.progress > 650, `Backwards-pinned ML car should recover forward, got progress=${ml.progress.toFixed(1)}`)
    assert(Math.abs(ml.trackOffset) < 8.0)
  }

  // 3. Mid-race toggle smartRival OFF -> collide (rail knockback) -> toggle back ON (gear sync)
  {
    const sim = new Simulation(tracks[2])
    sim.countdown = 0
    stepSim(sim, 5, { gas: true }, { smartRival: false })
    const c0 = sim.cars[0]
    assert.equal(sim.isSmartRival(c0), false)
    sim.p.x = c0.x + Math.sin(c0.yaw) * 3.0
    sim.p.z = c0.z - Math.cos(c0.yaw) * 3.0
    sim.p.yaw = c0.yaw + Math.PI
    sim.p.speed = 45
    sim.collide(c0)
    assert(Math.hypot(c0.ox || 0, c0.oz || 0) > 0.1, 'Rail-mode car 0 should receive collision offset ox/oz')
    stepSim(sim, 4, {}, { smartRival: false })
    const speedBefore = c0.speed
    sim.tick(1 / 120, {}, { smartRival: true })
    assert(c0.gear >= 2, `Toggling smartRival ON at ${speedBefore.toFixed(1)} m/s should sync gear >= 2, got ${c0.gear}`)
  }

  // 4. Default rivalComp=50% actively uses apex lanes (not stuck in centerline 0)
  {
    const sim = new Simulation(tracks[2])
    sim.countdown = 0
    const visited = new Set()
    for (let i = 0; i < 120 * 25; i++) {
      sim.tick(1 / 120, {}, { rivalStrength: 100, rivalComp: 50, smartRival: true })
      visited.add(sim.cars[1].targetLane)
    }
    assert(visited.has(5.5) || visited.has(-5.5), `Rivals should use apex lanes at default comp=50%, saw ${[...visited]}`)
  }
})

test('exact steering angle calibration on Supra & F1, analog sensitivity scaling, and zero far-traffic 10 Hz drift', () => {
  // Exact steering degrees on BOTH Supra and F1 across the full 16°-42° manual override range
  for (const ti of [0, 2]) {
    for (const deg of [16, 22, 31, 33, 42]) {
      const s = new Simulation(tracks[ti])
      s.cars = []
      s.countdown = 0
      stepSim(s, 1.0, { steer: 1 }, { steerAngle: deg, wheelDeg: 'auto' })
      assert(
        Math.abs(s.p.steerDeg - deg) < 0.05,
        `${tracks[ti].id} steerAngle=${deg} gave ${s.p.steerDeg.toFixed(2)}`,
      )
      const expectedWheel = ti === 2 ? AUTO_WHEEL_DEG.race / 2 : AUTO_WHEEL_DEG.street / 2
      assert(Math.abs(s.p.wheelDeg - expectedWheel) < 0.5)
    }
  }

  // Analog sensitivity slider scales partial-stick steering response
  const partialSteer = (sens) => {
    const s = new Simulation(tracks[0])
    s.cars = []
    s.p.speed = 15
    stepSim(s, 0.2, { steer: 0.5 }, { sens })
    return s.p.steerDeg
  }
  const s20 = partialSteer(20),
    s65 = partialSteer(65),
    s100 = partialSteer(100)
  assert(s20 < s65 && s65 < s100, `Analog sensitivity should scale steering: ${s20}, ${s65}, ${s100}`)

  // Far-traffic 10 Hz update keeps pace with zero 8% IEEE-754 time drift and zero-snaps c.ox after bump
  const s = new Simulation(tracks[0])
  const far = s.cars.find(
    (c) => !c.hidden && !c.country && c.rival == null && Math.hypot(c.x - s.p.x, c.z - s.p.z) > 260,
  )
  assert(far)
  far.ox = 0.0005
  far.oz = 0
  far.vx = 0
  far.vz = 0
  far.contact = 0
  stepSim(s, 1.5, {})
  assert.equal(far.ox, 0, 'Tiny residual c.ox should zero-snap to re-enable 10 Hz throttling')
})

test('Auto per-vehicle steering specs (Supra 31°/1080°, F1 22°/360°), high-speed holds, Ackermann & UI bounds', () => {
  assert.equal(DEFAULT_STEER_ANGLE, 'auto')
  assert.deepEqual(AUTO_STEER_ANGLE, { street: 31, race: 22 })
  assert.deepEqual(AUTO_WHEEL_DEG, { street: 1080, race: 360 })

  // 1. Auto mode (and 0 / null / invalid fallback) selects realistic per-vehicle steering lock & wheel lock-to-lock
  for (const mode of ['auto', 0, null, 'invalid']) {
    const supra = new Simulation(tracks[0])
    supra.cars = []
    stepSim(supra, 1.0, { steer: 1 }, { steerAngle: mode, wheelDeg: 'auto' })
    assert(Math.abs(supra.p.steerDeg - 31) < 0.05, `Supra mode=${mode} got ${supra.p.steerDeg}`)
    assert(Math.abs(supra.p.wheelDeg - 540) < 0.5, `Supra mode=${mode} wheel got ${supra.p.wheelDeg}`)

    const f1 = new Simulation(tracks[2])
    f1.cars = []
    f1.countdown = 0
    stepSim(f1, 1.0, { steer: 1 }, { steerAngle: mode, wheelDeg: 'auto' })
    assert(Math.abs(f1.p.steerDeg - 22) < 0.05, `F1 mode=${mode} got ${f1.p.steerDeg}`)
    assert(Math.abs(f1.p.wheelDeg - 180) < 0.5, `F1 mode=${mode} wheel got ${f1.p.wheelDeg}`)
  }

  // 2. Explicit 1080° wheel lock works on F1 as well, and invalid/zero wheelDeg falls back safely (never NaN or 180°)
  {
    const f1 = new Simulation(tracks[2])
    f1.cars = []
    f1.countdown = 0
    stepSim(f1, 1.0, { steer: 1 }, { steerAngle: 'auto', wheelDeg: '1080' })
    assert(Math.abs(f1.p.wheelDeg - 540) < 0.5)
    for (const badWheel of ['bad', 0, '0', '   ', null]) {
      stepSim(f1, 0.05, { steer: 1 }, { steerAngle: 'auto', wheelDeg: badWheel })
      assert(
        Number.isFinite(f1.p.wheelDeg) && Math.abs(f1.p.wheelDeg - 180) < 0.5,
        `wheelDeg=${JSON.stringify(badWheel)} should fall back to 360° (±180°), got ${f1.p.wheelDeg}`,
      )
    }
  }

  // 2b. Physical rack stop invariant: keyboard steering across sens=20..100 never exceeds configured steerAngle or wheelDeg/2
  {
    for (const ti of [0, 2]) {
      for (const sens of [20, 65, 100]) {
        for (const steerAngle of ['auto', 16, 42]) {
          for (const wheelDeg of ['auto', '270', '1080']) {
            const expectedBase =
              steerAngle === 'auto' ? (ti === 2 ? AUTO_STEER_ANGLE.race : AUTO_STEER_ANGLE.street) : steerAngle
            const expectedHalfWheel =
              wheelDeg === 'auto' ? (ti === 2 ? AUTO_WHEEL_DEG.race : AUTO_WHEEL_DEG.street) / 2 : +wheelDeg / 2
            for (const spd of [0, 6, 15, 35]) {
              const s = new Simulation(tracks[ti])
              s.cars = []
              s.countdown = 0
              s.p.speed = spd
              stepSim(s, 0.5, { right: true }, { sens, steerAngle, wheelDeg })
              assert(
                Math.abs(s.p.steerDeg) <= expectedBase + 0.05,
                `${tracks[ti].id} sens=${sens} sa=${steerAngle} spd=${spd}: steerDeg=${s.p.steerDeg} > ${expectedBase}`,
              )
              assert(
                Math.abs(s.p.wheelDeg) <= expectedHalfWheel + 0.5,
                `${tracks[ti].id} sens=${sens} sa=${steerAngle} wd=${wheelDeg}: wheelDeg=${s.p.wheelDeg} > ${expectedHalfWheel}`,
              )
            }
          }
        }
      }
    }
  }

  // 2c. Countdown and mid-race syncSteering() immediately update wheelRatio, baseLockDeg, maxLockDeg, and clamp steer
  {
    const f1 = new Simulation(tracks[2])
    f1.tick(1 / 120, {}, { steerAngle: 16, wheelDeg: '270' })
    assert(f1.countdown > 0)
    assert(Math.abs(f1.p.baseLockDeg - 16) < 0.01)
    assert(Math.abs(f1.p.maxLockDeg - 16) < 0.01)
    assert(Math.abs(f1.wheelRatio - 135 / 16) < 0.01)

    // Narrowing steerAngle mid-turn immediately clamps p.steer & updates p.wheelDeg
    f1.countdown = 0
    stepSim(f1, 1.0, { steer: 1 }, { steerAngle: 42, wheelDeg: '1080' })
    assert(Math.abs(f1.p.steerDeg - 42) < 0.1)
    f1.syncSteering({ steerAngle: 16, wheelDeg: '360' })
    assert(Math.abs(f1.p.steerDeg - 16) < 0.05)
    assert(Math.abs(f1.p.wheelDeg - 180) < 0.5)
  }

  // 3. Backward-compatibility when steerAngle is omitted (undefined -> upstream 0.58 / 0.52 rad)
  {
    const supra = new Simulation(tracks[0])
    supra.cars = []
    stepSim(supra, 1.0, { steer: 1 }, {})
    assert(Math.abs(supra.p.steer - 0.58) < 0.002)

    const f1 = new Simulation(tracks[2])
    f1.cars = []
    f1.countdown = 0
    stepSim(f1, 1.0, { steer: 1 }, {})
    assert(Math.abs(f1.p.steer - 0.52) < 0.002)
  }

  // 4. F1 Ackermann: strong at low/hairpin speed, reduced at racing speed, inner > outer at both
  {
    const measureAck = (speed) => {
      const f1 = new Simulation(tracks[2])
      f1.cars = []
      f1.countdown = 0
      f1.p.speed = speed
      stepSim(f1, 0.25, { steer: 0.8 }, { steerAngle: 'auto' })
      const [fl, fr] = f1.p.suspension.wheels
      assert(fr.steer > fl.steer && fl.steer > 0)
      return (fr.steer - fl.steer) / ((fr.steer + fl.steer) * 0.5)
    }
    const lowRatio = measureAck(4)
    const highRatio = measureAck(55)
    assert(lowRatio > highRatio * 2, `Expected low-speed F1 Ackermann (${lowRatio}) > high-speed (${highRatio})`)
  }

  // 5. High-speed keyboard controllability on genuinely STRAIGHT roads:
  //    500 ms A hold at 132 km/h (Supra, straight Tokyo section z=46 where f(z)=0) & 400 ms D hold at 180 km/h (F1)
  {
    const runTokyoHold = (steerAngle) => {
      const s = new Simulation(tracks[0])
      s.cars = []
      Object.assign(s.p, { x: -2.5, z: 46, yaw: 0, speed: 132 / 3.6, gear: 3 })
      let wall = false
      for (let i = 0; i < 60; i++) {
        s.tick(1 / 120, { gas: true, left: true }, { trans: 'auto', sens: DEFAULT_SENSITIVITY, steerAngle })
        if (s.atWall) wall = true
      }
      const holdSteer = Math.abs(s.p.steerDeg)
      for (let i = 0; i < 60; i++) {
        s.tick(1 / 120, { gas: true }, { trans: 'auto', sens: DEFAULT_SENSITIVITY, steerAngle })
        if (s.atWall) wall = true
      }
      const localX = s.city.local(s.p.x, s.p.z).x
      return { localX, holdSteer, wall, hits: s.p.damage.events.length }
    }
    const autoTokyo = runTokyoHold('auto')
    const wideTokyo = runTokyoHold(42)
    assert.equal(autoTokyo.wall, false, 'Supra Auto 500ms hold at 132 km/h on straight road should not clip wall')
    assert.equal(autoTokyo.hits, 0)
    assert(Math.abs(autoTokyo.localX) < 7.5, `Supra stayed cleanly in straight road (localX=${autoTokyo.localX.toFixed(2)})`)
    assert(autoTokyo.holdSteer < wideTokyo.holdSteer)
    assert(Math.abs(autoTokyo.localX) < Math.abs(wideTokyo.localX))

    const runAlpineHold = (steerAngle) => {
      const s = new Simulation(tracks[2])
      s.cars = []
      s.countdown = 0
      Object.assign(s.p, s.road.at(0, 2.35), { progress: 0, speed: 180 / 3.6, gear: 4 })
      let wall = false
      for (let i = 0; i < 48; i++) {
        s.tick(1 / 120, { gas: true, right: true }, { trans: 'auto', sens: DEFAULT_SENSITIVITY, steerAngle })
        if (s.atWall) wall = true
      }
      const holdSteer = Math.abs(s.p.steerDeg)
      for (let i = 0; i < 60; i++) {
        s.tick(1 / 120, { gas: true }, { trans: 'auto', sens: DEFAULT_SENSITIVITY, steerAngle })
        if (s.atWall) wall = true
      }
      const off = Math.abs(s.road.nearest(s.p.x, s.p.z).offset)
      return { off, holdSteer, wall, hits: s.p.damage.events.length }
    }
    const autoAlpine = runAlpineHold('auto')
    const old33Alpine = runAlpineHold(33)
    assert.equal(autoAlpine.wall, false, 'F1 Auto 400ms hold at 180 km/h should not hit barrier')
    assert.equal(autoAlpine.hits, 0)
    assert(autoAlpine.off < 9.0, `F1 stayed on asphalt (offset=${autoAlpine.off.toFixed(2)})`)
    assert(autoAlpine.holdSteer < old33Alpine.holdSteer, 'F1 Auto (22°) should be calmer than old 33° at 180 km/h')
    assert(autoAlpine.off < old33Alpine.off)
  }

  // 6. F1 with Auto (22°) and manual minimum (16°) complete 3 clean laps across default AND low sensitivity (20%),
  //    including Marina GP analog hairpins with zero wall hits
  for (const track of tracks.slice(2)) {
    for (const [steerAngle, sens, analog] of [
      ['auto', DEFAULT_SENSITIVITY, false],
      [16, DEFAULT_SENSITIVITY, false],
      ['auto', 20, false],
      [16, 20, false],
      [16, DEFAULT_SENSITIVITY, true],
    ]) {
      const sim = new Simulation(track),
        p = sim.p
      let wallHits = 0
      for (let i = 0; i < 120 * 230 && !sim.finished; i++) {
        const goal = sim.road.at(p.progress + 6 + p.speed * 0.47)
        const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
        let target = 74
        for (let d = 0; d <= 120; d += 10) {
          const k = Math.abs(angle(sim.road.at(p.progress + d + 10).yaw - sim.road.at(p.progress + d - 10).yaw)) / 20
          target = Math.min(target, Math.sqrt(10 / (k + 0.0005) + 23 * d))
        }
        const inp = analog
          ? { gas: p.speed < target ? 1 : 0, brake: p.speed > target + 1 ? 1 : 0, steer: Math.max(-1, Math.min(1, diff * 4.5)), hand: 0 }
          : { gas: p.speed < target, brake: p.speed > target + 1, left: diff < -0.007, right: diff > 0.007, hand: false }
        sim.tick(1 / 120, inp, { trans: 'auto', sens, steerAngle })
        if (sim.atWall) wallHits++
      }
      assert(sim.finished, `${track.id} steerAngle=${steerAngle} sens=${sens} analog=${analog} should finish 3 laps`)
      assert.equal(wallHits, 0, `${track.id} steerAngle=${steerAngle} sens=${sens} analog=${analog} hit wall ${wallHits} times`)
    }
  }

  // 7. HTML exposes clean 16°-42° range on #steerAngle, explicit #steerAngleAuto toggle, and 1080° on #wheelDeg
  const html = fs.readFileSync(path.join(repoDir, 'index.html'), 'utf8')
  assert(/id="steerAngle"[^>]*min="16"[^>]*max="42"/.test(html), '#steerAngle should have min="16" max="42"')
  assert(/id="steerAngleAuto"/.test(html), '#steerAngleAuto toggle button should exist')
  assert(/value="1080"/.test(html), '#wheelDeg should include 1080° option')
  assert(/Auto \(1080° \/ 360°\)/.test(html), '#wheelDeg Auto label should show 1080° / 360°')
})

test('multi-unit police patrol normally in free roam, nearest unit chases on >2 car hits (never walls, never races/F1), and backup surrounds', () => {
  // 1. F1 circuits MUST have ZERO police cars and NEVER trigger a chase even after 5 car hits
  for (const ti of [2, 3]) {
    const f1 = new Simulation(tracks[ti])
    f1.countdown = 0
    assert.equal(f1.policeFleet.length, 0)
    assert.equal(f1.police, null)
    for (let h = 1; h <= 5; h++) {
      f1.time = h * 2.0
      f1.recordHit(12, 0, 1, 0, undefined, f1.cars[0])
    }
    assert.equal(f1.wanted.stars, 0, `${tracks[ti].id} F1 must never trigger police`)
  }

  // 2. Free roam starts with 5 real-physics patrolling police cruisers already driving on city roads (lights/sirens OFF)
  const s = new Simulation(tracks[0]) // Tokyo Drift
  assert.equal(s.policeFleet.length, 5)
  assert(s.policeFleet.every((c) => !c.chasing && !c.hidden && c.sirenMode === 'off'))
  const startPositions = s.policeFleet.map((c) => [c.x, c.z])
  stepSim(s, 3, {}, { trans: 'auto' })
  const movedUnits = s.policeFleet.filter((c, i) => Math.hypot(c.x - startPositions[i][0], c.z - startPositions[i][1]) > 5)
  assert(movedUnits.length >= 4, `Patrolling police cars must drive naturally like traffic (${movedUnits.length}/5 moved)`)

  // 3. Wall hits MUST NOT increment wanted hits or start a police chase
  for (let w = 1; w <= 5; w++) {
    s.time += 2.0
    s.recordHit(12, 0, 1, 0) // wall hit (hitCar = null)
  }
  assert.equal(s.wanted.hits, 0)
  assert.equal(s.wanted.stars, 0)
  assert(s.policeFleet.every((c) => !c.chasing))

  // 4. Vehicle-to-vehicle hits #1 & #2 must NOT start chase; hit #3 (>2 hits) dispatches NEAREST cruiser (1 star)
  const fakeCivilian = s.cars[0]
  s.time += 2.0
  s.recordHit(7, 0, 1, 0, undefined, fakeCivilian)
  s.time += 2.0
  s.recordHit(7, 0, 1, 0, undefined, fakeCivilian)
  assert.equal(s.wanted.hits, 2)
  assert.equal(s.wanted.stars, 0)
  assert(s.policeFleet.every((c) => !c.chasing))

  const nearestBefore = [...s.policeFleet].sort(
    (a, b) => Math.hypot(a.x - s.p.x, a.z - s.p.z) - Math.hypot(b.x - s.p.x, b.z - s.p.z),
  )[0]
  s.time += 2.0
  s.recordHit(8, 0, 1, 0, undefined, fakeCivilian)
  assert.equal(s.wanted.hits, 3)
  assert.equal(s.wanted.stars, 1)
  assert.equal(s.wanted.timer, POLICE_PURSUIT_SECONDS)
  const chasing1 = s.policeFleet.filter((c) => c.chasing)
  assert.equal(chasing1.length, 1)
  assert.equal(chasing1[0].id, nearestBefore.id, 'Nearest patrolling police cruiser must be dispatched first')

  // 5. Additional car hits (#4, #5, #6, #7) escalate stars 2..5 and add more nearest police units to surround player
  for (let expectedStars = 2; expectedStars <= 5; expectedStars++) {
    s.time += 2.0
    s.recordHit(8, 0, 1, 0, undefined, fakeCivilian)
    assert.equal(s.wanted.stars, expectedStars)
    assert.equal(s.policeFleet.filter((c) => c.chasing).length, expectedStars)
  }

  // Step 4 s with all 5 units chasing and verify surround roles 0..4 assigned + strict city bounds
  stepSim(s, 4, { gas: true }, { trans: 'auto' })
  const roles = s.policeFleet.filter((c) => c.chasing).map((c) => c.roleIdx).sort((a, b) => a - b)
  assert.deepEqual(roles, [0, 1, 2, 3, 4], 'Chasing fleet should assign distinct surround roles 0..4')

  // 6. Active street/pass race MUST clear wanted stars, enforce 3-2-1 countdown lock, and ignore car crashes
  s.challenges.start('street')
  assert.equal(s.countdown, 3, 'Street race must start with 3-second countdown')
  assert.equal(s.wanted.stars, 0, 'Starting a race must clear any active police chase')
  const startX = s.p.x,
    startZ = s.p.z
  stepSim(s, 1.5, { gas: true }, { trans: 'auto' })
  assert.equal(s.p.x, startX)
  assert.equal(s.p.z, startZ, 'Player cannot move before countdown finishes')
  assert(s.countdown > 1.0 && s.countdown < 2.0)
  stepSim(s, 2.0, { gas: true }, { trans: 'auto' })
  assert.equal(s.countdown, 0)
  assert(s.challenges.run.started, 'Race starts immediately after countdown finishes')
  for (let h = 1; h <= 4; h++) {
    s.time += 2.0
    s.recordHit(9, 0, 1, 0, undefined, s.rivals[0])
  }
  assert.equal(s.wanted.stars, 0, 'Crashes during a free-roam race must NEVER trigger police chase')
})

test('trained 2x48 Police ML Neural Network navigates corners, S-bends, bypass, mountain pass & patrols cleanly on both free-roam maps', () => {
  const model = getPoliceModel()
  assert(model && Array.isArray(model.w1) && model.w1.length === POLICE_INPUT_DIM * POLICE_HIDDEN_DIM)
  assert.equal(model.w2.length, POLICE_HIDDEN_DIM * POLICE_HIDDEN_DIM)
  assert.equal(model.w3.length, POLICE_HIDDEN_DIM * 3)
  assert.equal(model.mean.length, POLICE_INPUT_DIM)
  assert.equal(model.std.length, POLICE_INPUT_DIM)
  assert(model.w1.every(Number.isFinite) && model.w2.every(Number.isFinite) && model.w3.every(Number.isFinite))
  assert(model.meta?.samples >= 100000, `Expected large multi-round DAgger dataset, got ${model.meta?.samples}`)

  const jsonPath = path.join(repoDir, 'assets', 'police-ai-model.json')
  const jsonStat = fs.statSync(jsonPath)
  assert(jsonStat.size < 60 * 1024, `police-ai-model.json should stay compact (<60 KB), got ${jsonStat.size}`)
  const jsonModel = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
  assert.equal(jsonModel.w1.length, POLICE_INPUT_DIM * POLICE_HIDDEN_DIM)
  assert.equal(jsonModel.w2.length, POLICE_HIDDEN_DIM * POLICE_HIDDEN_DIM)
  assert.equal(jsonModel.w3.length, POLICE_HIDDEN_DIM * 3)

  // Extreme / out-of-range features must stay finite and bounded
  const extreme = inferPolicePolicy(new Float32Array(POLICE_INPUT_DIM).fill(99))
  assert(extreme && Number.isFinite(extreme.steer) && extreme.steer >= -1 && extreme.steer <= 1)
  assert(Number.isFinite(extreme.gas) && extreme.gas >= 0 && extreme.gas <= 1)
  assert(Number.isFinite(extreme.brake) && extreme.brake >= 0 && extreme.brake <= 1)

  const hop = nextCityIntersection(0, 0, 2, -2, 128, 128)
  assert(Math.abs(hop.ix) + Math.abs(hop.iz) === 1)

  const checkInBounds = (sim, cop) => {
    const city = sim.city
    if (city.outside(cop.x, cop.z)) {
      assert(Math.abs(city.region.nearest(cop.x, cop.z).offset) < 10.5)
    } else if (city.bypass(cop.x, cop.z)) {
      assert(Math.abs(city.nearest(cop.x, cop.z).offset) < 10.5)
    } else {
      const { x, z } = city.local(cop.x, cop.z)
      assert(Math.abs(x) <= sim.X + 10.5 && Math.abs(z) <= sim.Z + 10.5)
      assert(
        Math.min(
          Math.abs(x - Math.round(x / sim.stepX) * sim.stepX),
          Math.abs(z - Math.round(z / sim.stepZ) * sim.stepZ),
        ) < 10.5,
      )
    }
  }

  // 1. Calm NN patrol across Tokyo Drift & Miami Coast (clear + rain): zero wall crashes, smooth driving, strict bounds
  for (const ti of [0, 1]) {
    for (const weather of ['clear', 'rain']) {
      const s = new Simulation(tracks[ti])
      let wallTicks = 0,
        severeHits = 0,
        speedSum = 0,
        samples = 0
      const plan0 = computePatrolPlan(s, s.policeFleet[0])
      for (const k of ['leftClear', 'rightClear', 'frontClear', 'frontLeftClear', 'frontRightClear']) {
        assert(Number.isFinite(plan0[k]) && plan0[k] >= 0, `Missing/invalid sensor ${k}`)
      }
      for (let i = 0; i < 120 * 12; i++) {
        s.tick(1 / 120, {}, { trans: 'auto', weather })
        for (const c of s.policeFleet) {
          if (c.wallHit) wallTicks++
          if ((c.wallClosing || 0) >= 6) severeHits++
          speedSum += Math.abs(c.speed)
          samples++
          if (i % 60 === 0) checkInBounds(s, c)
        }
      }
      const avgSpd = speedSum / Math.max(1, samples)
      assert.equal(severeHits, 0, `${tracks[ti].id} patrol (${weather}) had ${severeHits} severe wall hits`)
      assert(wallTicks / samples < 0.002, `${tracks[ti].id} patrol (${weather}) wall tick rate too high: ${wallTicks}/${samples}`)
      assert(avgSpd > 10, `${tracks[ti].id} patrol (${weather}) avg speed too low: ${avgSpd.toFixed(1)}`)
    }
  }

  // 2. Active multi-unit NN pursuit across City corners / S-bends, Coastal Bypass, and Mountain Pass (both maps, dry & rain)
  const chaseScenarios = [
    { ti: 0, area: 'city', weather: 'clear' },
    { ti: 0, area: 'bypass', weather: 'rain' },
    { ti: 0, area: 'mountain', weather: 'clear' },
    { ti: 1, area: 'city', weather: 'rain' },
    { ti: 1, area: 'bypass', weather: 'clear' },
    { ti: 1, area: 'mountain', weather: 'rain' },
  ]
  for (const sc of chaseScenarios) {
    const s = new Simulation(tracks[sc.ti])
    s.cars = []
    const city = s.city
    if (sc.area === 'bypass') {
      Object.assign(s.p, city.at(120, 0), { speed: 18 })
      for (let k = 0; k < 2; k++) {
        const c = s.policeFleet[k]
        Object.assign(c, city.at(88 - k * 14, k ? -2.4 : 2.4), { speed: 18, side: 0, turn: 0 })
        s.locatePolice(c)
        s.snapPolicePrev(c)
      }
    } else if (sc.area === 'mountain') {
      Object.assign(s.p, city.region.at(320, 0), { speed: 20 })
      for (let k = 0; k < 2; k++) {
        const c = s.policeFleet[k]
        Object.assign(c, city.region.at(286 - k * 14, k ? -2.2 : 2.2), { speed: 20, side: 0, turn: 0 })
        s.locatePolice(c)
        s.snapPolicePrev(c)
      }
    } else {
      s.p.speed = 14
    }
    s.locate()
    s.wanted.stars = sc.area === 'city' ? 3 : 2
    s.wanted.timer = 70
    s.wanted.active = true
    s.dispatchNearestPolice(s.wanted.stars)
    const chasers = s.policeFleet.filter((c) => c.chasing)
    assert.equal(chasers.length, s.wanted.stars)

    const feat = new Float32Array(POLICE_INPUT_DIM)
    const plan = computePursuitPlan(s, chasers[0], 0)
    extractPoliceFeatures(feat, s, chasers[0], plan)
    const pred = inferPolicePolicy(feat)
    assert(pred.steer >= -1 && pred.steer <= 1 && pred.gas >= 0 && pred.gas <= 1 && pred.brake >= 0 && pred.brake <= 1)

    let minDist = Infinity,
      wallTicks = 0,
      severeHits = 0,
      totalCopTicks = 0
    for (let i = 0; i < 120 * 14; i++) {
      let inp
      if (sc.area === 'bypass') {
        const ref = city.nearest(s.p.x, s.p.z)
        const goal = city.at(Math.min(city.length - 4, ref.s + 10 + s.p.speed * 0.4), 0)
        const diff = angle(Math.atan2(goal.x - s.p.x, s.p.z - goal.z) - s.p.yaw)
        inp = { gas: s.p.speed < 24, brake: s.p.speed > 27, left: diff < -0.02, right: diff > 0.02, hand: false }
      } else if (sc.area === 'mountain') {
        const ref = city.region.nearest(s.p.x, s.p.z)
        const goal = city.region.at(Math.min(city.region.length - 4, ref.s + 10 + s.p.speed * 0.4), 0)
        const diff = angle(Math.atan2(goal.x - s.p.x, s.p.z - goal.z) - s.p.yaw)
        inp = { gas: s.p.speed < 24, brake: s.p.speed > 27, left: diff < -0.02, right: diff > 0.02, hand: false }
      } else {
        inp = { gas: s.p.speed < 14, brake: false, left: false, right: false, hand: false }
      }
      s.tick(1 / 120, inp, { trans: 'auto', weather: sc.weather })
      for (const c of chasers) {
        totalCopTicks++
        const d = Math.hypot(s.p.x - c.x, s.p.z - c.z)
        if (d < minDist) minDist = d
        if (c.wallHit) wallTicks++
        if ((c.wallClosing || 0) >= 8) severeHits++
        if (i % 60 === 0) checkInBounds(s, c)
      }
    }
    assert.equal(severeHits, 0, `${tracks[sc.ti].id} ${sc.area} (${sc.weather}) had ${severeHits} severe wall hits`)
    assert(
      wallTicks / totalCopTicks < 0.01,
      `${tracks[sc.ti].id} ${sc.area} (${sc.weather}) wall-hit rate too high: ${wallTicks}/${totalCopTicks}`,
    )
    assert(
      minDist < 28,
      `${tracks[sc.ti].id} ${sc.area} (${sc.weather}) chasers should close within 28 m, got ${minDist.toFixed(1)}`,
    )
  }
})

test('strictly grounded 4-wheel police physics, 3D/2D visuals, and contact shadows (zero floating / zero double-elevation)', () => {
  const prevDoc = globalThis.document
  const prevW = globalThis.innerWidth
  const prevH = globalThis.innerHeight
  const prevDpr = globalThis.devicePixelRatio
  globalThis.innerWidth = 800
  globalThis.innerHeight = 600
  globalThis.devicePixelRatio = 1
  // Minimal Canvas 2D mock for texture() / createPoliceFleet() / Lite() inside Node
  const makeCtx = () => {
    const ops = []
    return {
      ops,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      globalAlpha: 1,
      fillRect() {},
      strokeRect() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() {},
      stroke() {},
      fillText() {},
      save() {
        ops.push(['save'])
      },
      restore() {
        ops.push(['restore'])
      },
      translate(x, y) {
        ops.push(['translate', x, y])
      },
      rotate(r) {
        ops.push(['rotate', r])
      },
      scale() {},
      createLinearGradient() {
        return { addColorStop() {} }
      },
      createRadialGradient() {
        return { addColorStop() {} }
      },
    }
  }
  globalThis.document = {
    createElement() {
      const ctx = makeCtx()
      return { width: 0, height: 0, getContext: () => ctx }
    },
  }

  try {
    for (const ti of [0, 1]) {
      const sim = new Simulation(tracks[ti])
      const city = sim.city
      const cop = sim.policeFleet[0]

      // 1. Exact grounding across wave crests, dips, city grid, coastal bypass, and steep mountain slopes/tunnels
      const samplePoses = [
        city.pose(0, 0, 0),
        city.pose(sim.stepX, -sim.stepZ, Math.PI / 2),
        city.at(160, 2.2),
        city.region.at(120, 0),
        city.region.at(city.region.length * 0.45, -2.0),
        city.region.at(city.region.length * 0.78, 2.0),
      ]
      for (const pose of samplePoses) {
        Object.assign(cop, pose, { speed: 24, side: 0, turn: 0 })
        sim.locatePolice(cop)
        const mile = city.outside(cop.x, cop.z) ? city.region.nearest(cop.x, cop.z) : null
        const expected = roadPose({}, cop, false, mile)
        assert(Math.abs(cop.y - expected.y) < 1e-6, `${tracks[ti].id} cop.y mismatch: ${cop.y} vs ${expected.y}`)
        assert(Math.abs(cop.grade - expected.grade) < 1e-6)
        assert(Math.abs(cop.bank - expected.bank) < 1e-6)
        assert(Math.abs(cop.surface.y - expected.y) < 1e-6)
        // Confirm wave height is NEVER double-added
        const expectedY = (mile?.y || 0) + elevation(cop.x, cop.z, false)
        assert(Math.abs(cop.y - expectedY) < 1e-6)
      }

      // 2. Real 4-wheel suspension unloading on crests & compression in dips along undulating mountain road
      const weight = sim.policeSpec.mass * 9.81
      let sawCrestUnload = false,
        sawDipCompress = false,
        maxWheelTravel = 0
      cop.suspension.reset()
      for (let i = 0; i < 360; i++) {
        const q = city.region.at(45 + i * 1.1, 2.2)
        Object.assign(cop, q, { speed: 30, side: 0, turn: 0, ax: 0, ay: 0 })
        sim.samplePoliceSuspension(cop)
        cop.suspension.integrate(1 / 120, 0, 0, 0, 0)
        const totalLoad = cop.suspension.wheels.reduce((sum, w) => sum + w.load, 0)
        for (const w of cop.suspension.wheels) {
          assert(Number.isFinite(w.height) && Math.abs(w.height) < 0.12)
          assert(Number.isFinite(w.load) && w.load >= 0)
          maxWheelTravel = Math.max(maxWheelTravel, Math.abs(w.height))
        }
        if (cop.normalAccel < -0.5 && totalLoad < weight * 0.96) sawCrestUnload = true
        if (cop.normalAccel > 0.5 && totalLoad > weight * 1.04) sawDipCompress = true
      }
      assert(sawCrestUnload, `${tracks[ti].id} police suspension should unload over crests`)
      assert(sawDipCompress, `${tracks[ti].id} police suspension should compress in dips`)
      assert(maxWheelTravel > 0.002, `${tracks[ti].id} police wheels should articulate over surface`)

      // 3. dispatchNearestPolice() far-relocation (>750 m) immediately grounds cop.y & syncs cop.prev.y
      const farCop = sim.policeFleet[4]
      farCop.chasing = false
      const farPose = city.region.at(city.region.length * 0.5, 0)
      Object.assign(farCop, farPose)
      sim.locatePolice(farCop)
      assert(Math.hypot(farCop.x - sim.p.x, farCop.z - sim.p.z) > 750)
      sim.dispatchNearestPolice(5)
      const relocExpY = elevation(farCop.x, farCop.z, false)
      assert(Math.abs(farCop.y - relocExpY) < 1e-6, 'Relocated far cruiser must be grounded immediately')
      assert(Math.abs(farCop.prev.y - farCop.y) < 1e-6, 'Relocated far cruiser prev.y must snap to grounded y')

      // 4. 3D police-visual.js + contact.js grounding & wheel hub articulation (zero double elevation!)
      const scene = new T.Scene()
      const glow = new T.Texture()
      const updatePolice = createPoliceFleet(sim, scene, glow)
      const updateShadows = contactShadows(sim, scene)
      const shadowMesh = scene.children.find((o) => o.isInstancedMesh)
      const policeGroups = scene.children.filter((o) => o.isGroup)
      assert.equal(policeGroups.length, sim.policeFleet.length)

      // Move cruiser #0 onto a high wave crest near player (where double-elevation would float >0.4 m!)
      let bestCrest = { x: sim.p.x, z: sim.p.z, h: -Infinity }
      for (let dz = -40; dz <= 40; dz += 2) {
        const h = elevation(sim.p.x, sim.p.z + dz, false)
        if (h > bestCrest.h) bestCrest = { x: sim.p.x, z: sim.p.z + dz, h }
      }
      assert(bestCrest.h > 0.25, 'Expected noticeable wave crest near player')
      Object.assign(cop, { x: bestCrest.x, z: bestCrest.z, yaw: 0, speed: 15, hidden: false })
      cop.suspension.wheels[0].height = 0.032
      cop.suspension.heave = 0.01
      sim.locatePolice(cop)
      sim.snapPolicePrev(cop)
      updatePolice(sim.p, 1)
      updateShadows(sim.p)

      const rigGroup = policeGroups[0]
      assert(Math.abs(rigGroup.position.y - bestCrest.h) < 0.002, `3D police car floated/sank: group.y=${rigGroup.position.y} vs road=${bestCrest.h}`)
      // Verify contact shadow matrix Y matches grounded roadY + 0.032 (zero double-elevation)
      const mat = new T.Matrix4()
      let foundShadow = false
      for (let idx = 0; idx < shadowMesh.count; idx++) {
        shadowMesh.getMatrixAt(idx, mat)
        const ex = mat.elements[12],
          ey = mat.elements[13],
          ez = mat.elements[14]
        if (Math.hypot(ex - cop.x, ez - cop.z) < 0.05) {
          assert(Math.abs(ey - (bestCrest.h + 0.032)) < 0.002, `Police shadow floated: y=${ey} vs ${bestCrest.h + 0.032}`)
          foundShadow = true
        }
      }
      assert(foundShadow, 'Expected contact shadow instance for visible grounded police cruiser')
      // Verify front-left wheel hub tracks w.height vertically (HUB_REST_Y=0.351 + 0.032 = 0.383)
      const wheelHubs = rigGroup.children.filter((ch) => ch.isGroup && ch.children.length === 2)
      assert.equal(wheelHubs.length, 4)
      assert(Math.abs(wheelHubs[0].position.y - (0.351 + 0.032)) < 0.002)
    }

    // 5. Lite 2D renderer: zero double elevation & independent per-cruiser heave/pitch/roll (no closure clobber)
    const simLite = new Simulation(tracks[0])
    const canvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, getContext: () => makeCtx() }
    const ctx = makeCtx()
    canvas.getContext = () => ctx
    const lite = new Lite(canvas)
    lite.build(simLite, 'medium')
    const c0 = simLite.policeFleet[0],
      c1 = simLite.policeFleet[1]
    // Place both cruisers directly in front of player at distinct depths and opposite roll angles
    Object.assign(c0, { x: simLite.p.x - 1.5, z: simLite.p.z - 18, yaw: 0, hidden: false })
    Object.assign(c1, { x: simLite.p.x + 1.5, z: simLite.p.z - 28, yaw: 0, hidden: false })
    c0.suspension.roll = 0.045
    c1.suspension.roll = -0.052
    simLite.locatePolice(c0)
    simLite.locatePolice(c1)
    simLite.snapPolicePrev(c0)
    simLite.snapPolicePrev(c1)
    lite.render(1 / 60, 1)
    const rots = ctx.ops.filter((op) => op[0] === 'rotate').map((op) => op[1])
    assert(
      rots.some((r) => Math.abs(r - -0.045) < 1e-4) && rots.some((r) => Math.abs(r - 0.052) < 1e-4),
      `Lite renderer must preserve distinct per-cruiser roll angles (saw ${JSON.stringify(rots)})`,
    )
  } finally {
    globalThis.document = prevDoc
    globalThis.innerWidth = prevW
    globalThis.innerHeight = prevH
    globalThis.devicePixelRatio = prevDpr
  }
})

test('pure car repair (sim.repair) restores body, suspension & 3D mesh while preserving position, speed, active police chase and active races', () => {
  // 1. Free Roam during active 3-star police chase at high speed
  const s = new Simulation(tracks[0])
  s.cars = []
  Object.assign(s.p, { x: -4.2, z: -22, yaw: 0.12, speed: 28.5, side: 1.4, gear: 3 })
  s.locate()
  const fakeCiv = { x: s.p.x, z: s.p.z - 5, yaw: 0, speed: 5 }
  for (let h = 1; h <= 5; h++) {
    s.time += 2.0
    s.recordHit(24, 0.25, 0.96, 3, undefined, fakeCiv)
  }
  assert.equal(s.wanted.stars, 3)
  assert.equal(s.wanted.active, true)
  assert.equal(s.policeFleet.filter((c) => c.chasing).length, 3)
  assert(s.p.damage.events.length > 0 && s.p.damage.power < 1)
  assert(s.p.suspension.wheels.some((w) => w.damage > 0 && w.toe !== 0))

  // Build real 3D body mesh and deform it to confirm onRepair restores pristine stock vertices
  const box = new T.BoxGeometry(1.8, 0.9, 4.48, 8, 4, 16)
  const pristinePos = box.attributes.position.array.slice()
  const bodyGroup = new T.Group()
  const panel = new T.Mesh(box)
  panel.position.set(0, 0.55, 0)
  bodyGroup.add(panel)
  const deform = bodyDamage(bodyGroup)
  deform(s.p.damage)
  assert.notEqual(panel.geometry, box, 'Body mesh should be deformed before repair')

  let repairHookCalls = 0
  s.onRepair = () => {
    repairHookCalls++
    deform(null)
    deform(s.p.damage)
  }
  const snap = {
    x: s.p.x,
    y: s.p.y,
    z: s.p.z,
    yaw: s.p.yaw,
    speed: s.p.speed,
    side: s.p.side,
    gear: s.p.gear,
    stars: s.wanted.stars,
    timer: s.wanted.timer,
    chasingIds: s.policeFleet.filter((c) => c.chasing).map((c) => c.id),
  }

  s.repair()
  assert.equal(repairHookCalls, 1)
  assert.equal(s.p.damage.events.length, 0)
  assert.equal(s.p.damage.power, 1)
  assert.equal(s.p.damage.aero, 1)
  assert.equal(s.p.damage.front, 0)
  assert(s.p.suspension.wheels.every((w) => w.damage === 0 && w.toe === 0))
  assert.equal(s.p.shock, 0)
  assert.equal(s.p.scrape, 0)
  assert.equal(s.lastHit, null)
  assert.equal(s.impact, 0)
  assert.equal(panel.geometry, box, '3D mesh must be restored to pristine stock geometry on repair')
  assert.deepEqual(panel.geometry.attributes.position.array, pristinePos)
  // Strictly preserved driving & pursuit state
  assert.equal(s.p.x, snap.x)
  assert.equal(s.p.y, snap.y)
  assert.equal(s.p.z, snap.z)
  assert.equal(s.p.yaw, snap.yaw)
  assert.equal(s.p.speed, snap.speed)
  assert.equal(s.p.side, snap.side)
  assert.equal(s.p.gear, snap.gear)
  assert.equal(s.wanted.stars, snap.stars)
  assert.equal(s.wanted.active, true)
  assert.equal(s.wanted.timer, snap.timer)
  assert.deepEqual(
    s.policeFleet.filter((c) => c.chasing).map((c) => c.id),
    snap.chasingIds,
  )

  // 2. Active Free-Roam street race: sim.repair() preserves active challenge run, elapsed time, gate index & velocity
  s.challenges.start('street')
  stepSim(s, 4.5, { gas: true })
  assert(s.challenges.run && s.challenges.run.started)
  s.recordHit(22, 0, 1, 0)
  assert(s.p.damage.events.length > 0)
  const raceSnap = {
    x: s.p.x,
    z: s.p.z,
    speed: s.p.speed,
    elapsed: s.challenges.run.elapsed,
    index: s.challenges.run.index,
  }
  s.repair()
  assert.equal(s.p.damage.events.length, 0)
  assert(s.challenges.run, 'Repair must NOT cancel active street race')
  assert.equal(s.challenges.run.elapsed, raceSnap.elapsed)
  assert.equal(s.challenges.run.index, raceSnap.index)
  assert.equal(s.p.x, raceSnap.x)
  assert.equal(s.p.z, raceSnap.z)
  assert.equal(s.p.speed, raceSnap.speed)

  // 3. Active F1 circuit race: sim.repair() preserves progress, time, speed & aero restoration
  const f1 = new Simulation(tracks[2])
  f1.countdown = 0
  stepSim(f1, 4, { gas: true })
  f1.recordHit(28, 0, 1, 0)
  assert(f1.p.damage.aero < 1)
  const f1Snap = { progress: f1.p.progress, time: f1.time, speed: f1.p.speed }
  f1.repair()
  assert.equal(f1.p.damage.aero, 1)
  assert.equal(f1.p.progress, f1Snap.progress)
  assert.equal(f1.time, f1Snap.time)
  assert.equal(f1.p.speed, f1Snap.speed)

  // 4. Static UI wiring check: R / #recover invokes sim.repair() (never sim.reset() or view.snap = true)
  const mainJs = fs.readFileSync(path.join(repoDir, 'main.js'), 'utf8')
  const recoverBlock = mainJs.match(/if \(k === 'recover'\) \{([\s\S]*?)\}/)
  assert(recoverBlock, 'Expected recover action handler in main.js')
  assert(recoverBlock[1].includes('sim.repair()'), 'R / #recover must call sim.repair()')
  assert(!recoverBlock[1].includes('sim.reset()'), 'R / #recover must NOT call sim.reset()')
  assert(!recoverBlock[1].includes('view.snap = true'), 'R / #recover must NOT snap camera')
  const html = fs.readFileSync(path.join(repoDir, 'index.html'), 'utf8')
  assert(/id="recover"[\s\S]*?aria-label="Repair car"/.test(html), '#recover aria-label should say Repair car')
})

test('calibrated race time limits on all 6 races allow normal completion and cleanly reset back to normal game/free roam on expiry', () => {
  // 1. Verify exported RACE_TIME_LIMITS covers all 6 races with realistic calibrated budgets
  assert.deepEqual(Object.keys(RACE_TIME_LIMITS).sort(), [
    'alpine',
    'coast-pass',
    'coast-street',
    'marina',
    'tokyo-pass',
    'tokyo-street',
  ])
  for (const [key, limit] of Object.entries(RACE_TIME_LIMITS)) {
    assert(Number.isFinite(limit) && limit >= 45 && limit <= 600, `Unexpected limit ${key}=${limit}`)
  }

  // 2. Circuit races (Alpine GP & Marina GP): normal 3-lap completion inside limit + clean expiry on timeout
  for (const ti of [2, 3]) {
    const track = tracks[ti]
    const sim = new Simulation(track)
    assert.equal(sim.timeLimit, RACE_TIME_LIMITS[track.id])
    assert.equal(sim.timedOut, false)
    assert.equal(sim.timeRemaining, sim.timeLimit)

    // Countdown must NOT eat into race timeLimit
    stepSim(sim, 2.0, {})
    assert(sim.countdown > 0 && sim.time === 0 && sim.timeRemaining === sim.timeLimit)

    // Normal 3-lap run completes well inside timeLimit
    const p = sim.p
    for (let i = 0; i < 120 * (sim.timeLimit + 10) && !sim.finished; i++) {
      const goal = sim.road.at(p.progress + 6 + p.speed * 0.47)
      const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
      let target = 74
      for (let d = 0; d <= 120; d += 10) {
        const k = Math.abs(angle(sim.road.at(p.progress + d + 10).yaw - sim.road.at(p.progress + d - 10).yaw)) / 20
        target = Math.min(target, Math.sqrt(10 / (k + 0.0005) + 23 * d))
      }
      sim.tick(
        1 / 120,
        { gas: p.speed < target, brake: p.speed > target + 1, left: diff < -0.007, right: diff > 0.007, hand: false },
        { trans: 'auto', sens: DEFAULT_SENSITIVITY },
      )
    }
    assert.equal(sim.finished, true, `${track.name} should finish`)
    assert.equal(sim.timedOut, false, `${track.name} normal run must NOT time out (t=${sim.time.toFixed(1)}s / ${sim.timeLimit}s)`)
    assert(sim.time < sim.timeLimit && sim.timeRemaining > 20, `${track.name} should finish with human margin`)

    // Timeout expiry test: stalling past timeLimit marks timedOut & finished cleanly with 0 remaining
    const stalled = new Simulation(track)
    stalled.countdown = 0
    let finishCue = false
    stalled.cue = (k) => {
      if (k === 'finish') finishCue = true
    }
    stalled.time = stalled.timeLimit - 0.05
    stepSim(stalled, 0.2, {})
    assert.equal(stalled.timedOut, true, `${track.name} should mark timedOut on expiry`)
    assert.equal(stalled.finished, true, `${track.name} should finish cleanly on expiry`)
    assert.equal(stalled.timeRemaining, 0)
    assert.equal(finishCue, true)
    const stoppedTime = stalled.time
    stepSim(stalled, 0.5, { gas: true })
    assert.equal(stalled.time, stoppedTime, 'Timed-out circuit race must stay cleanly halted')
  }

  // 3. Free-roam races (Tokyo street/pass, Miami street/pass): normal completion inside limit + clean Free Roam reset on expiry
  for (const ti of [0, 1]) {
    const track = tracks[ti]
    for (const id of ['street', 'pass']) {
      const sim = new Simulation(track)
      const events = sim.challenges
      const expectedLimit = RACE_TIME_LIMITS[`${track.id}-${id}`]
      const ev = events.events.find((e) => e.id === id)
      assert.equal(ev.timeLimit, expectedLimit, `${track.id}-${id} timeLimit should match RACE_TIME_LIMITS`)

      // Normal completion inside calibrated time limit (street tested directly here; pass also covered in upstream + timed check)
      events.start(id)
      assert.equal(sim.countdown, 3)
      assert.equal(events.timeRemaining, expectedLimit)
      // Countdown does not consume race time limit
      stepSim(sim, 2.0, {})
      assert.equal(events.run.elapsed, 0)
      assert.equal(events.timeRemaining, expectedLimit)

      // Drive normal run to finish inside timeLimit
      const p = sim.p
      const route = events.run.event.route
      for (let i = 0; i < 120 * (expectedLimit + 10) && !events.result && !events.timedOut; i++) {
        const a = route.nearest(p.x, p.z)
        const goal = route.at(a.s + 5 + p.speed * 0.44)
        const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
        let target = 51
        for (let d = 0; d < 90; d += 5) {
          const bend = Math.abs(angle(route.at(a.s + d + 10).yaw - route.at(a.s + d - 10).yaw)) / 20
          target = Math.min(target, Math.sqrt(8.2 / (bend + 0.0005) + 14 * d))
        }
        sim.tick(
          1 / 120,
          { gas: p.speed < target, brake: p.speed > target + 1, left: diff < -0.015, right: diff > 0.015, hand: false },
          { trans: 'auto', sens: DEFAULT_SENSITIVITY },
        )
      }
      assert(events.result && !events.timedOut, `${track.id}-${id} normal run should finish inside ${expectedLimit}s`)

      // Timeout expiry: start race, finish countdown, expire timer -> cleanly returns to normal Free Roam!
      const expSim = new Simulation(track)
      const expEvents = expSim.challenges
      expEvents.start(id)
      stepSim(expSim, 3.1, {})
      assert.equal(expSim.countdown, 0)
      assert(expEvents.run && expEvents.run.started, `${track.id}-${id} should start after countdown even if player stalls`)
      expEvents.run.elapsed = expectedLimit - 0.05
      stepSim(expSim, 0.2, {})
      assert.equal(expEvents.run, null, `${track.id}-${id} expired run must clear challenges.run`)
      assert.equal(expEvents.result, null, `${track.id}-${id} expiry must not trigger win-modal result`)
      assert(expEvents.timedOut && expEvents.timedOut.event.id === id)
      assert.equal(expSim.countdown, 0, `${track.id}-${id} expiry must leave zero stuck countdown`)
      assert(expEvents.toast.includes('Time up'), `${track.id}-${id} expiry should show Time up toast`)
      assert(expEvents.wait > 0)
      assert(
        expSim.cars.every((c) => c.hidden === (c.rival != null)),
        `${track.id}-${id} expiry must restore all civilian traffic and hide race rivals`,
      )
      // Verify normal Free Roam driving & police patrol resume immediately without broken state
      stepSim(expSim, 1.0, { gas: true })
      assert(expSim.policeFleet.every((c) => !c.hidden), `${track.id}-${id} expiry must resume patrolling police`)
      assert(expSim.p.speed > 5, `${track.id}-${id} player must drive normally in Free Roam after expiry`)
    }
  }
})

test('minimalist HUD removes gyro/compass/steer/police-popup clutter, hides civilian map dots, and keeps corrected heading-up rotation', () => {
  // Mathematical proof of corrected Heading-Up map rotation: rotating forward (sin(yaw), -cos(yaw)) by -yaw ALWAYS maps to (0, -1) UP
  for (const yaw of [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI / 2, -2.3]) {
    const fx = Math.sin(yaw),
      fz = -Math.cos(yaw)
    const rot = -yaw
    const rx = fx * Math.cos(rot) - fz * Math.sin(rot)
    const ry = fx * Math.sin(rot) + fz * Math.cos(rot)
    assert(Math.abs(rx) < 1e-12 && Math.abs(ry - -1) < 1e-12)
  }

  const mainJs = fs.readFileSync(path.join(repoDir, 'main.js'), 'utf8')
  assert(/const mapRot = -p\.yaw/.test(mainJs), 'main.js must rotate map by -p.yaw')
  assert(!/m\.rotate\(p\.yaw\)/.test(mainJs), 'Legacy inverted m.rotate(p.yaw) must be removed')
  assert(/if \(!race && c\.rival == null\) continue/.test(mainJs), 'Civilian traffic white dots must be hidden on map')
  assert(!/'N', '#ff4757'/.test(mainJs), 'N/E/S/W compass letters must be removed from map')

  const html = fs.readFileSync(path.join(repoDir, 'index.html'), 'utf8')
  assert(html.includes('id="wantedStars"'), 'Wanted stars HUD must exist')
  for (const removedId of ['policeHud', 'policeTimer', 'policeTitle', 'steerHud', 'steerBar', 'steerVal', 'navGyro', 'gyroHeading', 'gyroMode']) {
    assert(!html.includes(`id="${removedId}"`), `Technical HUD clutter id="${removedId}" must be removed`)
  }
})

test('police lose sight behind city walls, investigate last seen, search nearby intersections, end chase on timeout, and regain sight cleanly (planner only)', () => {
  // Police network size MUST remain 20->48->48->3 (3,507 params) with honest whole-episode validation split
  assert.equal(POLICE_INPUT_DIM, 20)
  assert.equal(POLICE_HIDDEN_DIM, 48)
  const jsonModel = JSON.parse(fs.readFileSync(path.join(repoDir, 'assets', 'police-ai-model.json'), 'utf8'))
  assert.deepEqual(jsonModel.arch, [20, 48, 48, 3])
  assert.equal(jsonModel.meta?.valSplit, 'by_episode')

  // 1. Line-of-sight wall raycast checks
  const s = new Simulation(tracks[0])
  s.cars = []
  const city = s.city
  const cop = s.policeFleet[0]
  const openTarget = city.pose(0, 0, 0)
  Object.assign(cop, city.pose(0, 45, 0))
  assert.equal(hasPoliceLineOfSight(s, cop, openTarget.x, openTarget.z), true, 'Open street within range should have clear LOS')

  const farTarget = city.pose(0, -180, 0)
  assert.equal(hasPoliceLineOfSight(s, cop, farTarget.x, farTarget.z), false, 'Target beyond max visual sight range must not have LOS')

  // Across solid city building block (diagonal between avenue x=0 and x=stepX mid-block)
  Object.assign(cop, city.pose(s.stepX, -s.stepZ * 0.5, 0))
  assert.equal(hasPoliceLineOfSight(s, cop, openTarget.x, openTarget.z), false, 'City building block must block police LOS')

  // 2. Lose sight -> drive to last seen ('investigate') -> sweep nearby intersections ('search') -> chase timeout ends pursuit
  const lastSeen = city.pose(0, 0, 0)
  const hiddenPlayer = city.pose(-s.stepX * 2, -s.stepZ * 2, 0)
  Object.assign(s.p, hiddenPlayer, { speed: 0, side: 0, turn: 0 })
  s.locate()
  const c0 = s.policeFleet[0],
    c1 = s.policeFleet[1]
  Object.assign(c0, city.pose(0, 56, 0), { speed: 12, side: 0, turn: 0, chasing: true, roleIdx: 0 })
  Object.assign(c1, city.pose(0, 74, 0), { speed: 12, side: 0, turn: 0, chasing: true, roleIdx: 1 })
  for (const c of [c0, c1]) {
    s.locatePolice(c)
    s.snapPolicePrev(c)
  }
  s.wanted.stars = 2
  s.wanted.timer = 70
  s.wanted.active = true
  s.wanted.sightLost = false
  s.wanted.searchPhase = 'chase'
  s.wanted.searchTimer = 0
  s.wanted.searchLimit = 10
  s.wanted.lastSeenX = lastSeen.x
  s.wanted.lastSeenZ = lastSeen.z
  s.wanted.lastSeenYaw = lastSeen.yaw

  assert.equal(hasPoliceLineOfSight(s, c0, s.p.x, s.p.z), false)
  assert.equal(hasPoliceLineOfSight(s, c1, s.p.x, s.p.z), false)
  const initDistToLast = Math.hypot(c0.x - lastSeen.x, c0.z - lastSeen.z)

  stepSim(s, 1.5, {}, { trans: 'auto' })
  assert.equal(s.wanted.sightLost, true, 'Pursuit should flag sightLost when no cruiser sees player')
  assert(
    s.wanted.searchPhase === 'investigate' || s.wanted.searchPhase === 'search',
    `Expected investigate/search phase, got ${s.wanted.searchPhase}`,
  )
  const afterInvestDist = Math.hypot(c0.x - lastSeen.x, c0.z - lastSeen.z)
  assert(afterInvestDist < initDistToLast - 8, `Cruiser should drive toward last seen (${initDistToLast.toFixed(1)} -> ${afterInvestDist.toFixed(1)})`)

  stepSim(s, 4.5, {}, { trans: 'auto' })
  assert.equal(s.wanted.searchPhase, 'search', 'After reaching/investigating last seen, cruisers must transition to search phase')
  assert(
    Array.isArray(c0.searchNodes) && c0.searchNodes.length >= 2,
    'Search phase should generate distinct nearby intersection waypoints',
  )

  stepSim(s, 4.5, {}, { trans: 'auto' })
  assert.equal(s.wanted.stars, 0, 'Chase must end cleanly when search timer exceeds limit without regaining sight')
  assert.equal(s.wanted.active, false)
  assert.equal(s.wanted.sightLost, false)
  assert(s.policeFleet.every((c) => !c.chasing), 'All cruisers must return to calm patrol after chase timeout')

  // 3. Regaining sight during search immediately restores live chase & resets search timer
  const s2 = new Simulation(tracks[0])
  s2.cars = []
  const ch0 = s2.policeFleet[0],
    ch1 = s2.policeFleet[1]
  Object.assign(ch0, s2.city.pose(0, 46, 0), { speed: 10, side: 0, turn: 0, chasing: true, roleIdx: 0 })
  Object.assign(ch1, s2.city.pose(s2.stepX, -s2.stepZ, 0), { speed: 10, side: 0, turn: 0, chasing: true, roleIdx: 1 })
  Object.assign(s2.p, s2.city.pose(0, 8, 0), { speed: 0, side: 0, turn: 0 })
  s2.locate()
  s2.locatePolice(ch0)
  s2.locatePolice(ch1)
  s2.wanted.stars = 2
  s2.wanted.timer = 70
  s2.wanted.active = true
  s2.wanted.sightLost = true
  s2.wanted.searchPhase = 'search'
  s2.wanted.searchTimer = 12
  s2.wanted.searchLimit = POLICE_SEARCH_SECONDS
  s2.wanted.lastSeenX = 999
  s2.wanted.lastSeenZ = 999

  stepSim(s2, 0.25, {}, { trans: 'auto' })
  assert.equal(s2.wanted.sightLost, false, 'Spotting player again must clear sightLost immediately')
  assert.equal(s2.wanted.searchPhase, 'chase')
  assert.equal(s2.wanted.searchTimer, 0)
  assert(Math.hypot(s2.wanted.lastSeenX - s2.p.x, s2.wanted.lastSeenZ - s2.p.z) < 2, 'lastSeen must snap to live player position on re-sight')
})

test('police calm patrol drives cleanly without sideways crashes and never clips inside normal traffic cars', () => {
  for (const ti of [0, 1]) {
    const s = new Simulation(tracks[ti])
    let severeWallHits = 0
    let deepTrafficOverlaps = 0
    for (let i = 0; i < 120 * 12; i++) {
      s.tick(1 / 120, {}, { trans: 'auto' })
      for (const cop of s.policeFleet) {
        if ((cop.wallClosing || 0) >= 6) severeWallHits++
        const fx = Math.sin(cop.yaw),
          fz = -Math.cos(cop.yaw),
          rx = Math.cos(cop.yaw),
          rz = Math.sin(cop.yaw)
        for (const o of s.cars) {
          if (o.hidden || o.rival != null) continue
          const dx = cop.x - o.x,
            dz = cop.z - o.z
          if (dx * dx + dz * dz >= 25) continue
          const along = Math.abs(dx * fx + dz * fz)
          const across = Math.abs(dx * rx + dz * rz)
          if (along < 3.4 && across < 1.45) deepTrafficOverlaps++
        }
      }
    }
    assert.equal(severeWallHits, 0, `${tracks[ti].id} calm patrol had ${severeWallHits} severe wall hits`)
    assert.equal(deepTrafficOverlaps, 0, `${tracks[ti].id} calm patrol clipped inside civilian traffic (${deepTrafficOverlaps} ticks)`)
  }

  // Active 3-star chase with full traffic must also keep physical separation from civilian cars
  const sc = new Simulation(tracks[0])
  sc.wanted.stars = 3
  sc.wanted.timer = 70
  sc.wanted.active = true
  sc.dispatchNearestPolice(3)
  let chaseDeepOverlaps = 0
  for (let i = 0; i < 120 * 8; i++) {
    sc.tick(1 / 120, { gas: sc.p.speed < 15 }, { trans: 'auto' })
    for (const cop of sc.policeFleet) {
      const fx = Math.sin(cop.yaw),
        fz = -Math.cos(cop.yaw),
        rx = Math.cos(cop.yaw),
        rz = Math.sin(cop.yaw)
      for (const o of sc.cars) {
        if (o.hidden || o.rival != null) continue
        const dx = cop.x - o.x,
          dz = cop.z - o.z
        if (dx * dx + dz * dz >= 25) continue
        if (Math.abs(dx * fx + dz * fz) < 3.3 && Math.abs(dx * rx + dz * rz) < 1.4) chaseDeepOverlaps++
      }
    }
  }
  assert.equal(chaseDeepOverlaps, 0, `Chasing police clipped inside normal traffic (${chaseDeepOverlaps} ticks)`)
})

test('5-star all-side surround assigns road-aware front blocker and hysteresis keeps role switching low', () => {
  const s = new Simulation(tracks[0])
  s.cars = []
  const city = s.city
  Object.assign(s.p, city.pose(0, 0, 0), { speed: 18, side: 0, turn: 0 })
  s.locate()

  // Cruiser 1 is AHEAD on the same road (24 m ahead), while Cruiser 0 is closer BEHIND (14 m behind)
  const poses = [
    city.pose(0, 14, 0),
    city.pose(0, -24, 0),
    city.pose(-3.2, 26, 0),
    city.pose(3.2, 28, 0),
    city.pose(0, 56, 0),
  ]
  for (let i = 0; i < 5; i++) {
    Object.assign(s.policeFleet[i], poses[i], { speed: 18, side: 0, turn: 0, chasing: true, roleIdx: -1, roleHold: 0 })
    s.locatePolice(s.policeFleet[i])
  }
  assignPoliceRoles(s, s.policeFleet, 1 / 120)
  assert.equal(s.policeFleet[1].roleIdx, 1, 'Cruiser ahead along the road must be assigned Front Blocker (Role 1)')
  assert.equal(s.policeFleet[0].roleIdx, 0, 'Closest trailing cruiser must be assigned Rear Tail-Blocker (Role 0)')
  assert.deepEqual(
    s.policeFleet.map((c) => c.roleIdx).sort((a, b) => a - b),
    [0, 1, 2, 3, 4],
    '5-star chase must assign all 5 distinct surround roles (front, back, left, right, 5th wedge)',
  )

  // Live 15 s 5-star chase hysteresis check: switching rate must be dramatically lower than old 1.6-1.8 switches/s
  s.wanted.stars = 5
  s.wanted.timer = 70
  s.wanted.active = true
  s.wanted.roleSwitches = 0
  stepSim(s, 15, { gas: true }, { trans: 'auto' })
  const swPerSec = s.wanted.roleSwitches / 15
  assert(swPerSec < 0.75, `Role switching rate too high (${swPerSec.toFixed(2)}/s >= 0.75/s; hysteresis broken)`)
})

test('traffic-aware 18->32->32->3 ML Smart Rival encodes 2 nearest cars, splits validation by episode, and races cleanly in 6-car 125%/100% traffic', () => {
  assert.equal(RIVAL_INPUT_DIM, 18)
  const jsonModel = JSON.parse(fs.readFileSync(path.join(repoDir, 'assets', 'smart-rival-model.json'), 'utf8'))
  assert.deepEqual(jsonModel.arch, [18, 32, 32, 3])
  assert.equal(jsonModel.meta?.valSplit, 'by_episode')

  // Feature extraction sanity check for the 2 nearest active cars (including player)
  const sf = new Simulation(tracks[2])
  sf.countdown = 0
  const rival = sf.cars[0]
  for (let i = 1; i < sf.cars.length; i++) sf.cars[i].hidden = true
  const basePose = sf.road.at(100, 0)
  Object.assign(rival, basePose, { progress: 100, trackOffset: 0, speed: 45 })
  const pPose = sf.road.at(120, 3.0) // 20 m ahead, +3 m right
  Object.assign(sf.p, pPose, { progress: 120, speed: 40 })
  const r2 = sf.cars[1]
  r2.hidden = false
  Object.assign(r2, sf.road.at(135, -2.0), { progress: 135, trackOffset: -2.0, line: -2.0, lane: -2.0 })
  const feat = new Float32Array(RIVAL_INPUT_DIM)
  extractRivalFeatures(feat, sf, rival, sf.road.nearest(rival.x, rival.z), 0, 1.0, 0)
  assert(Math.abs(feat[14] - 20 / 50) < 0.05, `Expected nearest car gap ~0.40, got ${feat[14]}`)
  assert(Math.abs(feat[15] - 3 / 8) < 0.05, `Expected nearest car side ~0.375, got ${feat[15]}`)
  assert(Math.abs(feat[16] - 35 / 50) < 0.05, `Expected 2nd car gap ~0.70, got ${feat[16]}`)
  assert(Math.abs(feat[17] - -2 / 8) < 0.05, `Expected 2nd car side ~-0.25, got ${feat[17]}`)

  // When no cars are nearby, traffic features cleanly default to [1, 0, 1, 0]
  r2.hidden = true
  Object.assign(sf.p, sf.road.at(350, 0), { progress: 350 })
  extractRivalFeatures(feat, sf, rival, sf.road.nearest(rival.x, rival.z), 0, 1.0, 0)
  assert.deepEqual([feat[14], feat[15], feat[16], feat[17]], [1, 0, 1, 0])

  // 6-car traffic race at 125% strength / 100% competitiveness (dry on Alpine GP, rain on Marina GP)
  for (const [ti, weather] of [
    [2, 'clear'],
    [3, 'rain'],
  ]) {
    const sim = new Simulation(tracks[ti])
    sim.countdown = 0
    const car = sim.cars[0]
    const p = sim.p
    let wallHits = 0,
      offroadTicks = 0
    const startProg = car.progress
    for (let i = 0; i < 120 * 65 && car.progress - startProg < sim.road.length; i++) {
      const pRef = sim.road.nearest(p.x, p.z)
      const goal = sim.road.at(pRef.s + 10 + p.speed * 0.44, Math.sin(sim.time * 0.25) * 2.8)
      const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
      sim.tick(
        1 / 120,
        { gas: p.speed < 55 ? 1 : 0, brake: p.speed > 60 ? 0.5 : 0, steer: Math.max(-1, Math.min(1, diff * 2.4)), hand: 0 },
        { trans: 'auto', weather, rivalStrength: 125, rivalComp: 100 },
      )
      if (car.wallHit) wallHits++
      if (car.offroad) offroadTicks++
    }
    assert(car.progress - startProg >= sim.road.length, `${tracks[ti].id} (${weather}) Smart Rival should finish 1 full traffic lap`)
    assert.equal(wallHits, 0, `${tracks[ti].id} (${weather}) Smart Rival hit walls ${wallHits} times in 125%/100% traffic`)
    assert.equal(offroadTicks, 0, `${tracks[ti].id} (${weather}) Smart Rival went offroad ${offroadTicks} ticks in 125%/100% traffic`)
  }
})

test('patrolling police roam smoothly across city streets for 60s without intersection donuts, wall freezes, or post-chase loops, and pass parked cars cleanly', () => {
  for (const ti of [0, 1]) {
    // 1. Extended 45-second calm roaming with full civilian traffic: zero wall hits, zero intersection donuts, every unit keeps roaming!
    const s = new Simulation(tracks[ti])
    const yawAcc = s.policeFleet.map(() => 0)
    const prevYaw = s.policeFleet.map((c) => c.yaw)
    const pos15 = s.policeFleet.map((c) => [c.x, c.z])
    const minDisp15 = s.policeFleet.map(() => Infinity)
    let wallEvents = 0
    for (let i = 0; i < 120 * 45; i++) {
      s.tick(1 / 120, {}, { trans: 'auto' })
      for (let k = 0; k < s.policeFleet.length; k++) {
        const c = s.policeFleet[k]
        yawAcc[k] += Math.abs(angle(c.yaw - prevYaw[k]))
        prevYaw[k] = c.yaw
        if (c.wallHit && (c.wallClosing || 0) > 1.0) wallEvents++
        if (i > 0 && i % (120 * 15) === 0) {
          const d = Math.hypot(c.x - pos15[k][0], c.z - pos15[k][1])
          if (d < minDisp15[k]) minDisp15[k] = d
          pos15[k] = [c.x, c.z]
        }
      }
    }
    assert.equal(wallEvents, 0, `${tracks[ti].id} calm roaming hit walls (${wallEvents} ticks)`)
    for (let k = 0; k < s.policeFleet.length; k++) {
      assert(minDisp15[k] > 45, `${tracks[ti].id} cruiser ${k} stalled/circled during roaming (min 15s disp=${minDisp15[k].toFixed(1)}m)`)
      assert(yawAcc[k] / (2 * Math.PI) < 3.5, `${tracks[ti].id} cruiser ${k} spun excessive circles (${(yawAcc[k] / (2 * Math.PI)).toFixed(1)} turns in 45s)`)
    }

    // 2. Post-chase return to normal roaming (clearWanted() after 5-star chase): all 5 units disperse cleanly without circling!
    const s2 = new Simulation(tracks[ti])
    s2.wanted.stars = 5
    s2.wanted.timer = 70
    s2.wanted.active = true
    s2.dispatchNearestPolice(5)
    stepSim(s2, 16, { gas: true }, { trans: 'auto' })
    s2.clearWanted()
    const postPos = s2.policeFleet.map((c) => [c.x, c.z])
    const postMaxDisp = s2.policeFleet.map(() => 0)
    const postYaw = s2.policeFleet.map((c) => c.yaw)
    const postYawAcc = s2.policeFleet.map(() => 0)
    let postWalls = 0
    for (let i = 0; i < 120 * 30; i++) {
      s2.tick(1 / 120, {}, { trans: 'auto' })
      for (let k = 0; k < s2.policeFleet.length; k++) {
        const c = s2.policeFleet[k]
        postYawAcc[k] += Math.abs(angle(c.yaw - postYaw[k]))
        postYaw[k] = c.yaw
        if (c.wallHit && (c.wallClosing || 0) > 1.5) postWalls++
        const d = Math.hypot(c.x - postPos[k][0], c.z - postPos[k][1])
        if (d > postMaxDisp[k]) postMaxDisp[k] = d
      }
    }
    assert.equal(postWalls, 0, `${tracks[ti].id} post-chase return hit walls (${postWalls} ticks)`)
    for (let k = 0; k < s2.policeFleet.length; k++) {
      assert(postMaxDisp[k] > 55, `${tracks[ti].id} cruiser ${k} failed to resume roaming after chase (maxDisp=${postMaxDisp[k].toFixed(1)}m)`)
      assert(postYawAcc[k] / (2 * Math.PI) < 3.0, `${tracks[ti].id} cruiser ${k} spun intersection donuts after chase (${(postYawAcc[k] / (2 * Math.PI)).toFixed(1)} turns)`)
    }

    // 3. Parked-player passing: patrolling cruiser smoothly changes lanes around a parked player without hitting player or curb!
    const s3 = new Simulation(tracks[ti])
    s3.cars = []
    const laneOff = (ti === 0 ? -1 : 1) * 3.45
    Object.assign(s3.p, s3.city.pose(laneOff, -40, 0), { speed: 0 })
    s3.locate()
    const cop = s3.policeFleet[0]
    Object.assign(cop, s3.city.pose(laneOff, -12, 0), { speed: 13.5, side: 0, turn: 0 })
    cop.roamP0 = null
    s3.locatePolice(cop)
    let hitPlayer = false,
      hitWall = false
    for (let i = 0; i < 120 * 10; i++) {
      s3.tick(1 / 120, {}, { trans: 'auto' })
      if (Math.hypot(cop.x - s3.p.x, cop.z - s3.p.z) < 2.1) hitPlayer = true
      if (cop.wallHit && (cop.wallClosing || 0) > 0.5) hitWall = true
    }
    assert(cop.z < s3.p.z - 15, `${tracks[ti].id} patrolling cruiser should smoothly pass parked player (copZ=${cop.z.toFixed(1)} vs pZ=${s3.p.z.toFixed(1)})`)
    assert.equal(hitPlayer, false, `${tracks[ti].id} patrolling cruiser must not hit parked player while passing`)
    assert.equal(hitWall, false, `${tracks[ti].id} patrolling cruiser must not hit curb/wall while passing`)
  }
})

test('unified motorsport box theme covers all dropdowns, thumb-mounted slider boxes, dialogs, HUD, and credits without off-theme cyan', () => {
  const html = fs.readFileSync(path.join(repoDir, 'index.html'), 'utf8')
  const css = fs.readFileSync(path.join(repoDir, 'style.css'), 'utf8')
  const js = fs.readFileSync(path.join(repoDir, 'main.js'), 'utf8')
  const credits = fs.readFileSync(path.join(repoDir, 'credits.html'), 'utf8')

  // 1. Accessible dialog labelling & single-line /// REDLINE colour-fill loader (no progress bar, steady 3 slashes)
  assert(/<dialog[^>]*id="panel"[^>]*aria-labelledby="panelTitle"/.test(html))
  assert(/<h2[^>]*id="panelTitle"/.test(html))
  assert(!html.includes('load-bar'), 'Loading screen must NOT show a separate progress bar')
  assert(!css.includes('.load-bar'), 'Legacy .load-bar CSS must be removed')

  const loadingMatch = html.match(/<div\s+id="loading"[\s\S]*?<\/div>\s*<dialog/)
  assert(loadingMatch, '#loading container must exist')
  const loadingMarkup = loadingMatch[0]
  assert(loadingMarkup.includes('role="progressbar"'), '#loading must expose progressbar semantics')
  assert(loadingMarkup.includes('load-lockup-base') && loadingMarkup.includes('load-lockup-fill'), '#loading must render ghost base + colour-fill lockup layers')
  assert(!loadingMarkup.includes('class="slash"'), 'Three logo slashes must stay steady as-is (no staggered bouncing slashes)')
  const lockupIdx = loadingMarkup.indexOf('REDLINE')
  const pctIdx = loadingMarkup.indexOf('id="loadPct"')
  assert(lockupIdx > 0 && pctIdx > lockupIdx, 'Loading percentage (#loadPct) must appear below the single-line /// REDLINE lockup')

  // 2. All 5 progressive sliders wrapped in .slider-box with thumb-mounted .slider-thumb-val outputs
  for (const [rangeId, outId] of [
    ['sens', 'percent'],
    ['steerAngle', 'steerAngleOut'],
    ['rivalStrength', 'rivalStrengthOut'],
    ['rivalComp', 'rivalCompOut'],
    ['roadMotion', 'motionPercent'],
  ]) {
    const blockRe = new RegExp(
      `<div class="slider-box">[\\s\\S]*?id="${rangeId}"[^>]*type="range"[\\s\\S]*?<output id="${outId}" class="slider-thumb-val" for="${rangeId}"></output>[\\s\\S]*?</div>`,
    )
    assert(blockRe.test(html), `Slider #${rangeId} must be wrapped in .slider-box with .slider-thumb-val #${outId}`)
  }

  // 3. Dynamic slider progress + thumb position sync in main.js
  assert(js.includes('function syncSlider(el)'))
  assert(js.includes('--slider-progress'))
  assert(js.includes('--pct'))
  assert(js.includes('syncAllSliders()'))

  // 4. Unified branded dropdowns (base-select + fallback), thumb badge positioning, scrollbars, and modal overscroll containment
  assert(css.includes('appearance: base-select'))
  assert(css.includes('select::picker(select)'))
  assert(css.includes('select::picker-icon'))
  assert(css.includes('@supports not (appearance: base-select)'))
  assert(css.includes('.slider-thumb-val'))
  assert(css.includes('::-webkit-slider-runnable-track'))
  assert(css.includes('::-moz-range-progress'))
  assert(css.includes('scrollbar-color:'))
  assert(css.includes('@supports not (scrollbar-color: auto)'))
  assert(css.includes('dialog:modal'))
  assert(css.includes('overscroll-behavior: contain'))

  // 5. Credits page shares the same acid-lime + obsidian carbon box theme
  assert(credits.includes('--lime: #c0ff23'))
  assert(credits.includes('class="back-btn"'))
  assert(credits.includes('class="box"'))

  // 6. Zero legacy off-theme cyan/teal leftovers across UI markup, stylesheet, canvas maps, and credits
  for (const [name, content] of [
    ['index.html', html],
    ['style.css', css],
    ['main.js', js],
    ['credits.html', credits],
  ]) {
    for (const stale of ['#86efff', '#57deff', '#65f1ff', '#1cf2ff', '#1b2c3b']) {
      assert(!content.toLowerCase().includes(stale), `Stale off-theme color ${stale} found in ${name}`)
    }
  }
})

test('custom motorsport cursor, actions, loader sync, win celebrations, and 3-slash staggered loader are wired site-wide', () => {
  const html = fs.readFileSync(path.join(repoDir, 'index.html'), 'utf8')
  const css = fs.readFileSync(path.join(repoDir, 'style.css'), 'utf8')
  const js = fs.readFileSync(path.join(repoDir, 'main.js'), 'utf8')
  const credits = fs.readFileSync(path.join(repoDir, 'credits.html'), 'utf8')
  const cursorJs = fs.readFileSync(path.join(repoDir, 'cursor.js'), 'utf8')
  const cursorCss = fs.readFileSync(path.join(repoDir, 'cursor.css'), 'utf8')
  const worldJs = fs.readFileSync(path.join(repoDir, 'world.js'), 'utf8')
  const garageJs = fs.readFileSync(path.join(repoDir, 'garage.js'), 'utf8')
  const audioJs = fs.readFileSync(path.join(repoDir, 'audio.js'), 'utf8')

  // 1. Site-wide stylesheet & module wiring (main app + credits page)
  assert(html.includes('href="cursor.css"'))
  assert(credits.includes('href="cursor.css"'))
  assert(credits.includes("from './cursor.js'"))
  assert(js.includes("from './cursor.js'"))

  // 2. Dual top-layer popover cursor (#cursorRipples + #customCursor):
  //    compact 18px simple dart, zero corner brackets, custom top-layer dropdowns (.rl-select-menu)
  //    so cursor stays strictly ON TOP of open dropdowns & dialogs, click ripples, text I-beam,
  //    pulsing grab aura + bottom [ ‹ › ] pill, no duplicated loading/progress, win celebration
  assert(cursorJs.includes('export function initCustomCursor'))
  assert(cursorJs.includes('function promoteCursorToTopLayer'))
  assert(cursorJs.includes("ripplesEl.setAttribute('popover', 'manual')"))
  assert(cursorJs.includes("cursorEl.setAttribute('popover', 'manual')"))
  assert(cursorJs.includes('HTMLDialogElement.prototype.showModal'))
  assert(cursorJs.includes('HTMLElement.prototype.showPopover'))
  assert(cursorJs.includes('document.fullscreenElement'))
  assert(cursorJs.includes('{ capture: true, passive: true }'))
  assert(cursorJs.includes('function enhanceSelect'))
  assert(cursorJs.includes("selectEl.closest('dialog')"), 'Custom dropdown menus inside modal <dialog> must stay inside the dialog subtree so showModal() does not mark them inert')
  assert(cursorJs.includes('function celebrate'))
  assert(cursorJs.includes('function isScreenLoadingVisible'))
  assert(cursorJs.includes('cursor-drag-pill'))
  assert(cursorJs.includes('cursor-resize-x'))
  assert(cursorJs.includes('>‹ ›<'))
  assert(cursorJs.includes('cursor-ibeam'))
  assert(cursorJs.includes('cursor-aura'))
  assert(!cursorJs.includes('rl-bracket'), 'Outer corner brackets around cursor must be removed')
  assert(!cursorCss.includes('rl-cursor-spin'), 'Cursor must NOT duplicate on-screen loading spinner')
  assert(cursorCss.includes('width: 18px;'))
  assert(cursorCss.includes('.cursor-resize-x'))
  assert(cursorCss.includes('::-webkit-slider-thumb'))
  assert(cursorCss.includes('::-moz-range-thumb'))
  assert(cursorCss.includes('dialog::backdrop'))
  assert(cursorCss.includes(':popover-open::backdrop'))
  assert(cursorCss.includes('cursor: none !important;'))
  assert(
    !/html[\s\S]{0,600}::-moz-/.test(cursorCss),
    '::-moz- vendor pseudo-elements must stay in an isolated CSS block so Chromium never drops the universal cursor:none rule',
  )
  assert(!css.includes('cursor: pointer;'), 'style.css must never force native OS pointer cursor')
  assert(!css.includes('cursor: ew-resize;'), 'style.css must never force native OS ew-resize cursor')
  assert(html.includes('id="customCursor"') && html.includes('popover="manual"'))
  assert(credits.includes('id="customCursor"') && credits.includes('popover="manual"'))
  assert(cursorCss.includes('.custom-cursor:popover-open'))
  assert(cursorCss.includes('.cursor-ripples:popover-open'))
  assert(cursorCss.includes('.rl-select-menu:popover-open'))
  assert(cursorCss.includes('.cursor-ripple'))
  assert(cursorCss.includes('.custom-cursor.is-win'))

  // 3. Real loading progress callbacks wired through launch -> world -> garage -> audio -> cursor
  assert(js.includes('function setLoadProgress'))
  assert(js.includes("'--load-pct'"))
  assert(js.includes('cursor.setLoading(true'))
  assert(js.includes('cursor.celebrate('))
  assert(worldJs.includes('async build(sim, quality, onProgress)'))
  assert(garageJs.includes('export async function roadCar(f1, night, glow, onProgress)'))
  assert(audioJs.includes('async prepare(race, onProgress)'))

  // 4. Single-line /// REDLINE colour-fill clip-path + reduced-motion support + self-healing top-layer cursor promotion
  assert(css.includes('.load-lockup-fill'))
  assert(css.includes('clip-path: inset('))
  assert(css.includes('--load-pct'))
  assert(!css.includes('@keyframes slashWave'), 'Old bouncing 3-slash animation must be replaced by colour-fill loading')
  assert(cursorJs.includes("fullscreenchange"))
  assert(cursorJs.includes("!cursorEl.matches(':popover-open')"))
})

test('Central Tokyo map overhaul: Imperial Palace void, sculpted warp, Bayshore flyover, submerged/core tunnels, police routing & real WebP assets', () => {
  const sim = new Simulation(tracks[0]) // Tokyo Drift
  const city = sim.city
  const miami = new Simulation(tracks[1]).city

  // 1. Exact core footprint & sculpted Central Tokyo road warp invariants
  assert.equal(sim.stepX, 128)
  assert.equal(sim.stepZ, 128)
  assert.equal(sim.X, 384)
  assert.equal(sim.Z, 384)
  assert(city.length > 1350 && city.length < 1600, `Unexpected Tokyo East Bypass length: ${city.length}`)
  assert(city.region.length > 10000)
  assert.equal(city.f(-128), 0)
  assert.equal(city.f(128), 0)
  assert.equal(city.g(-384), 0)
  assert.equal(city.g(-2.5), 0)
  assert.equal(city.g(384), 0)
  for (let z = -40; z <= 52; z += 2) assert.equal(city.f(z), 0, `f(${z}) must stay 0 on spawn straight`)
  let maxDf = 0,
    maxDg = 0
  for (let d = -384; d <= 384; d += 1) {
    maxDf = Math.max(maxDf, Math.abs((city.f(d + 0.01) - city.f(d - 0.01)) / 0.02))
    maxDg = Math.max(maxDg, Math.abs((city.g(d + 0.01) - city.g(d - 0.01)) / 0.02))
  }
  assert(maxDf <= 0.36 && maxDg <= 0.36, `Road warp slopes too steep: df=${maxDf.toFixed(3)}, dg=${maxDg.toFixed(3)}`)

  // 2. Imperial Palace void (-1, -1): blocked node, split lines, 4-sided moat wall pushback, recover(), 0 traffic inside
  assert.equal(city.isBlockedNode(-1, -1), true)
  assert.equal(miami.isBlockedNode(-1, -1), false)
  assert.equal(city.isPalace(-128, -128), true)
  assert.equal(city.isPalace(0, -128), false)
  assert.equal(city.isPalace(-256, -128), false)
  assert.equal(city.isPalace(-128, 0), false)
  assert.equal(city.isPalace(-128, -256), false)
  assert.equal(miami.isPalace(-128, -128), false)
  for (const line of city.lines) {
    if (line === city.path || line === city.region.path) continue
    for (const pt of line) {
      const loc = city.local(pt.x, pt.z)
      assert.equal(city.isPalace(loc.x, loc.z), false, `Street line penetrated Imperial Palace at (${loc.x.toFixed(1)}, ${loc.z.toFixed(1)})`)
    }
  }
  // Pushback along all 4 Imperial Palace ramparts (East, West, South, North)
  for (const [lx, lz, expX, expZ] of [
    [-10.2, -128, 1, 0],
    [-245.8, -128, -1, 0],
    [-128, -10.2, 0, 1],
    [-128, -245.8, 0, -1],
  ]) {
    const w = city.world(lx, lz)
    const hits = []
    city.wall(w.x, w.z, (nx, nz, d) => hits.push({ nx, nz, d }))
    assert.equal(hits.length, 1, `Expected Palace rampart hit at local (${lx}, ${lz})`)
    assert(hits[0].d > 0.5 && hits[0].d < 1.5)
    assert(hits[0].nx * expX + hits[0].nz * expZ > 0.7, `Palace normal should push outward onto Uchibori-dori`)
  }
  const rec = city.recover({ ...city.world(-128, -120), yaw: 0 })
  const recLoc = city.local(rec.x, rec.z)
  assert.equal(city.isPalace(recLoc.x, recLoc.z), false, 'recover() from Palace interior must land on Uchibori-dori')

  // Live city traffic must never spawn or drive inside the Imperial Palace
  stepSim(sim, 10, {}, { trans: 'auto' })
  for (const c of sim.cars) {
    if (c.hidden || city.outside(c.x, c.z) || city.bypass(c.x, c.z)) continue
    const loc = city.local(c.x, c.z)
    assert.equal(city.isPalace(loc.x, loc.z), false, `Traffic car entered Imperial Palace at (${loc.x.toFixed(1)}, ${loc.z.toFixed(1)})`)
  }

  // 3. Decoupled elevation on East Bypass (sim.mile stays strictly null; flat [0..200]; +11.5 m flyover; -6.0 m bay tunnel)
  for (let s = 0; s <= 200; s += 20) {
    const q = city.at(s)
    assert.equal(q.y, 0, `East Bypass s=${s} must stay flat at y=0`)
    assert.equal(q.grade, 0, `East Bypass s=${s} must stay flat grade=0`)
    const surf = city.surfaceAt(q.x, q.z)
    assert.equal(surf.mile, null)
    assert.equal(surf.base, null)
    assert.equal(surf.tunnel, false)
  }
  const flyPt = city.at(480)
  assert(flyPt.y > 11.4 && flyPt.y < 11.6, `Bayshore Flyover should reach +11.5 m, got ${flyPt.y}`)
  Object.assign(sim.p, flyPt, { speed: 20, side: 0, turn: 0 })
  sim.locate()
  assert.equal(sim.mile, null, 'sim.mile must stay null on East Bypass flyover')
  assert(sim.roadBase && Math.abs(sim.roadBase.y - flyPt.y) < 0.05)
  assert.equal(sim.tunnel, false)
  assert(Math.abs(sim.p.y - (flyPt.y + elevation(flyPt.x, flyPt.z, false))) < 1e-4)

  const tunPt = city.at(1060)
  assert(tunPt.y < -5.8 && tunPt.y > -6.1, `Tokyo Bay Tunnel should descend to -6.0 m, got ${tunPt.y}`)
  Object.assign(sim.p, tunPt, { speed: 20, side: 0, turn: 0 })
  sim.locate()
  assert.equal(sim.mile, null, 'sim.mile must stay null inside Tokyo Bay Tunnel')
  assert.equal(sim.tunnel, true, 'Tokyo Bay Submerged Tunnel must activate sim.tunnel')
  assert(Math.abs(sim.p.y - (tunPt.y + elevation(tunPt.x, tunPt.z, false))) < 1e-4)

  // Police cruiser & bypass traffic car grounding on Bayshore Flyover & Tunnel
  const cop = sim.policeFleet[0]
  Object.assign(cop, flyPt, { speed: 20, side: 0, turn: 0 })
  sim.locatePolice(cop)
  assert.equal(cop.mile, null)
  assert(Math.abs(cop.y - (flyPt.y + elevation(flyPt.x, flyPt.z, false))) < 1e-4)
  const bypCar = sim.cars.find((c) => c.bypass)
  assert(bypCar)
  bypCar.path = 480
  bypCar.follow(bypCar, 0)
  assert(bypCar.y > 10, `East Bypass traffic car should elevate on flyover, got y=${bypCar.y}`)

  // 4. Core city mid-block underpasses (strictly clear of intersections, Imperial Palace, Shuto C1 & lamp/tree exclusions)
  assert.equal(city.underpasses.length, 4)
  for (const u of city.underpasses) {
    assert(u.max - u.min >= 50)
    assert(Math.abs(u.line) !== 2 * city.sx, `Underpass ${u.id} should stay clear of overhead Shuto C1 viaduct`)
    const mid = 0.5 * (u.min + u.max)
    const insideW = u.axis === 'z' ? city.world(u.line, mid) : city.world(mid, u.line)
    const outW = u.axis === 'z' ? city.world(u.line, u.max + 36) : city.world(u.max + 36, u.line)
    assert(city.coreUnderpass(insideW.x, insideW.z)?.id === u.id)
    assert.equal(city.coreUnderpass(outW.x, outW.z), null)
    // nearUnderpass must catch sidewalk lamps (+-10.35 m) and trees (+-12.0 m) cleanly
    const lampLx = u.axis === 'z' ? u.line + 10.35 : mid
    const lampLz = u.axis === 'z' ? mid : u.line + 10.35
    assert.equal(city.nearUnderpass(lampLx, lampLz), true, `nearUnderpass must exclude sidewalk lamps along ${u.id}`)
    Object.assign(sim.p, insideW)
    sim.locate()
    assert.equal(sim.tunnel, true, `Underpass ${u.id} must trigger sim.tunnel`)
    Object.assign(cop, outW)
    assert.equal(hasPoliceLineOfSight(sim, cop, insideW.x, insideW.z), false, `Underpass ${u.id} portal must occlude police LOS`)
  }

  // 5. Police Dijkstra, T-junction pursuit guard & live 5-star chase route cleanly around Imperial Palace (-1, -1)
  const compatHop = nextCityIntersection(0, 0, 2, -2, 128, 128)
  assert.equal(Math.abs(compatHop.ix) + Math.abs(compatHop.iz), 1)
  const palaceHop = nextCityIntersection(-1, 0, -1, -2, 128, 128, city)
  assert(!(palaceHop.ix === -1 && palaceHop.iz === -1), 'Police pathfinder must route around Imperial Palace node (-1, -1)')
  assert(palaceHop.ix === 0 || palaceHop.ix === -2)

  // T-junction guard: approaching (-1, 0) horizontally when player hugs the north curb (-9.05 m) must NOT fillet into (-1, -1)
  const tjSim = new Simulation(tracks[0])
  tjSim.cars = []
  Object.assign(tjSim.p, tjSim.city.pose(-128, -9.05, -Math.PI / 2), { speed: 12, side: 0, turn: 0 })
  tjSim.locate()
  Object.assign(tjSim.policeFleet[0], tjSim.city.pose(-40, 0, -Math.PI / 2), { speed: 18, side: 0, turn: 0, chasing: true, roleIdx: 0 })
  tjSim.locatePolice(tjSim.policeFleet[0])
  const tjPlan = computePursuitPlan(tjSim, tjSim.policeFleet[0], 0)
  assert(Math.abs(tjPlan.turnFar) < 0.35, `Police must not plan a 90° fillet into blocked Palace node (-1,-1), got turnFar=${tjPlan.turnFar}`)

  const chaseSim = new Simulation(tracks[0])
  chaseSim.cars = []
  Object.assign(chaseSim.p, chaseSim.city.pose(-128, -256, Math.PI / 2), { speed: 15, side: 0, turn: 0 })
  chaseSim.locate()
  chaseSim.wanted.stars = 5
  chaseSim.wanted.timer = 70
  chaseSim.wanted.active = true
  chaseSim.dispatchNearestPolice(5)
  let severeWallHits = 0
  for (let i = 0; i < 120 * 10; i++) {
    chaseSim.tick(1 / 120, { gas: chaseSim.p.speed < 14 }, { trans: 'auto' })
    for (const c of chaseSim.policeFleet) {
      if ((c.wallClosing || 0) >= 8) severeWallHits++
      if (!chaseSim.city.outside(c.x, c.z) && !chaseSim.city.bypass(c.x, c.z)) {
        const cl = chaseSim.city.local(c.x, c.z)
        assert.equal(chaseSim.city.isPalace(cl.x, cl.z), false, 'Chasing police unit entered Imperial Palace')
      }
    }
  }
  assert.equal(severeWallHits, 0, `5-star chase around Imperial Palace had ${severeWallHits} severe wall hits`)

  // 6. Cartographic mapFeatures, districtName(), real WebP assets, credits & 3D scene build
  assert(city.mapFeatures && city.mapFeatures.water.length >= 3 && city.mapFeatures.parks.length >= 2)
  assert(city.mapFeatures.flyovers.length >= 2 && city.mapFeatures.tunnels.length >= 5)
  assert.equal(miami.mapFeatures, null)
  assert.equal(miami.districtName(0, 0), null)
  assert(city.districtName(0, 0).includes('Imperial Palace'))
  assert(city.districtName(flyPt.x, flyPt.z).includes('Bayshore Flyover'))
  assert(city.districtName(tunPt.x, tunPt.z).includes('Tokyo Bay Tunnel'))

  const tokyoAssets = [
    'tokyo-stone.webp',
    'tokyo-concrete.webp',
    'tokyo-tile.webp',
    'tokyo-brick.webp',
    'tokyo-roof.webp',
    'tokyo-facade.webp',
    'tokyo-paver.webp',
    'tokyo-ginkgo.webp',
  ]
  const creditsMd = fs.readFileSync(path.join(repoDir, 'CREDITS.md'), 'utf8')
  const creditsHtml = fs.readFileSync(path.join(repoDir, 'credits.html'), 'utf8')
  let tokyoBytes = 0
  for (const name of tokyoAssets) {
    const p = path.join(repoDir, 'assets', name)
    assert(fs.existsSync(p), `Missing bundled Central Tokyo asset: assets/${name}`)
    tokyoBytes += fs.statSync(p).size
    assert(creditsMd.includes(name), `CREDITS.md missing attribution for ${name}`)
    assert(creditsHtml.includes(name), `credits.html missing attribution for ${name}`)
  }
  assert(tokyoBytes < 600 * 1024, `New Tokyo WebP assets should stay compact (<600 KB), got ${tokyoBytes}`)

  // Smoke-test 3D scene build for Central Tokyo with zero NaN vertices/matrices and zero missing texture files
  const prevDoc = globalThis.document
  const loadedPaths = new Set()
  const makeCtx = () => ({
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    fillRect() {}, strokeRect() {}, clearRect() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, fillText() {},
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
    createLinearGradient() { return { addColorStop() {} } },
    createRadialGradient() { return { addColorStop() {} } },
  })
  globalThis.document = {
    createElementNS: (_ns, tag) =>
      tag === 'img'
        ? { addEventListener() {}, removeEventListener() {}, set src(v) { loadedPaths.add(v) } }
        : { width: 256, height: 256, style: {}, getContext: () => makeCtx() },
    createElement: () => ({ width: 256, height: 256, style: {}, getContext: () => makeCtx() }),
  }
  try {
    const scene = new T.Scene()
    const update = environment(scene, new Simulation(tracks[0]), new T.Texture())
    const cam = new T.PerspectiveCamera(60, 1.6, 0.1, 1200)
    update(0.1, cam)
    for (const rel of loadedPaths) assert(fs.existsSync(path.join(repoDir, rel)), `Missing 3D texture: ${rel}`)
    let bad = 0
    scene.traverse((o) => {
      if (o.isInstancedMesh) {
        const arr = o.instanceMatrix.array
        for (let i = 0; i < o.count * 16; i++) if (!Number.isFinite(arr[i])) bad++
      } else if (o.isMesh && o.geometry?.attributes?.position) {
        const arr = o.geometry.attributes.position.array
        for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) bad++
      }
    })
    assert.equal(bad, 0, `Central Tokyo 3D scene produced ${bad} non-finite vertices/matrices`)
  } finally {
    globalThis.document = prevDoc
  }
})
