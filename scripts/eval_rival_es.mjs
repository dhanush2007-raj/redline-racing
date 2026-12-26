/**
 * Fast batch evaluator for CPU Evolution Strategy (ES) fine-tuning of the 18->32->32->3 Smart Rival.
 * Reads newline-delimited JSON candidate model dicts from stdin (persistent worker mode)
 * or evaluates a single --model=<path> JSON file, returning exact distance/time fitness +
 * offroad, wall-hit, and traffic collision metrics across dry, wet, traffic, and 125%/100% episodes.
 */
import fs from 'node:fs'
import readline from 'node:readline'
import { Simulation, tracks, clamp, angle } from '../simulation.js'
import { inferSmartRival, setSmartRivalModel, RIVAL_INPUT_DIM } from '../ml-rival.js'

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=')
    return [k, rest.length ? rest.join('=') : true]
  }),
)

const trackFilter = args.track || 'all' // 'all' | 'alpine' | 'marina'
const workerMode = !!args.worker
const modelPath = args.model || null

function scriptedPlayerInput(sim, phase, paceFactor) {
  const p = sim.p
  const ref = sim.road.nearest(p.x, p.z)
  const lane = Math.sin(sim.time * 0.23 + phase * 6.28) * 3.2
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

// Curated ES rollout episodes: dry, wet, live 6-car traffic, and 125% strength / 100% comp!
// Uses 1.15–1.35 laps per episode (enough for full circuit corners + multiple overtakes) so ES runs fast on CPU.
function buildEpisodes(filter, fullLaps = false) {
  const idxs = filter === 'alpine' ? [2] : filter === 'marina' ? [3] : [2, 3]
  const laps = fullLaps ? 3 : 1.25
  const eps = []
  for (const trackIndex of idxs) {
    // 1. Dry + live 6-car traffic (100% strength, 60% comp, weaving player)
    eps.push({ name: `t${trackIndex}_dry_traffic`, trackIndex, laps, pace: 1.0, comp: 60, wet: 0, withTraffic: true, playerPace: 0.85, phase: 0.15, centerPlayer: false })
    // 2. Wet + live 6-car traffic (100% strength, 75% comp)
    eps.push({ name: `t${trackIndex}_wet_traffic`, trackIndex, laps, pace: 1.0, comp: 75, wet: 1.0, withTraffic: true, playerPace: 0.82, phase: 0.42, centerPlayer: false })
    // 3. Dry + live 6-car traffic at 125% strength, 100% competitiveness
    eps.push({ name: `t${trackIndex}_dry_125_100`, trackIndex, laps, pace: 1.25, comp: 100, wet: 0, withTraffic: true, playerPace: 0.94, phase: 0.68, centerPlayer: false })
    // 4. Wet + live 6-car traffic at 125% strength, 100% competitiveness
    eps.push({ name: `t${trackIndex}_wet_125_100`, trackIndex, laps, pace: 1.25, comp: 100, wet: 1.0, withTraffic: true, playerPace: 0.90, phase: 0.91, centerPlayer: false })
    // 5. Dry + live 6-car traffic with slower centerline player (teaches clean player overtaking without bumping player into walls!)
    eps.push({ name: `t${trackIndex}_center_player`, trackIndex, laps, pace: 1.0, comp: 50, wet: 0, withTraffic: true, playerPace: 0.88, phase: 0, centerPlayer: true, stoppedPlayer: false })
    // 6. Dry + 125%/100% traffic with stalled player (teaches clean high-speed lapping around a stopped car with 0 offroad!)
    eps.push({ name: `t${trackIndex}_stopped_125_100`, trackIndex, laps, pace: 1.25, comp: 100, wet: 0, withTraffic: true, playerPace: 0, phase: 0, centerPlayer: false, stoppedPlayer: true })
    // 7. Clean solo max-pace lap (protects solo lap time benchmark!)
    eps.push({ name: `t${trackIndex}_solo_122`, trackIndex, laps, pace: 1.22, comp: 55, wet: 0, withTraffic: false, playerPace: 0.9, phase: 0, centerPlayer: false, stoppedPlayer: false })
  }
  return eps
}

function evalModel(model, filter = trackFilter, fullLaps = false) {
  setSmartRivalModel(model)
  const episodes = buildEpisodes(filter, fullLaps)
  let totalFitness = 0
  let totalSpeed = 0
  let totalOffroad = 0
  let totalWallHits = 0
  let totalCollisions = 0
  let totalElapsed = 0
  let allCompleted = true
  const details = []

  for (const ep of episodes) {
    const sim = new Simulation(tracks[ep.trackIndex])
    sim.countdown = 0
    if (!ep.withTraffic) sim.cars = [sim.cars[0]]
    const car = sim.cars[0]
    const targetDist = sim.road.length * ep.laps
    const startProg = car.progress
    const maxSteps = Math.round(120 * ep.laps * 72)
    const settings = {
      trans: 'auto',
      weather: ep.wet > 0.5 ? 'rain' : 'clear',
      daytime: 'day',
      rivalStrength: clamp(Math.round(ep.pace * 100), 50, 125),
      rivalComp: ep.comp,
      smartRival: true,
    }

    let offroadTicks = 0
    let wallHits = 0
    let collisions = 0
    let playerWallHits = 0
    let prevWall = false
    let prevCar = false
    let step = 0

    if (ep.withTraffic) {
      for (; step < maxSteps && car.progress - startProg < targetDist; step++) {
        sim.climate.wet = ep.wet
        sim.climate.rain = ep.wet
        let pInp
        if (ep.stoppedPlayer) {
          pInp = { gas: step < 180, brake: false, left: false, right: false, hand: false }
        } else if (ep.centerPlayer) {
          const p = sim.p
          const goal = sim.road.at(p.progress + 6 + p.speed * 0.47)
          const diff = angle(Math.atan2(goal.x - p.x, p.z - goal.z) - p.yaw)
          let target = 74
          for (let d = 0; d <= 120; d += 10) {
            const k = Math.abs(angle(sim.road.at(p.progress + d + 10).yaw - sim.road.at(p.progress + d - 10).yaw)) / 20
            target = Math.min(target, Math.sqrt(10 / (k + 0.0005) + 23 * d))
          }
          pInp = { gas: p.speed < target, brake: p.speed > target + 1, left: diff < -0.007, right: diff > 0.007, hand: false }
        } else {
          pInp = scriptedPlayerInput(sim, ep.phase, ep.playerPace)
        }
        sim.tick(1 / 120, pInp, settings)
        if (sim.finished) sim.finished = false
        if (ep.centerPlayer && sim.atWall) playerWallHits++
        if (car.offroad) offroadTicks++
        if (car.wallHit && !prevWall) wallHits++
        if (car.carHit && !prevCar) collisions++
        prevWall = !!car.wallHit
        prevCar = !!car.carHit
      }
    } else {
      for (; step < maxSteps && car.progress - startProg < targetDist; step++) {
        sim.climate.wet = ep.wet
        sim.climate.rain = ep.wet
        const bend = angle(sim.road.at(car.progress + 55).yaw - sim.road.at(car.progress + 10).yaw)
        const laneTarget = clamp(Math.sign(bend) * Math.min(5.0, Math.abs(bend) * 9), -5.0, 5.0)
        sim.stepSmartRival(
          car,
          1 / 120,
          { lane: laneTarget, blocked: false, leadGap: Infinity, leadSpeed: 99 },
          ep.pace,
          ep.comp / 100,
        )
        sim.time += 1 / 120
        if (car.offroad) offroadTicks++
        if (car.wallHit && !prevWall) wallHits++
        prevWall = !!car.wallHit
      }
    }

    const elapsed = Math.max(0.1, step / 120)
    const dist = Math.max(0, car.progress - startProg)
    const avgSpeed = dist / elapsed // distance covered per unit time (m/s)
    const completed = dist >= targetDist - 20
    if (!completed) allCompleted = false

    const offroadFrac = offroadTicks / Math.max(1, step)
    // Fitness: reward distance covered per unit time; strictly penalize offroad, wall hits, collisions, and pushing player into walls!
    const epFitness =
      avgSpeed -
      offroadFrac * 180.0 -
      (offroadTicks > 0 ? 1.2 : 0) -
      wallHits * 12.0 -
      collisions * 3.0 -
      (playerWallHits > 0 ? 8.0 : 0) -
      (completed ? 0 : 25.0)

    totalFitness += epFitness
    totalSpeed += avgSpeed
    totalOffroad += offroadTicks
    totalWallHits += wallHits
    totalCollisions += collisions
    totalElapsed += elapsed

    details.push({
      name: ep.name,
      elapsed: +elapsed.toFixed(2),
      avgSpeed: +avgSpeed.toFixed(2),
      offroadTicks,
      wallHits,
      collisions,
      completed,
      fitness: +epFitness.toFixed(3),
    })
  }

  return {
    fitness: +(totalFitness / episodes.length).toFixed(4),
    meanSpeed: +(totalSpeed / episodes.length).toFixed(3),
    totalElapsed: +totalElapsed.toFixed(2),
    totalOffroad,
    totalWallHits,
    totalCollisions,
    allCompleted,
    details,
  }
}

if (workerMode) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    if (!line.trim()) return
    const req = JSON.parse(line)
    const res = evalModel(req.model, req.track || trackFilter, !!req.fullLaps)
    process.stdout.write(JSON.stringify({ id: req.id, ...res }) + '\n')
  })
} else if (modelPath) {
  const model = JSON.parse(fs.readFileSync(modelPath, 'utf8'))
  const res = evalModel(model, trackFilter, !!args.full)
  console.log(JSON.stringify(res, null, 2))
} else {
  console.error('Pass --worker or --model=<path>')
  process.exit(1)
}
