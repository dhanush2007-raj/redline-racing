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

const mode = args.mode || 'expert'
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

function runEpisode({
  trackIndex,
  laps = 2,
  pace = 1.0,
  wet = 0,
  useModel = false,
  perturb = false,
  withTraffic = false,
  seed = 1,
  collect = true,
  sampleStride = 3,
}) {
  const rng = lcg(seed)
  const sim = new Simulation(tracks[trackIndex])
  sim.countdown = 0
  if (!withTraffic) sim.cars = [sim.cars[0]]
  const car = sim.cars[0]
  const feat = new Float32Array(RIVAL_INPUT_DIM)
  const X = []
  const Y = []

  // Optional initial lateral/heading perturbation to teach recovery from off-line states.
  if (perturb) {
    const startS = rng() * sim.road.length
    const startOff = (rng() * 2 - 1) * 7.2
    const pose = sim.road.at(startS, startOff)
    Object.assign(car, pose, {
      progress: startS,
      speed: 20 + rng() * 45,
      side: (rng() * 2 - 1) * 3.5,
      turn: (rng() * 2 - 1) * 0.4,
      yaw: pose.yaw + (rng() * 2 - 1) * 0.24,
      gear: 3,
    })
  }

  let laneTarget = car.lane
  let laneTimer = 0
  let brakePulse = 0
  let brakeTimer = 0
  let wallHits = 0
  let offroadSteps = 0
  let maxAbsOffset = 0
  const targetDist = sim.road.length * laps
  const startProgress = car.progress
  const maxSteps = Math.round(120 * laps * 95)

  const settings = {
    trans: 'auto',
    weather: wet > 0.5 ? 'rain' : 'clear',
    daytime: 'day',
    rivalStrength: clamp(Math.round(pace * 100), 50, 125),
    rivalComp: 55,
    smartRival: true,
  }

  let step = 0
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
      // Periodic lateral/yaw/slide disturbances so extreme off-line recoveries are richly covered.
      if (step > 0 && step % 300 === 0 && rng() < 0.55) {
        car.yaw += (rng() * 2 - 1) * 0.18
        car.side += (rng() * 2 - 1) * 3.2
      }
    } else {
      // Natural racing apex target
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
      0.55,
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
    }

    const absOff = Math.abs(car.trackOffset || 0)
    if (absOff > maxAbsOffset) maxAbsOffset = absOff
    if (car.offroad) offroadSteps++
    if (absOff > 12.2 && beforeSpeed - car.speed > 4) wallHits++

    // Also advance player/other cars if testing with live traffic
    if (withTraffic && step % 2 === 0) {
      // Keep dummy player moving along track far enough not to block start forever
      const pRef = sim.road.at(sim.p.progress + 48 / 60, 2.35)
      sim.p.progress += 48 / 60
      Object.assign(sim.p, pRef, { speed: 48 })
    }
  }

  const elapsed = step / 120
  const lapsDone = (car.progress - startProgress) / sim.road.length
  return {
    track: tracks[trackIndex].id,
    pace,
    wet,
    lapsDone: +lapsDone.toFixed(3),
    completed: lapsDone >= laps - 0.01,
    elapsed: +elapsed.toFixed(2),
    maxAbsOffset: +maxAbsOffset.toFixed(2),
    offroadPct: +((100 * offroadSteps) / Math.max(1, step)).toFixed(2),
    wallHits,
    X,
    Y,
  }
}

if (mode === 'expert') {
  const allX = []
  const allY = []
  const summary = []
  const configs = [
    // Alpine GP: low/mid/high pace in dry & full rain + perturbed recovery
    { trackIndex: 2, laps: 2, pace: 1.0, wet: 0, perturb: false, seed: 11, sampleStride: 3 },
    { trackIndex: 2, laps: 2, pace: 0.6, wet: 0, perturb: false, seed: 12, sampleStride: 4 },
    { trackIndex: 2, laps: 2, pace: 1.22, wet: 0, perturb: false, seed: 13, sampleStride: 3 },
    { trackIndex: 2, laps: 2, pace: 1.0, wet: 1.0, perturb: false, seed: 14, sampleStride: 3 },
    { trackIndex: 2, laps: 2, pace: 1.22, wet: 1.0, perturb: false, seed: 17, sampleStride: 3 },
    { trackIndex: 2, laps: 3, pace: 1.0, wet: 0.25, perturb: true, seed: 15, sampleStride: 3 },
    { trackIndex: 2, laps: 2, pace: 1.1, wet: 0.9, perturb: true, seed: 16, sampleStride: 3 },
    // Marina GP: low/mid/high pace in dry & full rain + perturbed recovery
    { trackIndex: 3, laps: 2, pace: 1.0, wet: 0, perturb: false, seed: 21, sampleStride: 3 },
    { trackIndex: 3, laps: 2, pace: 0.6, wet: 0, perturb: false, seed: 22, sampleStride: 4 },
    { trackIndex: 3, laps: 2, pace: 1.22, wet: 0, perturb: false, seed: 23, sampleStride: 3 },
    { trackIndex: 3, laps: 2, pace: 1.0, wet: 1.0, perturb: false, seed: 24, sampleStride: 3 },
    { trackIndex: 3, laps: 2, pace: 1.22, wet: 1.0, perturb: false, seed: 27, sampleStride: 3 },
    { trackIndex: 3, laps: 3, pace: 1.0, wet: 0.25, perturb: true, seed: 25, sampleStride: 3 },
    { trackIndex: 3, laps: 2, pace: 1.1, wet: 0.9, perturb: true, seed: 26, sampleStride: 3 },
  ]
  for (const cfg of configs) {
    const res = runEpisode({ ...cfg, useModel: false, collect: true })
    for (let i = 0; i < res.X.length; i++) {
      allX.push(res.X[i])
      allY.push(res.Y[i])
    }
    const { X, Y, ...meta } = res
    summary.push(meta)
  }
  const payload = { samples: allX.length, summary, X: allX, Y: allY }
  if (outPath) fs.writeFileSync(outPath, JSON.stringify(payload))
  console.log(JSON.stringify({ samples: allX.length, summary }, null, 2))
} else if (mode === 'dagger') {
  const allX = []
  const allY = []
  const summary = []
  const seedBase = +(args.seed || 100)
  const configs = [
    { trackIndex: 2, laps: 2, pace: 1.0, wet: 0, perturb: false, seed: seedBase + 1, sampleStride: 3 },
    { trackIndex: 2, laps: 2, pace: 1.22, wet: 1.0, perturb: false, seed: seedBase + 7, sampleStride: 3 },
    { trackIndex: 2, laps: 2, pace: 1.0, wet: 0.6, perturb: true, seed: seedBase + 2, sampleStride: 3 },
    { trackIndex: 2, laps: 2, pace: 0.75, wet: 0, perturb: true, seed: seedBase + 3, sampleStride: 4 },
    { trackIndex: 3, laps: 2, pace: 1.0, wet: 0, perturb: false, seed: seedBase + 4, sampleStride: 3 },
    { trackIndex: 3, laps: 2, pace: 1.22, wet: 1.0, perturb: false, seed: seedBase + 8, sampleStride: 3 },
    { trackIndex: 3, laps: 2, pace: 1.0, wet: 0.6, perturb: true, seed: seedBase + 5, sampleStride: 3 },
    { trackIndex: 3, laps: 2, pace: 0.75, wet: 0, perturb: true, seed: seedBase + 6, sampleStride: 4 },
  ]
  for (const cfg of configs) {
    const res = runEpisode({ ...cfg, useModel: true, collect: true })
    for (let i = 0; i < res.X.length; i++) {
      allX.push(res.X[i])
      allY.push(res.Y[i])
    }
    const { X, Y, ...meta } = res
    summary.push(meta)
  }
  const payload = { samples: allX.length, summary, X: allX, Y: allY }
  if (outPath) fs.writeFileSync(outPath, JSON.stringify(payload))
  console.log(JSON.stringify({ samples: allX.length, summary }, null, 2))
} else if (mode === 'eval') {
  const results = []
  const configs = [
    { trackIndex: 2, laps: LAPS, pace: 1.0, wet: 0, perturb: false, seed: 501 },
    { trackIndex: 2, laps: LAPS, pace: 0.6, wet: 0, perturb: false, seed: 502 },
    { trackIndex: 2, laps: LAPS, pace: 1.22, wet: 0, perturb: false, seed: 503 },
    { trackIndex: 2, laps: LAPS, pace: 1.0, wet: 1.0, perturb: false, seed: 504 },
    { trackIndex: 2, laps: LAPS, pace: 1.22, wet: 1.0, perturb: false, seed: 509 },
    { trackIndex: 3, laps: LAPS, pace: 1.0, wet: 0, perturb: false, seed: 505 },
    { trackIndex: 3, laps: LAPS, pace: 0.6, wet: 0, perturb: false, seed: 506 },
    { trackIndex: 3, laps: LAPS, pace: 1.22, wet: 0, perturb: false, seed: 507 },
    { trackIndex: 3, laps: LAPS, pace: 1.0, wet: 1.0, perturb: false, seed: 508 },
    { trackIndex: 3, laps: LAPS, pace: 1.22, wet: 1.0, perturb: false, seed: 510 },
  ]
  for (const cfg of configs) {
    const res = runEpisode({ ...cfg, useModel: true, collect: false })
    const { X, Y, ...meta } = res
    results.push(meta)
  }
  console.log(JSON.stringify(results, null, 2))
  if (!results.every((r) => r.completed)) process.exit(1)
}
