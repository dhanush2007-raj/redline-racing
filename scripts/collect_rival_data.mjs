import fs from 'node:fs'
import { Simulation, tracks, LAPS, clamp, angle } from '../simulation.js'
import {
  extractRivalFeatures,
  inferSmartRival,
  expertRivalPolicy,
  setSmartRivalModel,
  RIVAL_INPUT_DIM,
} from '../ml-rival.js'

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=')
    return [k, rest.length ? rest.join('=') : true]
  }),
)

const mode = args.mode || 'expert' // 'expert' | 'dagger' | 'eval' | 'eval-traffic'
const trackFilter = args.track || 'all' // 'all' | 'alpine' | 'marina'
const outPath = args.out || null
const modelPath = args.model || null

if (modelPath) {
  const model = JSON.parse(fs.readFileSync(modelPath, 'utf8'))
  setSmartRivalModel(model)
}

function lcg(seed) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
}

function trackIndicesForFilter(filter) {
  if (filter === 'alpine') return [2]
  if (filter === 'marina') return [3]
  return [2, 3]
}

// Realistic scripted player driver for 6-car traffic episodes so the Smart Rival experiences
// real moving player traffic, overtakes, defending, and close-quarters passing!
function scriptedPlayerInput(sim, rngVal, paceFactor = 0.88) {
  const p = sim.p
  const ref = sim.road.nearest(p.x, p.z)
  const lane = Math.sin(sim.time * 0.23 + rngVal * 6.28) * 3.2
  const goal = sim.road.at(ref.s + 10 + Math.max(0, p.speed) * 0.44, lane)
  const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
  const wet = sim.climate?.wet || 0
  let target = 74 * paceFactor
  for (let d = 0; d <= 125; d += 15) {
    const k = Math.abs(angle(sim.road.at(ref.s + d + 10).yaw - sim.road.at(ref.s + d - 10).yaw)) / 20
    target = Math.min(target, Math.sqrt((12.5 * (1 - 0.16 * wet)) / (k + 0.0005) + 22 * d))
  }
  return {
    gas: p.speed < target ? 1 : 0,
    brake: p.speed > target + 2 ? clamp((p.speed - target) / 10, 0, 1) : 0,
    steer: clamp(diff * 2.4, -1, 1),
    hand: false,
  }
}

function runEpisode({
  trackIndex,
  episodeId = 0,
  laps = 2,
  pace = 1.0,
  comp = 55,
  wet = 0,
  useModel = false,
  perturb = false,
  withTraffic = false,
  playerPace = 0.88,
  seed = 1,
  collect = true,
  sampleStride = 3,
}) {
  const rng = lcg(seed)
  const sim = new Simulation(tracks[trackIndex])
  sim.countdown = 0
  if (!withTraffic) sim.cars = [sim.cars[0]]
  const car = sim.cars[0]
  const X = []
  const Y = []
  const ep = []

  // Optional initial lateral/heading perturbation to teach recovery from off-line states.
  if (perturb) {
    const startS = withTraffic ? 0 : rng() * sim.road.length
    const startOff = (rng() * 2 - 1) * (withTraffic ? 3.5 : 7.2)
    const pose = sim.road.at(startS, startOff)
    Object.assign(car, pose, {
      progress: startS,
      speed: withTraffic ? 12 + rng() * 14 : 20 + rng() * 45,
      side: (rng() * 2 - 1) * (withTraffic ? 1.5 : 3.5),
      turn: (rng() * 2 - 1) * 0.3,
      yaw: pose.yaw + (rng() * 2 - 1) * (withTraffic ? 0.12 : 0.24),
      gear: withTraffic ? 2 : 3,
    })
  }

  let laneTarget = car.lane
  let laneTimer = 0
  let brakePulse = 0
  let brakeTimer = 0
  let wallHits = 0
  let collisions = 0
  let prevWallHit = false
  let prevCarHit = false
  let offroadSteps = 0
  let maxAbsOffset = 0
  const targetDist = sim.road.length * laps
  const startProgress = car.progress
  const maxSteps = Math.round(120 * laps * 95)

  const rivalStrength = clamp(Math.round(pace * 100), 50, 125)
  const settings = {
    trans: 'auto',
    weather: wet > 0.5 ? 'rain' : 'clear',
    daytime: 'day',
    rivalStrength,
    rivalComp: comp,
    smartRival: true,
  }

  const playerPhase = rng()
  let step = 0

  if (withTraffic) {
    // Full real 6-car race step (player + 4 rail rivals + Smart Rival car 0) via sim.tick()!
    sim._smartRivalOverride = (s, c, ref, tOff, pScale, tBrake, f) => {
      const expert = expertRivalPolicy(s, c, ref, tOff, pScale, tBrake)
      if (collect && step % sampleStride === 0) {
        X.push(Array.from(f))
        Y.push([expert.steer, expert.gas, expert.brake])
        ep.push(episodeId)
      }
      if (useModel) {
        const pred = inferSmartRival(f)
        if (pred) return pred
      }
      return expert
    }

    for (; step < maxSteps && car.progress - startProgress < targetDist; step++) {
      sim.climate.wet = wet
      sim.climate.rain = wet
      if (perturb && step > 120 && step % 420 === 0 && rng() < 0.4) {
        car.yaw += (rng() * 2 - 1) * 0.14
        car.side += (rng() * 2 - 1) * 2.4
      }
      const pInp = scriptedPlayerInput(sim, playerPhase, playerPace)
      sim.tick(1 / 120, pInp, settings)
      if (sim.finished) {
        // Keep stepping if player finished slightly before car 0 completes target laps
        sim.finished = false
      }
      const absOff = Math.abs(car.trackOffset || 0)
      if (absOff > maxAbsOffset) maxAbsOffset = absOff
      if (car.offroad) offroadSteps++
      if (car.wallHit && !prevWallHit) wallHits++
      if (car.carHit && !prevCarHit) collisions++
      prevWallHit = !!car.wallHit
      prevCarHit = !!car.carHit
    }
    sim._smartRivalOverride = null
  } else {
    // Solo pace / perturbation episode (matches canonical 10-condition benchmark)
    for (; step < maxSteps && car.progress - startProgress < targetDist; step++) {
      sim.climate.wet = wet
      sim.climate.rain = wet

      if (perturb) {
        laneTimer -= 1 / 120
        if (laneTimer <= 0) {
          laneTarget = [-5.5, -2.75, 0, 2.75, 5.5][Math.floor(rng() * 5)]
          laneTimer = 1.6 + rng() * 2.8
        }
        brakeTimer -= 1 / 120
        if (brakeTimer <= 0) {
          brakePulse = rng() < 0.14 ? 0.35 + rng() * 0.65 : 0
          brakeTimer = brakePulse > 0 ? 0.5 + rng() * 0.8 : 2.5 + rng() * 5.0
        }
        if (step > 0 && step % 300 === 0 && rng() < 0.55) {
          car.yaw += (rng() * 2 - 1) * 0.18
          car.side += (rng() * 2 - 1) * 3.2
        }
      } else {
        const bend = angle(sim.road.at(car.progress + 55).yaw - sim.road.at(car.progress + 10).yaw)
        laneTarget = clamp(Math.sign(bend) * Math.min(5.0, Math.abs(bend) * 9), -5.0, 5.0)
        brakePulse = 0
      }

      const laneInfo = {
        lane: laneTarget,
        blocked: brakePulse > 0,
        leadGap: brakePulse > 0 ? 22 - brakePulse * 14 : Infinity,
        leadSpeed: Math.max(0, car.speed * (1 - brakePulse * 0.65)),
      }

      const beforeSpeed = car.speed
      let capturedFeat = null
      let capturedLabel = null

      sim.stepSmartRival(
        car,
        1 / 120,
        laneInfo,
        pace,
        comp / 100,
        (s, c, ref, tOff, pScale, tBrake, f) => {
          const expert = expertRivalPolicy(s, c, ref, tOff, pScale, tBrake)
          if (collect && step % sampleStride === 0) {
            capturedFeat = Array.from(f)
            capturedLabel = [expert.steer, expert.gas, expert.brake]
          }
          if (useModel) {
            const pred = inferSmartRival(f)
            if (pred) return pred
          }
          return expert
        },
      )
      sim.time += 1 / 120

      if (capturedFeat) {
        X.push(capturedFeat)
        Y.push(capturedLabel)
        ep.push(episodeId)
      }

      const absOff = Math.abs(car.trackOffset || 0)
      if (absOff > maxAbsOffset) maxAbsOffset = absOff
      if (car.offroad) offroadSteps++
      if ((car.wallHit || (absOff > 12.2 && beforeSpeed - car.speed > 4)) && !prevWallHit) wallHits++
      prevWallHit = !!(car.wallHit || absOff > 12.2)
    }
  }

  const elapsed = step / 120
  const distCovered = Math.max(0, car.progress - startProgress)
  const lapsDone = distCovered / sim.road.length
  return {
    episodeId,
    track: tracks[trackIndex].id,
    pace,
    comp,
    wet,
    withTraffic,
    lapsDone: +lapsDone.toFixed(3),
    completed: lapsDone >= laps - 0.01,
    elapsed: +elapsed.toFixed(2),
    avgSpeed: +(distCovered / Math.max(0.1, elapsed)).toFixed(2),
    maxAbsOffset: +maxAbsOffset.toFixed(2),
    offroadPct: +((100 * offroadSteps) / Math.max(1, step)).toFixed(2),
    wallHits,
    collisions,
    X,
    Y,
    ep,
  }
}

function buildExpertConfigs(filter) {
  const list = []
  let eid = 0
  for (const trackIndex of trackIndicesForFilter(filter)) {
    const baseSeed = trackIndex === 2 ? 10 : 50
    // Solo pace & perturbed recovery episodes (preserve clean solo speed & wet grip)
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 55, wet: 0, perturb: false, withTraffic: false, seed: baseSeed + 1, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 0.6, comp: 55, wet: 0, perturb: false, withTraffic: false, seed: baseSeed + 2, sampleStride: 4 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.22, comp: 55, wet: 0, perturb: false, withTraffic: false, seed: baseSeed + 3, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 55, wet: 1.0, perturb: false, withTraffic: false, seed: baseSeed + 4, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.22, comp: 55, wet: 1.0, perturb: false, withTraffic: false, seed: baseSeed + 5, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 55, wet: 0.25, perturb: true, withTraffic: false, seed: baseSeed + 6, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.1, comp: 55, wet: 0.9, perturb: true, withTraffic: false, seed: baseSeed + 7, sampleStride: 3 })
    // Live 6-car traffic episodes: dry, wet, and 125% strength with 100% competitiveness!
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 60, wet: 0, perturb: false, withTraffic: true, playerPace: 0.85, seed: baseSeed + 8, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 75, wet: 1.0, perturb: false, withTraffic: true, playerPace: 0.82, seed: baseSeed + 9, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.25, comp: 100, wet: 0, perturb: false, withTraffic: true, playerPace: 0.94, seed: baseSeed + 10, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.25, comp: 100, wet: 1.0, perturb: false, withTraffic: true, playerPace: 0.9, seed: baseSeed + 11, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.15, comp: 100, wet: 0.4, perturb: true, withTraffic: true, playerPace: 0.86, seed: baseSeed + 12, sampleStride: 3 })
  }
  return list
}

function buildDaggerConfigs(filter, seedBase) {
  const list = []
  let eid = 0
  for (const trackIndex of trackIndicesForFilter(filter)) {
    const off = trackIndex === 2 ? 0 : 20
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 55, wet: 0, perturb: false, withTraffic: false, seed: seedBase + off + 1, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.22, comp: 55, wet: 1.0, perturb: false, withTraffic: false, seed: seedBase + off + 2, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 55, wet: 0.6, perturb: true, withTraffic: false, seed: seedBase + off + 3, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.0, comp: 70, wet: 0, perturb: false, withTraffic: true, playerPace: 0.84, seed: seedBase + off + 4, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.25, comp: 100, wet: 0, perturb: false, withTraffic: true, playerPace: 0.92, seed: seedBase + off + 5, sampleStride: 3 })
    list.push({ trackIndex, episodeId: eid++, laps: 2, pace: 1.25, comp: 100, wet: 1.0, perturb: false, withTraffic: true, playerPace: 0.88, seed: seedBase + off + 6, sampleStride: 3 })
  }
  return list
}

if (mode === 'expert' || mode === 'dagger') {
  const allX = []
  const allY = []
  const allEp = []
  const summary = []
  const seedBase = +(args.seed || 100)
  const epOffset = +(args.epOffset || 0)
  const configs =
    mode === 'expert' ? buildExpertConfigs(trackFilter) : buildDaggerConfigs(trackFilter, seedBase)
  for (const cfg of configs) {
    const res = runEpisode({
      ...cfg,
      episodeId: cfg.episodeId + epOffset,
      useModel: mode === 'dagger',
      collect: true,
    })
    for (let i = 0; i < res.X.length; i++) {
      allX.push(res.X[i])
      allY.push(res.Y[i])
      allEp.push(res.ep[i])
    }
    const { X, Y, ep, ...meta } = res
    summary.push(meta)
  }
  const payload = { samples: allX.length, episodes: configs.length, summary, X: allX, Y: allY, ep: allEp }
  if (outPath) fs.writeFileSync(outPath, JSON.stringify(payload))
  console.log(JSON.stringify({ samples: allX.length, episodes: configs.length, summary }, null, 2))
} else if (mode === 'eval') {
  const results = []
  const idxs = trackIndicesForFilter(trackFilter)
  const configs = []
  for (const trackIndex of idxs) {
    const base = trackIndex === 2 ? 500 : 504
    configs.push({ trackIndex, laps: LAPS, pace: 1.0, comp: 55, wet: 0, perturb: false, withTraffic: false, seed: base + 1 })
    configs.push({ trackIndex, laps: LAPS, pace: 0.6, comp: 55, wet: 0, perturb: false, withTraffic: false, seed: base + 2 })
    configs.push({ trackIndex, laps: LAPS, pace: 1.22, comp: 55, wet: 0, perturb: false, withTraffic: false, seed: base + 3 })
    configs.push({ trackIndex, laps: LAPS, pace: 1.0, comp: 55, wet: 1.0, perturb: false, withTraffic: false, seed: base + 4 })
    configs.push({ trackIndex, laps: LAPS, pace: 1.22, comp: 55, wet: 1.0, perturb: false, withTraffic: false, seed: base + 9 })
  }
  let totalElapsed = 0
  let totalOffroad = 0
  let totalWalls = 0
  for (const cfg of configs) {
    const res = runEpisode({ ...cfg, useModel: true, collect: false })
    const { X, Y, ep, ...meta } = res
    totalElapsed += meta.elapsed
    totalOffroad += meta.offroadPct
    totalWalls += meta.wallHits
    results.push(meta)
  }
  console.log(
    JSON.stringify(
      {
        trackFilter,
        totalElapsed: +totalElapsed.toFixed(2),
        maxOffroadPct: +Math.max(...results.map((r) => r.offroadPct)).toFixed(2),
        totalWallHits: totalWalls,
        allCompleted: results.every((r) => r.completed),
        results,
      },
      null,
      2,
    ),
  )
  if (!results.every((r) => r.completed)) process.exit(1)
} else if (mode === 'eval-traffic') {
  const results = []
  const idxs = trackIndicesForFilter(trackFilter)
  const configs = []
  for (const trackIndex of idxs) {
    const base = trackIndex === 2 ? 700 : 750
    configs.push({ trackIndex, laps: LAPS, pace: 1.0, comp: 60, wet: 0, withTraffic: true, playerPace: 0.85, seed: base + 1 })
    configs.push({ trackIndex, laps: LAPS, pace: 1.0, comp: 75, wet: 1.0, withTraffic: true, playerPace: 0.82, seed: base + 2 })
    configs.push({ trackIndex, laps: LAPS, pace: 1.25, comp: 100, wet: 0, withTraffic: true, playerPace: 0.94, seed: base + 3 })
    configs.push({ trackIndex, laps: LAPS, pace: 1.25, comp: 100, wet: 1.0, withTraffic: true, playerPace: 0.9, seed: base + 4 })
  }
  let totalElapsed = 0
  let totalCollisions = 0
  let totalWalls = 0
  for (const cfg of configs) {
    const res = runEpisode({ ...cfg, useModel: true, collect: false })
    const { X, Y, ep, ...meta } = res
    totalElapsed += meta.elapsed
    totalCollisions += meta.collisions
    totalWalls += meta.wallHits
    results.push(meta)
  }
  console.log(
    JSON.stringify(
      {
        mode: 'eval-traffic',
        trackFilter,
        totalElapsed: +totalElapsed.toFixed(2),
        maxOffroadPct: +Math.max(...results.map((r) => r.offroadPct)).toFixed(2),
        totalWallHits: totalWalls,
        totalCollisions,
        allCompleted: results.every((r) => r.completed),
        results,
      },
      null,
      2,
    ),
  )
  if (!results.every((r) => r.completed)) process.exit(1)
}
