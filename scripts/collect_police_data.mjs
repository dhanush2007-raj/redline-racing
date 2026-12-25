import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Simulation, tracks, angle } from '../simulation.js'
import {
  computePursuitPlan,
  extractPoliceFeatures,
  expertPolicePolicy,
  inferPolicePolicy,
  setPoliceModel,
  POLICE_INPUT_DIM,
} from '../police-ai.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const mode = args[0] || 'collect' // 'collect' | 'dagger' | 'eval'
const outPath = args[1] || path.join(__dirname, '..', 'scratch_police_data.bin')
const modelPath = args[2] || null

if (modelPath && fs.existsSync(modelPath)) {
  const model = JSON.parse(fs.readFileSync(modelPath, 'utf8'))
  setPoliceModel(model)
}

// Scripted fleeing player driver for city (follows random loops/turns) & circuit (follows track).
function playerEscapeInput(sim, stepIdx) {
  const p = sim.p
  if (sim.race) {
    const ref = sim.road.nearest(p.x, p.z)
    const goal = sim.road.at(ref.s + 10 + p.speed * 0.44, Math.sin(sim.time * 0.35) * 4)
    const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
    let target = 56
    for (let d = 0; d <= 110; d += 15) {
      const k = Math.abs(angle(sim.road.at(ref.s + d + 10).yaw - sim.road.at(ref.s + d - 10).yaw)) / 20
      target = Math.min(target, Math.sqrt(11 / (k + 0.0005) + 20 * d))
    }
    return { gas: p.speed < target, brake: p.speed > target + 1.5, left: diff < -0.015, right: diff > 0.015, hand: false }
  }
  const city = sim.city
  if (city.outside(p.x, p.z)) {
    const ref = city.region.nearest(p.x, p.z)
    const goal = city.region.at(Math.min(city.region.length - 4, ref.s + 10 + p.speed * 0.4), 0)
    const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
    return { gas: p.speed < 34, brake: p.speed > 37, left: diff < -0.02, right: diff > 0.02, hand: false }
  }
  if (city.bypass(p.x, p.z)) {
    const ref = city.nearest(p.x, p.z)
    const goal = city.at(Math.min(city.length - 4, ref.s + 10 + p.speed * 0.4), 0)
    const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
    return { gas: p.speed < 32, brake: p.speed > 35, left: diff < -0.02, right: diff > 0.02, hand: false }
  }
  // In city grid: drive a dynamic multi-block loop turning at intersections every ~8s.
  const loc = city.local(p.x, p.z)
  const leg = Math.floor(stepIdx / (120 * 7)) % 4
  const targets = [
    [0, -city.sz],
    [city.sx, -city.sz],
    [city.sx, city.sz],
    [0, city.sz],
  ]
  const [tx, tz] = targets[leg]
  const dx = tx - loc.x,
    dz = tz - loc.z
  let wx = loc.x + Math.sign(dx) * Math.min(Math.abs(dx), 22)
  let wz = loc.z + Math.sign(dz) * Math.min(Math.abs(dz), 22)
  if (Math.abs(dx) > 10 && Math.abs(dz) > 10) {
    // Stay on current road until close to corner.
    if (leg % 2 === 0) wx = Math.round(loc.x / city.sx) * city.sx
    else wz = Math.round(loc.z / city.sz) * city.sz
  }
  const wp = city.world(wx, wz)
  const diff = angle(Math.atan2(wp.x - p.x, p.z - wp.z) - p.yaw)
  const target = Math.abs(diff) > 0.35 ? 16 : 30
  return { gas: p.speed < target, brake: p.speed > target + 2, left: diff < -0.02, right: diff > 0.02, hand: false }
}

const scenarios = [
  { trackIdx: 0, weather: 'clear', seconds: 32, startArea: 'city' },
  { trackIdx: 0, weather: 'rain', seconds: 32, startArea: 'city' },
  { trackIdx: 1, weather: 'clear', seconds: 32, startArea: 'city' },
  { trackIdx: 1, weather: 'rain', seconds: 28, startArea: 'city' },
  { trackIdx: 1, weather: 'rain', seconds: 28, startArea: 'bypass' },
  { trackIdx: 0, weather: 'clear', seconds: 28, startArea: 'mountain' },
  { trackIdx: 2, weather: 'clear', seconds: 32, startArea: 'circuit' },
  { trackIdx: 3, weather: 'rain', seconds: 32, startArea: 'circuit' },
]

function setupScenario(sc) {
  const sim = new Simulation(tracks[sc.trackIdx])
  sim.countdown = 0
  if (sc.startArea === 'bypass') {
    Object.assign(sim.p, sim.city.at(120, 0), { speed: 18 })
  } else if (sc.startArea === 'mountain') {
    Object.assign(sim.p, sim.city.region.at(320, 0), { speed: 20 })
  } else if (sc.startArea === 'circuit') {
    Object.assign(sim.p, sim.road.at(80, 0), { progress: 80, speed: 30 })
  } else {
    sim.p.speed = 16
  }
  sim.locate()
  sim.spawnPolice(70)
  return sim
}

const ROW_FLOATS = POLICE_INPUT_DIM + 3
const rows = []
const featBuf = new Float32Array(POLICE_INPUT_DIM)

if (mode === 'eval') {
  const results = []
  let allPass = true
  for (const sc of scenarios) {
    const sim = setupScenario(sc)
    let minD = Infinity,
      sumD = 0,
      samples = 0,
      stuckTicks = 0
    const ticks = Math.round(sc.seconds * 120)
    for (let i = 0; i < ticks; i++) {
      const inp = playerEscapeInput(sim, i)
      sim.tick(1 / 120, inp, { trans: 'auto', weather: sc.weather })
      if (!sim.police.active) break
      const d = Math.hypot(sim.p.x - sim.police.x, sim.p.z - sim.police.z)
      if (d < minD) minD = d
      sumD += d
      samples++
      if (Math.abs(sim.police.speed) < 1.5 && d > 10) stuckTicks++
    }
    const avgD = sumD / Math.max(1, samples)
    const ok = minD < 30 && avgD < 95 && stuckTicks < ticks * 0.20
    if (!ok) allPass = false
    results.push({
      track: tracks[sc.trackIdx].id,
      area: sc.startArea,
      weather: sc.weather,
      minDistM: +minD.toFixed(1),
      avgDistM: +avgD.toFixed(1),
      stuckPct: +((stuckTicks / Math.max(1, samples)) * 100).toFixed(1),
      ok,
    })
  }
  console.log(JSON.stringify({ allPass, results }, null, 2))
  process.exit(allPass ? 0 : 1)
}

for (let si = 0; si < scenarios.length; si++) {
  const sc = scenarios[si]
  const sim = setupScenario(sc)
  const ticks = Math.round(sc.seconds * 120)
  let rng = 1337 + si * 97
  const rand = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 4294967296)

  for (let i = 0; i < ticks; i++) {
    const inp = playerEscapeInput(sim, i)
    const cop = sim.police
    const plan = computePursuitPlan(sim, cop)
    extractPoliceFeatures(featBuf, sim, cop, plan)
    const label = expertPolicePolicy(sim, cop, plan)

    // Record every 2nd tick (60 Hz) for compact, rich coverage across all turning/braking states.
    if (i % 2 === 0 && cop.reverseTimer <= 0) {
      for (let k = 0; k < POLICE_INPUT_DIM; k++) rows.push(featBuf[k])
      rows.push(label.steer, label.gas, label.brake)
    }

    // In 'collect' mode run expert with slight exploration noise; in 'dagger' mode roll out the live NN.
    cop._useExpert = mode === 'collect'
    if (mode === 'collect' && i % 40 === 0 && rand() < 0.35) {
      cop.yaw += (rand() - 0.5) * 0.14
    }
    sim.tick(1 / 120, inp, { trans: 'auto', weather: sc.weather })
    if (!cop.active) sim.spawnPolice(70)
  }
}

const f32 = new Float32Array(rows)
fs.writeFileSync(outPath, Buffer.from(f32.buffer))
console.log(JSON.stringify({ mode, samples: rows.length / ROW_FLOATS, outPath }))
