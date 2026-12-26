import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Simulation, tracks, angle } from '../simulation.js'
import {
  computePursuitPlan,
  computePatrolPlan,
  extractPoliceFeatures,
  expertPolicePolicy,
  inferPolicePolicy,
  setPoliceModel,
  POLICE_INPUT_DIM,
} from '../police-ai.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const mode = args[0] || 'collect' // 'collect' | 'dagger' | 'eval' | 'eval-expert'
const outPath =
  args[1] && !args[1].endsWith('.json') ? args[1] : path.join(__dirname, '..', 'scratch_police_data.bin')
const modelPath = args[2] || (args[1] && args[1].endsWith('.json') ? args[1] : null)

if (modelPath && fs.existsSync(modelPath)) {
  const model = JSON.parse(fs.readFileSync(modelPath, 'utf8'))
  setPoliceModel(model)
}

const { abs, hypot, min, max, sin, cos, atan2, sqrt, floor, round } = Math
const clamp = (v, a, b) => max(a, min(b, v))

// Smooth, realistic fleeing-player scripted routes covering EVERY city quadrant,
// figure-8, zig-zag, S-bend, U-turn, coastal bypass (both ways), mountain pass (both ways), and transitions!
const GRID_ROUTES = {
  cw_ne: [
    [0, 0],
    [0, -2],
    [2, -2],
    [2, 0],
    [3, 0],
    [3, -3],
    [1, -3],
    [1, -1],
  ],
  ccw_nw: [
    [0, 0],
    [-2, 0],
    [-2, -2],
    [0, -2],
    [0, -3],
    [-3, -3],
    [-3, 0],
    [-1, 0],
  ],
  cw_se: [
    [0, 1],
    [2, 1],
    [2, 3],
    [0, 3],
    [0, 2],
    [3, 2],
    [3, 0],
    [1, 0],
  ],
  ccw_sw: [
    [0, 1],
    [0, 3],
    [-2, 3],
    [-2, 1],
    [-3, 1],
    [-3, 3],
    [-1, 3],
    [-1, 0],
  ],
  fig8: [
    [0, 0],
    [0, -2],
    [2, -2],
    [2, 0],
    [-2, 0],
    [-2, 2],
    [0, 2],
    [0, -1],
  ],
  zigzag: [
    [-2, 2],
    [-2, 1],
    [-1, 1],
    [-1, 0],
    [0, 0],
    [0, -1],
    [1, -1],
    [1, -2],
    [2, -2],
    [2, 0],
    [0, 0],
    [0, 2],
  ],
  perimeter: [
    [-3, -3],
    [3, -3],
    [3, 3],
    [-3, 3],
  ],
  sbend_ns: [
    [0, 3],
    [0, -3],
    [1, -3],
    [1, 3],
    [-1, 3],
    [-1, -3],
    [-2, -3],
    [-2, 3],
  ],
  sbend_ew: [
    [-3, -2],
    [3, -2],
    [3, 0],
    [-3, 0],
    [-3, 2],
    [3, 2],
    [3, -1],
    [-3, -1],
  ],
  center_loop: [
    [0, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ],
}

// Compute scripted fleeing player input along city grid routes, bypass, mountain pass, or transitions.
function makePlayerDriver(sc) {
  let wpIdx = 0
  let phase = sc.transition || 'normal' // 'normal' | 'grid_to_bypass' | 'bypass_to_grid' | 'grid_to_mtn' | 'mtn_to_grid'
  const routePts = GRID_ROUTES[sc.playerRoute || 'fig8'] || GRID_ROUTES.fig8
  const baseSpeed = sc.playerSpeed || 24

  return (sim, stepIdx) => {
    const p = sim.p
    const city = sim.city
    const wet = sim.climate?.wet || 0

    // Handle spline driving (mountain pass or coastal bypass)
    const driveSpline = (spline, dir, targetCruise) => {
      const ref = spline.nearest(p.x, p.z)
      const look = clamp(10 + p.speed * 0.36, 10, 26)
      const sAim = clamp(ref.s + dir * look, 1, spline.length - 1)
      const weave = sc.weave ? sin(stepIdx * 0.012) * 3.2 : 0
      const pt = spline.at(sAim, weave)
      const diff = angle(atan2(pt.x - p.x, p.z - pt.z) - p.yaw)
      let tgt = targetCruise
      for (let d = 0; d <= 90; d += 12) {
        const s0 = clamp(ref.s + dir * max(0, d - 8), 1, spline.length - 1)
        const s1 = clamp(ref.s + dir * (d + 8), 1, spline.length - 1)
        const k = abs(angle(spline.at(s1).yaw - spline.at(s0).yaw)) / max(4, abs(s1 - s0))
        tgt = min(tgt, sqrt((9.0 * (1 - 0.14 * wet)) / (k + 0.0005) + 14 * max(0, d - 4)))
      }
      if (sc.hardBrake && stepIdx % 480 > 380 && stepIdx % 480 < 430) tgt = min(tgt, 6)
      return {
        gas: p.speed < tgt ? 1 : 0,
        brake: p.speed > tgt + 1.5 ? clamp((p.speed - tgt) / 8, 0, 1) : 0,
        steer: clamp(diff * 2.8, -1, 1),
        hand: false,
      }
    }

    if (sc.mode === 'patrol') {
      // During patrol scenarios keep player parked safely off-center or cruising slowly so patrol cars are tested purely.
      if (sc.playerCruise) {
        if (city.outside(p.x, p.z)) return driveSpline(city.region, sc.splineDir || 1, 14)
        if (city.bypass(p.x, p.z)) return driveSpline(city, sc.splineDir || 1, 14)
      }
      return { gas: 0, brake: 1, steer: 0, hand: true }
    }

    if (phase === 'grid_to_bypass') {
      if (city.bypass(p.x, p.z)) {
        return driveSpline(city, sc.splineDir || 1, baseSpeed + 4)
      }
      // Drive to east gateway (3, -1) or (3, 1) then straight East onto bypass!
      const gwIz = (sc.splineDir || 1) > 0 ? -1 : 1
      const loc = city.local(p.x, p.z)
      const gwZ = gwIz * city.sz
      let wx, wz
      if (abs(loc.z - gwZ) < 10 && loc.x > city.X - 45) {
        wx = loc.x + 28
        wz = gwZ
      } else if (abs(loc.x - city.X) < 12) {
        wx = city.X
        wz = loc.z + Math.sign(gwZ - loc.z) * min(abs(gwZ - loc.z), 20)
      } else {
        wx = loc.x + 20
        wz = gwZ
      }
      const wp = wx > city.X ? city.at((sc.splineDir || 1) > 0 ? wx - city.X : city.length - (wx - city.X), 0) : city.world(wx, wz)
      const diff = angle(atan2(wp.x - p.x, p.z - wp.z) - p.yaw)
      const tgt = abs(diff) > 0.3 ? 11 : baseSpeed
      return { gas: p.speed < tgt ? 1 : 0, brake: p.speed > tgt + 2 ? 0.7 : 0, steer: clamp(diff * 2.6, -1, 1), hand: false }
    }

    if (phase === 'grid_to_mtn') {
      if (city.outside(p.x, p.z)) {
        return driveSpline(city.region, sc.splineDir || 1, baseSpeed + 4)
      }
      const gwIz = (sc.splineDir || 1) > 0 ? -1 : 1
      const loc = city.local(p.x, p.z)
      const gwZ = gwIz * city.sz
      let wx, wz
      if (abs(loc.z - gwZ) < 10 && loc.x < -city.X + 45) {
        wx = loc.x - 28
        wz = gwZ
      } else if (abs(loc.x + city.X) < 12) {
        wx = -city.X
        wz = loc.z + Math.sign(gwZ - loc.z) * min(abs(gwZ - loc.z), 20)
      } else {
        wx = loc.x - 20
        wz = gwZ
      }
      const wp = wx < -city.X ? city.region.at((sc.splineDir || 1) > 0 ? -city.X - wx : city.region.length - (-city.X - wx), 0) : city.world(wx, wz)
      const diff = angle(atan2(wp.x - p.x, p.z - wp.z) - p.yaw)
      const tgt = abs(diff) > 0.3 ? 11 : baseSpeed
      return { gas: p.speed < tgt ? 1 : 0, brake: p.speed > tgt + 2 ? 0.7 : 0, steer: clamp(diff * 2.6, -1, 1), hand: false }
    }

    if (phase === 'bypass_to_grid' && city.bypass(p.x, p.z)) {
      const ref = city.nearest(p.x, p.z)
      const dir = sc.splineDir || -1
      if ((dir < 0 && ref.s < 18) || (dir > 0 && ref.s > city.length - 18)) {
        const gwZ = dir < 0 ? -city.sz : city.sz
        const wp = city.world(city.X - 35, gwZ)
        const diff = angle(atan2(wp.x - p.x, p.z - wp.z) - p.yaw)
        return { gas: p.speed < 18 ? 1 : 0, brake: p.speed > 20 ? 0.6 : 0, steer: clamp(diff * 2.5, -1, 1), hand: false }
      }
      return driveSpline(city, dir, baseSpeed)
    }

    if (phase === 'mtn_to_grid' && city.outside(p.x, p.z)) {
      const ref = city.region.nearest(p.x, p.z)
      const dir = sc.splineDir || -1
      if ((dir < 0 && ref.s < 22) || (dir > 0 && ref.s > city.region.length - 22)) {
        const gwZ = dir < 0 ? -city.sz : city.sz
        const wp = city.world(-city.X + 35, gwZ)
        const diff = angle(atan2(wp.x - p.x, p.z - wp.z) - p.yaw)
        return { gas: p.speed < 18 ? 1 : 0, brake: p.speed > 20 ? 0.6 : 0, steer: clamp(diff * 2.5, -1, 1), hand: false }
      }
      return driveSpline(city.region, dir, baseSpeed)
    }

    if (city.outside(p.x, p.z)) return driveSpline(city.region, sc.splineDir || 1, baseSpeed + 5)
    if (city.bypass(p.x, p.z)) return driveSpline(city, sc.splineDir || 1, baseSpeed + 4)

    // City grid route follower with smooth corner slowdown so player stays on road and forces real turns.
    const loc = city.local(p.x, p.z)
    let [txIx, tzIz] = routePts[wpIdx % routePts.length]
    let tx = txIx * city.sx,
      tz = tzIz * city.sz
    if (hypot(tx - loc.x, tz - loc.z) < 16) {
      wpIdx = (wpIdx + 1) % routePts.length
      ;[txIx, tzIz] = routePts[wpIdx % routePts.length]
      tx = txIx * city.sx
      tz = tzIz * city.sz
    }
    const dx = tx - loc.x,
      dz = tz - loc.z
    const dist = hypot(dx, dz)
    const look = clamp(10 + p.speed * 0.3, 10, max(10, dist))
    let wx = loc.x + (dx / max(1, dist)) * look
    let wz = loc.z + (dz / max(1, dist)) * look
    // Stay strictly on current road axis until approaching intersection!
    if (abs(dx) > 10 && abs(dz) > 10) {
      const cIx = clamp(round(loc.x / city.sx), -3, 3)
      const cIz = clamp(round(loc.z / city.sz), -3, 3)
      if (abs(loc.x - cIx * city.sx) <= abs(loc.z - cIz * city.sz)) {
        wx = cIx * city.sx
        wz = loc.z + Math.sign(dz) * min(abs(dz), look)
      } else {
        wz = cIz * city.sz
        wx = loc.x + Math.sign(dx) * min(abs(dx), look)
      }
    }
    const wp = city.world(clamp(wx, -city.X + 2, city.X - 2), clamp(wz, -city.Z + 2, city.Z - 2))
    const diff = angle(atan2(wp.x - p.x, p.z - wp.z) - p.yaw)
    const [nIx, nIz] = routePts[(wpIdx + 1) % routePts.length]
    const turningAhead = dist < 40 && (nIx !== txIx || nIz !== tzIz)
    let tgt = baseSpeed
    if (turningAhead) tgt = min(tgt, dist < 18 ? 11.5 : 16)
    if (abs(diff) > 0.35) tgt = min(tgt, 11)
    if (sc.hardBrake && stepIdx % 420 > 330 && stepIdx % 420 < 385) tgt = min(tgt, 5)
    return {
      gas: p.speed < tgt ? 1 : 0,
      brake: p.speed > tgt + 1.8 ? clamp((p.speed - tgt) / 7, 0, 1) : 0,
      steer: clamp(diff * 2.8, -1, 1),
      hand: false,
    }
  }
}

// Helper to place a police cruiser cleanly grounded on a city road, bypass spline, or mountain spline.
function placeCop(sim, cop, pose, speed = 14) {
  cop.x = pose.x
  cop.z = pose.z
  cop.yaw = pose.yaw
  cop.speed = speed
  cop.side = 0
  cop.turn = 0
  cop.steer = 0
  cop.gear = speed > 22 ? 3 : speed > 10 ? 2 : 1
  cop.stuckTimer = 0
  cop.reverseTimer = 0
  cop.reverseCooldown = 0
  cop.farDt = 0
  cop.wallHit = false
  cop.wallClosing = 0
  cop.suspension?.reset()
  sim.locatePolice?.(cop)
  sim.snapPolicePrev?.(cop)
}

// Build full-map episode library (46 diverse episodes covering every quadrant, corner, S-bend,
// coastal bypass, mountain pass, tunnel, transition, weather, calm patrol & 5-unit surround pursuit).
function buildTrainingScenarios() {
  const list = []
  const add = (sc) => list.push(sc)

  for (const trackIdx of [0, 1]) {
    // 1. Calm city patrol loops (all 4 quadrants, CW/CCW/figure-8/perimeter, dry + rain)
    add({ name: `t${trackIdx}_patrol_default_dry`, trackIdx, mode: 'patrol', area: 'city', weather: 'clear', seconds: 24, patrolPreset: 'default' })
    add({ name: `t${trackIdx}_patrol_default_rain`, trackIdx, mode: 'patrol', area: 'city', weather: 'rain', seconds: 24, patrolPreset: 'default' })
    add({ name: `t${trackIdx}_patrol_outer_dry`, trackIdx, mode: 'patrol', area: 'city', weather: 'clear', seconds: 26, patrolPreset: 'outer' })
    add({ name: `t${trackIdx}_patrol_outer_rain`, trackIdx, mode: 'patrol', area: 'city', weather: 'rain', seconds: 26, patrolPreset: 'outer' })
    add({ name: `t${trackIdx}_patrol_tight_dry`, trackIdx, mode: 'patrol', area: 'city', weather: 'clear', seconds: 26, patrolPreset: 'tight' })
    add({ name: `t${trackIdx}_patrol_return_dry`, trackIdx, mode: 'patrol', area: 'return_from_far', weather: 'clear', seconds: 24, patrolPreset: 'default' })

    // 2. Calm bypass & mountain patrol (both directions, dry + rain)
    add({ name: `t${trackIdx}_patrol_bypass_fwd`, trackIdx, mode: 'patrol', area: 'bypass', splineDir: 1, weather: 'clear', seconds: 24 })
    add({ name: `t${trackIdx}_patrol_bypass_rev`, trackIdx, mode: 'patrol', area: 'bypass', splineDir: -1, weather: 'rain', seconds: 24 })
    add({ name: `t${trackIdx}_patrol_mtn_fwd`, trackIdx, mode: 'patrol', area: 'mountain', splineDir: 1, startSFrac: 0.35, weather: 'clear', seconds: 26 })
    add({ name: `t${trackIdx}_patrol_mtn_rev`, trackIdx, mode: 'patrol', area: 'mountain', splineDir: -1, startSFrac: 0.65, weather: 'rain', seconds: 26 })

    // 3. Multi-unit 5-star pursuits across EVERY quadrant & road pattern on 7x7 city grid (dry + rain)
    add({ name: `t${trackIdx}_chase_fig8_dry`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'fig8', playerSpeed: 24, weather: 'clear', seconds: 28, stars: 5 })
    add({ name: `t${trackIdx}_chase_fig8_rain`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'fig8', playerSpeed: 22, weather: 'rain', seconds: 28, stars: 5 })
    add({ name: `t${trackIdx}_chase_zigzag_dry`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'zigzag', playerSpeed: 22, weather: 'clear', seconds: 28, stars: 5, hardBrake: true })
    add({ name: `t${trackIdx}_chase_zigzag_rain`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'zigzag', playerSpeed: 20, weather: 'rain', seconds: 28, stars: 5 })
    add({ name: `t${trackIdx}_chase_cw_ne_dry`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'cw_ne', playerSpeed: 26, weather: 'clear', seconds: 24, stars: 5 })
    add({ name: `t${trackIdx}_chase_ccw_nw_rain`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'ccw_nw', playerSpeed: 24, weather: 'rain', seconds: 24, stars: 5 })
    add({ name: `t${trackIdx}_chase_cw_se_dry`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'cw_se', playerSpeed: 25, weather: 'clear', seconds: 24, stars: 4 })
    add({ name: `t${trackIdx}_chase_ccw_sw_rain`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'ccw_sw', playerSpeed: 23, weather: 'rain', seconds: 24, stars: 4 })
    add({ name: `t${trackIdx}_chase_sbend_ns_dry`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'sbend_ns', playerSpeed: 30, weather: 'clear', seconds: 26, stars: 5 })
    add({ name: `t${trackIdx}_chase_sbend_ew_rain`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'sbend_ew', playerSpeed: 28, weather: 'rain', seconds: 26, stars: 5 })
    add({ name: `t${trackIdx}_chase_perim_dry`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'perimeter', playerSpeed: 30, weather: 'clear', seconds: 26, stars: 5 })

    // 3b. All-side 5-star surround & boxing-in episodes (braking/stopping/slowing player in live traffic!)
    add({ name: `t${trackIdx}_chase_surround_dry`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'center_loop', playerSpeed: 15, hardBrake: true, weather: 'clear', seconds: 28, stars: 5 })
    add({ name: `t${trackIdx}_chase_surround_rain`, trackIdx, mode: 'chase', area: 'city', playerRoute: 'fig8', playerSpeed: 14, hardBrake: true, weather: 'rain', seconds: 28, stars: 5 })

    // 4. Coastal bypass pursuits (both directions, dry + rain, weaving)
    add({ name: `t${trackIdx}_chase_bypass_fwd_dry`, trackIdx, mode: 'chase', area: 'bypass', splineDir: 1, playerSpeed: 30, weave: true, weather: 'clear', seconds: 26, stars: 5 })
    add({ name: `t${trackIdx}_chase_bypass_rev_rain`, trackIdx, mode: 'chase', area: 'bypass', splineDir: -1, playerSpeed: 27, weather: 'rain', seconds: 26, stars: 5 })

    // 5. Mountain pass pursuits (expressway, tunnels, summit hairpins, climbs & descents, both ways, dry + rain)
    add({ name: `t${trackIdx}_chase_mtn_tunnel_dry`, trackIdx, mode: 'chase', area: 'mountain', splineDir: 1, startSFrac: 0.22, playerSpeed: 30, weather: 'clear', seconds: 28, stars: 5 })
    add({ name: `t${trackIdx}_chase_mtn_hairpin_dry`, trackIdx, mode: 'chase', area: 'mountain', splineDir: 1, startSFrac: 0.42, playerSpeed: 28, weave: true, weather: 'clear', seconds: 28, stars: 5 })
    add({ name: `t${trackIdx}_chase_mtn_hairpin_rain`, trackIdx, mode: 'chase', area: 'mountain', splineDir: -1, startSFrac: 0.66, playerSpeed: 25, weather: 'rain', seconds: 28, stars: 5 })
    add({ name: `t${trackIdx}_chase_mtn_descent_rain`, trackIdx, mode: 'chase', area: 'mountain', splineDir: 1, startSFrac: 0.68, playerSpeed: 28, weather: 'rain', seconds: 26, stars: 5 })

    // 6. Seamless Grid <-> Bypass & Grid <-> Mountain transitions!
    add({ name: `t${trackIdx}_trans_grid_to_bypass_dry`, trackIdx, mode: 'chase', area: 'trans_gb', transition: 'grid_to_bypass', splineDir: 1, playerSpeed: 24, weather: 'clear', seconds: 24, stars: 4 })
    add({ name: `t${trackIdx}_trans_bypass_to_grid_rain`, trackIdx, mode: 'chase', area: 'trans_bg', transition: 'bypass_to_grid', splineDir: -1, playerSpeed: 22, weather: 'rain', seconds: 24, stars: 4 })
    add({ name: `t${trackIdx}_trans_grid_to_mtn_dry`, trackIdx, mode: 'chase', area: 'trans_gm', transition: 'grid_to_mtn', splineDir: 1, playerSpeed: 24, weather: 'clear', seconds: 24, stars: 4 })
    add({ name: `t${trackIdx}_trans_mtn_to_grid_rain`, trackIdx, mode: 'chase', area: 'trans_mg', transition: 'mtn_to_grid', splineDir: -1, playerSpeed: 22, weather: 'rain', seconds: 24, stars: 4 })
  }
  return list // 62 full-map episodes (31 Tokyo Drift + 31 Miami Coast)!
}

// Comprehensive closed-loop evaluation suite across BOTH maps, ALL road regions, dry + rain, patrol + chase!
const EVAL_SCENARIOS = [
  { name: 'tokyo_patrol_city_dry', trackIdx: 0, mode: 'patrol', area: 'city', weather: 'clear', seconds: 34, patrolPreset: 'default' },
  { name: 'tokyo_patrol_city_rain', trackIdx: 0, mode: 'patrol', area: 'city', weather: 'rain', seconds: 34, patrolPreset: 'outer' },
  { name: 'miami_patrol_city_dry', trackIdx: 1, mode: 'patrol', area: 'city', weather: 'clear', seconds: 34, patrolPreset: 'default' },
  { name: 'miami_patrol_city_rain', trackIdx: 1, mode: 'patrol', area: 'city', weather: 'rain', seconds: 34, patrolPreset: 'outer' },
  { name: 'tokyo_chase_city_corners_dry', trackIdx: 0, mode: 'chase', area: 'city', playerRoute: 'fig8', playerSpeed: 24, weather: 'clear', seconds: 36, stars: 5 },
  { name: 'tokyo_chase_city_sbend_rain', trackIdx: 0, mode: 'chase', area: 'city', playerRoute: 'sbend_ns', playerSpeed: 26, weather: 'rain', seconds: 36, stars: 5 },
  { name: 'miami_chase_city_corners_dry', trackIdx: 1, mode: 'chase', area: 'city', playerRoute: 'zigzag', playerSpeed: 22, weather: 'clear', seconds: 36, stars: 5 },
  { name: 'miami_chase_city_avenues_rain', trackIdx: 1, mode: 'chase', area: 'city', playerRoute: 'sbend_ew', playerSpeed: 26, weather: 'rain', seconds: 36, stars: 5 },
  { name: 'tokyo_chase_bypass_dry', trackIdx: 0, mode: 'chase', area: 'bypass', splineDir: 1, playerSpeed: 29, weather: 'clear', seconds: 34, stars: 4 },
  { name: 'miami_chase_bypass_rain', trackIdx: 1, mode: 'chase', area: 'bypass', splineDir: -1, playerSpeed: 26, weather: 'rain', seconds: 34, stars: 4 },
  { name: 'tokyo_chase_mountain_dry', trackIdx: 0, mode: 'chase', area: 'mountain', splineDir: 1, startSFrac: 0.44, playerSpeed: 28, weather: 'clear', seconds: 36, stars: 4 },
  { name: 'miami_chase_mountain_rain', trackIdx: 1, mode: 'chase', area: 'mountain', splineDir: -1, startSFrac: 0.62, playerSpeed: 25, weather: 'rain', seconds: 36, stars: 4 },
  { name: 'tokyo_trans_grid_bypass_dry', trackIdx: 0, mode: 'chase', area: 'trans_gb', transition: 'grid_to_bypass', splineDir: 1, playerSpeed: 23, weather: 'clear', seconds: 32, stars: 3 },
  { name: 'miami_trans_grid_mtn_rain', trackIdx: 1, mode: 'chase', area: 'trans_gm', transition: 'grid_to_mtn', splineDir: 1, playerSpeed: 23, weather: 'rain', seconds: 32, stars: 3 },
]

function setupScenario(sc) {
  const sim = new Simulation(tracks[sc.trackIdx])
  sim.countdown = 0
  const city = sim.city
  const coast = sim.track.id === 'coast'
  const laneOff = (coast ? 1 : -1) * 3.6

  // Configure custom patrol loops if requested
  if (sc.patrolPreset === 'outer') {
    const loops = [
      { loop: [[-3, -3], [0, -3], [0, -1], [-3, -1]], start: [-3, -2], yaw: 0 },
      { loop: [[0, -3], [3, -3], [3, -1], [0, -1]], start: [1, -3], yaw: Math.PI / 2 },
      { loop: [[1, 1], [3, 1], [3, 3], [1, 3]], start: [2, 1], yaw: Math.PI / 2 },
      { loop: [[-3, 1], [-1, 1], [-1, 3], [-3, 3]], start: [-3, 2], yaw: 0 },
      { loop: [[-2, -2], [2, -2], [2, 2], [-2, 2]], start: [0, -2], yaw: Math.PI / 2 },
    ]
    sim.policeFleet.forEach((cop, i) => {
      const d = loops[i]
      cop.patrolLoop = d.loop
      cop.patrolIdx = 1
      cop.patrolSpeed = 13.5 + (i % 3) * 0.8
      const pose = city.pose(
        d.start[0] * city.sx + (d.yaw === 0 ? laneOff : 0),
        d.start[1] * city.sz + (d.yaw !== 0 ? laneOff : 0),
        d.yaw,
      )
      placeCop(sim, cop, pose, cop.patrolSpeed)
    })
  } else if (sc.patrolPreset === 'tight') {
    const loops = [
      { loop: [[0, 0], [1, 0], [1, -1], [0, -1]], start: [0, -0.5], yaw: Math.PI },
      { loop: [[-1, 0], [-1, -1], [0, -1], [0, 0]], start: [-1, -0.5], yaw: 0 },
      { loop: [[1, 1], [2, 1], [2, 0], [1, 0]], start: [1.5, 1], yaw: Math.PI / 2 },
      { loop: [[-2, 1], [-1, 1], [-1, 2], [-2, 2]], start: [-1.5, 1], yaw: Math.PI / 2 },
      { loop: [[0, 1], [1, 1], [1, 2], [0, 2]], start: [0.5, 1], yaw: Math.PI / 2 },
    ]
    sim.policeFleet.forEach((cop, i) => {
      const d = loops[i]
      cop.patrolLoop = d.loop
      cop.patrolIdx = 1
      cop.patrolSpeed = 13.0
      const pose = city.pose(d.start[0] * city.sx, d.start[1] * city.sz, d.yaw)
      placeCop(sim, cop, pose, 12)
    })
  }

  if (sc.area === 'return_from_far') {
    // Place cops on bypass, mountain, and opposite city corners in calm patrol to train return-to-loop routing!
    placeCop(sim, sim.policeFleet[0], { ...city.at(95, 0), yaw: city.at(95, 0).yaw + Math.PI }, 16)
    sim.policeFleet[0].patrolSplineDir = -1
    placeCop(sim, sim.policeFleet[1], { ...city.region.at(120, 0), yaw: city.region.at(120, 0).yaw + Math.PI }, 16)
    sim.policeFleet[1].patrolSplineDir = -1
    placeCop(sim, sim.policeFleet[2], city.pose(-3 * city.sx, 3 * city.sz, 0), 12)
    placeCop(sim, sim.policeFleet[3], city.pose(3 * city.sx, -3 * city.sz, Math.PI), 12)
    placeCop(sim, sim.policeFleet[4], city.pose(-2 * city.sx, -2 * city.sz, Math.PI / 2), 12)
    Object.assign(sim.p, city.pose(0, 2 * city.sz, 0), { speed: 0 })
  } else if (sc.area === 'bypass') {
    const dir = sc.splineDir || 1
    const baseS = dir > 0 ? 140 : city.length - 140
    const pPose = city.at(baseS, 0)
    Object.assign(sim.p, { x: pPose.x, z: pPose.z, yaw: pPose.yaw + (dir < 0 ? Math.PI : 0), speed: sc.mode === 'patrol' ? 0 : 20 })
    sim.policeFleet.forEach((cop, i) => {
      const sOff = sc.mode === 'patrol' ? (i - 2) * 55 : -(18 + i * 16)
      const s = clamp(baseS + dir * sOff, 30, city.length - 30)
      const pt = city.at(s, sc.mode === 'patrol' ? dir * laneOff : (i % 2 ? -2.2 : 2.2))
      cop.patrolSplineDir = dir
      placeCop(sim, cop, { x: pt.x, z: pt.z, yaw: pt.yaw + (dir < 0 ? Math.PI : 0) }, sc.mode === 'patrol' ? 16 : 22)
    })
  } else if (sc.area === 'mountain') {
    const dir = sc.splineDir || 1
    const baseS = clamp((sc.startSFrac ?? 0.35) * city.region.length, 160, city.region.length - 160)
    const pPose = city.region.at(baseS, 0)
    Object.assign(sim.p, { x: pPose.x, z: pPose.z, yaw: pPose.yaw + (dir < 0 ? Math.PI : 0), speed: sc.mode === 'patrol' ? 0 : 22 })
    sim.policeFleet.forEach((cop, i) => {
      const sOff = sc.mode === 'patrol' ? (i - 2) * 65 : -(20 + i * 18)
      const s = clamp(baseS + dir * sOff, 35, city.region.length - 35)
      const pt = city.region.at(s, sc.mode === 'patrol' ? dir * laneOff : (i % 2 ? -2.2 : 2.2))
      cop.patrolSplineDir = dir
      placeCop(sim, cop, { x: pt.x, z: pt.z, yaw: pt.yaw + (dir < 0 ? Math.PI : 0) }, sc.mode === 'patrol' ? 16 : 23)
    })
  } else if (sc.area === 'trans_gb') {
    const gwIz = (sc.splineDir || 1) > 0 ? -1 : 1
    Object.assign(sim.p, city.pose(2 * city.sx + 35, gwIz * city.sz, Math.PI / 2), { speed: 18 })
    sim.policeFleet.forEach((cop, i) => {
      const pose = i < 2
        ? city.pose((2 - i * 0.35) * city.sx, gwIz * city.sz, Math.PI / 2)
        : city.pose(3 * city.sx, (gwIz + (i - 1) * 0.45) * city.sz, gwIz < 0 ? 0 : Math.PI)
      placeCop(sim, cop, pose, 16)
    })
  } else if (sc.area === 'trans_bg') {
    const dir = sc.splineDir || -1
    const baseS = dir < 0 ? 110 : city.length - 110
    const pPose = city.at(baseS, 0)
    Object.assign(sim.p, { x: pPose.x, z: pPose.z, yaw: pPose.yaw + (dir < 0 ? Math.PI : 0), speed: 18 })
    sim.policeFleet.forEach((cop, i) => {
      const pt = city.at(clamp(baseS - dir * (20 + i * 18), 20, city.length - 20), 0)
      placeCop(sim, cop, { x: pt.x, z: pt.z, yaw: pt.yaw + (dir < 0 ? Math.PI : 0) }, 18)
    })
  } else if (sc.area === 'trans_gm') {
    const gwIz = (sc.splineDir || 1) > 0 ? -1 : 1
    Object.assign(sim.p, city.pose(-2 * city.sx - 35, gwIz * city.sz, -Math.PI / 2), { speed: 18 })
    sim.policeFleet.forEach((cop, i) => {
      const pose = i < 2
        ? city.pose((-2 + i * 0.35) * city.sx, gwIz * city.sz, -Math.PI / 2)
        : city.pose(-3 * city.sx, (gwIz + (i - 1) * 0.45) * city.sz, gwIz < 0 ? 0 : Math.PI)
      placeCop(sim, cop, pose, 14)
    })
  } else if (sc.area === 'trans_mg') {
    const dir = sc.splineDir || -1
    const baseS = dir < 0 ? 120 : city.region.length - 120
    const pPose = city.region.at(baseS, 0)
    Object.assign(sim.p, { x: pPose.x, z: pPose.z, yaw: pPose.yaw + (dir < 0 ? Math.PI : 0), speed: 18 })
    sim.policeFleet.forEach((cop, i) => {
      const pt = city.region.at(clamp(baseS - dir * (20 + i * 18), 20, city.region.length - 20), 0)
      placeCop(sim, cop, { x: pt.x, z: pt.z, yaw: pt.yaw + (dir < 0 ? Math.PI : 0) }, 18)
    })
  } else if (sc.mode === 'chase') {
    // City grid chase: position player at start of route and surround with realistic nearby patrolling units!
    const routePts = GRID_ROUTES[sc.playerRoute || 'fig8']
    const [ix0, iz0] = routePts[0]
    const [ix1, iz1] = routePts[1]
    const initYaw = atan2((ix1 - ix0) * city.sx, -(iz1 - iz0) * city.sz)
    Object.assign(sim.p, city.pose(ix0 * city.sx, iz0 * city.sz, initYaw), { speed: 16 })
    // Place 5 units on adjacent streets/intersections aligned along THEIR OWN street axis (never aimed into a wall!).
    const offsets = [
      [0, 0.35],
      [0, -0.45],
      [1, 0],
      [-1, 0],
      [0, 1],
    ]
    sim.policeFleet.forEach((cop, i) => {
      const [ox, oz] = offsets[i]
      const cIx = clamp(ix0 + ox, -3, 3)
      const cIz = clamp(iz0 + oz, -3, 3)
      // Align spawn heading along the street the unit actually sits on, pointing toward the player!
      const onVertStreet = abs(cIx - round(cIx)) < 0.01 && abs(cIz - round(cIz)) > 0.01
      const onHorizStreet = abs(cIz - round(cIz)) < 0.01 && abs(cIx - round(cIx)) > 0.01
      let copYaw = initYaw
      if (onVertStreet) copYaw = cIz > iz0 ? 0 : Math.PI
      else if (onHorizStreet) copYaw = cIx > ix0 ? -Math.PI / 2 : Math.PI / 2
      else if (cIx !== ix0 || cIz !== iz0) {
        // At an intersection: face along the grid axis leading toward (ix0, iz0).
        if (abs(cIx - ix0) >= abs(cIz - iz0)) copYaw = cIx > ix0 ? -Math.PI / 2 : Math.PI / 2
        else copYaw = cIz > iz0 ? 0 : Math.PI
      }
      let pose = city.pose(cIx * city.sx, cIz * city.sz, copYaw)
      // Avoid spawning right on top of player
      if (hypot(pose.x - sim.p.x, pose.z - sim.p.z) < 18) {
        const backX = clamp(ix0 * city.sx - sin(initYaw) * 28, -city.X + 4, city.X - 4)
        const backZ = clamp(iz0 * city.sz + cos(initYaw) * 28, -city.Z + 4, city.Z - 4)
        pose = city.pose(backX, backZ, initYaw)
      }
      placeCop(sim, cop, pose, 14)
    })
  } else {
    // Calm city patrol: park player safely at outer corner (-3, 3) so patrol units aren't blocked by a parked car at (0,0).
    Object.assign(sim.p, city.pose(-3 * city.sx, 3 * city.sz, 0), { speed: 0 })
  }

  sim.locate()
  sim.snapInterpolation()

  if (sc.mode === 'chase') {
    const stars = sc.stars || 5
    sim.wanted.stars = stars
    sim.wanted.hits = stars + 2
    sim.wanted.timer = 120
    sim.wanted.active = true
    sim.dispatchNearestPolice(stars)
  }

  return sim
}

// Append episodeId as final float for honest whole-episode train/val splitting (never fed to the network).
const ROW_FLOATS = POLICE_INPUT_DIM + 3 + 1
const featBuf = new Float32Array(POLICE_INPUT_DIM)

if (mode === 'eval' || mode === 'eval-expert') {
  const useExpert = mode === 'eval-expert'
  const results = []
  let allPass = true
  let totalCopTicks = 0
  let totalWallTicks = 0
  let totalWallEvents = 0
  let totalSevereHits = 0
  let totalTrafficHits = 0
  let totalStuckTicks = 0
  let totalRoadSafeTicks = 0
  let chaseAvgDistSum = 0
  let chaseCount = 0
  let totalRoleSwitches = 0
  let totalChaseSeconds = 0

  // Quick zero-GC inference speed micro-benchmark
  let inferMsPerCall = 0
  if (!useExpert) {
    const benchFeat = new Float32Array(POLICE_INPUT_DIM).fill(0.25)
    for (let i = 0; i < 500; i++) inferPolicePolicy(benchFeat)
    const t0 = performance.now()
    const N = 20000
    for (let i = 0; i < N; i++) inferPolicePolicy(benchFeat)
    inferMsPerCall = +((performance.now() - t0) / N).toFixed(5)
  }

  for (const sc of EVAL_SCENARIOS) {
    const sim = setupScenario(sc)
    const drivePlayer = makePlayerDriver(sc)
    const ticks = round(sc.seconds * 120)
    const activeCops = sc.mode === 'chase' ? sim.policeFleet.filter((c) => c.chasing) : sim.policeFleet
    const prevWall = activeCops.map(() => false)
    const prevSteer = activeCops.map((c) => c.steer || 0)

    let minD = Infinity,
      sumD = 0,
      chaseSamples = 0
    let wallTicks = 0,
      wallEvents = 0,
      severeHits = 0,
      trafficHits = 0,
      stuckTicks = 0,
      roadSafeTicks = 0,
      copTicks = 0,
      sumSpeed = 0,
      steerDeltaSq = 0

    for (let i = 0; i < ticks; i++) {
      const inp = drivePlayer(sim, i)
      for (const cop of sim.policeFleet) {
        cop._useExpert = useExpert
        if (sc.mode === 'patrol') cop.farDt = 0 // full 120 Hz eval on all 5 patrol cruisers
      }
      if (sc.mode === 'chase') {
        sim.wanted.timer = 120
        // Keep eval pursuit active even if line-of-sight is momentarily occluded by a corner
        sim.wanted.searchLimit = 120
      }
      sim.tick(1 / 120, inp, { trans: 'auto', weather: sc.weather })

      let stepBestD = Infinity
      for (let ci = 0; ci < activeCops.length; ci++) {
        const cop = activeCops[ci]
        copTicks++
        sumSpeed += abs(cop.speed)
        const dSteer = (cop.steer || 0) - prevSteer[ci]
        steerDeltaSq += dSteer * dSteer
        prevSteer[ci] = cop.steer || 0

        const hitNow = !!(cop.wallHit && cop.wallClosing > 0.5)
        if (hitNow) {
          wallTicks++
          if (!prevWall[ci]) wallEvents++
          if (cop.wallClosing > 3.5) severeHits++
        }
        if (cop.trafficHit) trafficHits++
        prevWall[ci] = hitNow

        const d = hypot(sim.p.x - cop.x, sim.p.z - cop.z)
        if (d < stepBestD) stepBestD = d

        // Count stuck ticks only when genuinely stalled (not while successfully boxing in a stopped/slow player within 25 m).
        const boxedInPlayer = sc.mode === 'chase' && (d <= 12 || (d < 28 && abs(sim.p.speed) < 5.5))
        const isStuck = abs(cop.speed) < 1.5 && (sc.mode === 'patrol' ? cop.contact <= 0 : !boxedInPlayer)
        if (isStuck) stuckTicks++

        // Check if strictly inside road walls (not colliding with wall or pinned)
        if (!hitNow && !(cop.wallHit && cop.wallClosing > 0.25)) roadSafeTicks++
      }
      if (sc.mode === 'chase') {
        if (stepBestD < minD) minD = stepBestD
        sumD += stepBestD
        chaseSamples++
      }
    }

    totalCopTicks += copTicks
    totalWallTicks += wallTicks
    totalWallEvents += wallEvents
    totalSevereHits += severeHits
    totalTrafficHits += trafficHits
    totalStuckTicks += stuckTicks
    totalRoadSafeTicks += roadSafeTicks

    const wallTickPct = (wallTicks / max(1, copTicks)) * 100
    const stuckPct = (stuckTicks / max(1, copTicks)) * 100
    const roadStayPct = (roadSafeTicks / max(1, copTicks)) * 100
    const avgSpeed = sumSpeed / max(1, copTicks)
    const steerRms = sqrt(steerDeltaSq / max(1, copTicks))
    const avgD = sc.mode === 'chase' ? sumD / max(1, chaseSamples) : null
    const roleSwitchesPerSec =
      sc.mode === 'chase' ? +((sim.wanted.roleSwitches || 0) / max(1, sc.seconds)).toFixed(3) : null
    if (sc.mode === 'chase') {
      chaseAvgDistSum += avgD
      chaseCount++
      totalRoleSwitches += sim.wanted.roleSwitches || 0
      totalChaseSeconds += sc.seconds
    }

    const ok =
      wallTickPct < 0.5 &&
      severeHits === 0 &&
      stuckPct < 10.0 &&
      roadStayPct >= 99.0 &&
      (sc.mode === 'patrol' ? avgSpeed >= 10.0 && wallEvents === 0 && stuckPct < 2.0 : minD < 20 && avgD < 65)
    if (!ok) allPass = false

    results.push({
      name: sc.name,
      track: tracks[sc.trackIdx].id,
      mode: sc.mode,
      weather: sc.weather,
      wallTickPct: +wallTickPct.toFixed(3),
      wallEvents,
      severeHits,
      trafficHits,
      stuckPct: +stuckPct.toFixed(2),
      roadStayPct: +roadStayPct.toFixed(2),
      avgSpeed: +avgSpeed.toFixed(1),
      steerRms: +steerRms.toFixed(4),
      minDistM: sc.mode === 'chase' ? +minD.toFixed(1) : null,
      avgDistM: sc.mode === 'chase' ? +avgD.toFixed(1) : null,
      roleSwitchesPerSec,
      ok,
    })
  }

  const summary = {
    mode,
    allPass,
    inferMsPerCall,
    meanAvgDistM: +(chaseAvgDistSum / max(1, chaseCount)).toFixed(2),
    meanRoleSwitchesPerSec: +(totalRoleSwitches / max(1, totalChaseSeconds)).toFixed(3),
    overallWallTickPct: +((totalWallTicks / max(1, totalCopTicks)) * 100).toFixed(3),
    overallWallEvents: totalWallEvents,
    overallSevereHits: totalSevereHits,
    overallTrafficHits: totalTrafficHits,
    overallStuckPct: +((totalStuckTicks / max(1, totalCopTicks)) * 100).toFixed(2),
    overallRoadStayPct: +((totalRoadSafeTicks / max(1, totalCopTicks)) * 100).toFixed(2),
    passedCount: results.filter((r) => r.ok).length,
    totalScenarios: results.length,
    results,
  }
  console.log(JSON.stringify(summary, null, 2))
  process.exit(allPass ? 0 : 1)
}

// Data collection ('collect' or 'dagger') across ALL 66 diverse full-map episodes!
const scenarios = buildTrainingScenarios()
const chunks = []
let totalSamples = 0
let buf = new Float32Array(65536 * ROW_FLOATS)
let bufPos = 0

function pushRow(feat, label, epId) {
  if (bufPos + ROW_FLOATS > buf.length) {
    chunks.push(buf.subarray(0, bufPos))
    buf = new Float32Array(65536 * ROW_FLOATS)
    bufPos = 0
  }
  for (let k = 0; k < POLICE_INPUT_DIM; k++) buf[bufPos++] = feat[k]
  buf[bufPos++] = label.steer
  buf[bufPos++] = label.gas
  buf[bufPos++] = label.brake
  buf[bufPos++] = epId
  totalSamples++
}

for (let si = 0; si < scenarios.length; si++) {
  const sc = scenarios[si]
  const sim = setupScenario(sc)
  const drivePlayer = makePlayerDriver(sc)
  const ticks = round(sc.seconds * 120)
  let rng = (1337 + si * 2654435761) >>> 0
  const rand = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 4294967296)
  const activeCops = sc.mode === 'chase' ? sim.policeFleet.filter((c) => c.chasing) : sim.policeFleet

  for (let i = 0; i < ticks; i++) {
    const inp = drivePlayer(sim, i)
    if (sc.mode === 'chase') {
      sim.wanted.timer = 120
      sim.wanted.searchLimit = 120
    }

    for (let ci = 0; ci < activeCops.length; ci++) {
      const cop = activeCops[ci]
      if (sc.mode === 'patrol') cop.farDt = 0
      cop._useExpert = mode === 'collect'

      if (cop.reverseTimer <= 0 && !cop.hidden) {
        const plan = cop.chasing ? computePursuitPlan(sim, cop, cop.roleIdx) : computePatrolPlan(sim, cop)
        const isCritical =
          abs(plan.turnNear) > 0.3 ||
          abs(plan.turnFar) > 0.35 ||
          plan.frontClear < 22 ||
          plan.leftClear < 3.4 ||
          plan.rightClear < 3.4 ||
          plan.obsDist < 16 ||
          abs(plan.headingErr) > 0.25 ||
          abs(cop.side || 0) > 1.8 ||
          cop.wallHit

        // Subsample straightaways (~5-6 Hz) and densely sample corners/obstacles/recovery (~15-20 Hz)!
        const stride = mode === 'dagger' ? (isCritical ? 7 : 24) : isCritical ? 8 : 20
        if ((i + ci) % stride === 0) {
          extractPoliceFeatures(featBuf, sim, cop, plan)
          const label = expertPolicePolicy(sim, cop, plan)
          pushRow(featBuf, label, si)
        }
      }

      // Controlled exploration perturbations during initial BC 'collect' so the NN learns smooth recovery from drift & off-center lines!
      if (mode === 'collect' && i > 60 && (i + ci * 17) % 140 === 0 && rand() < 0.28 && cop.speed > 5) {
        cop.yaw += (rand() - 0.5) * 0.14
        cop.side += (rand() - 0.5) * 2.2
      }
    }

    sim.tick(1 / 120, inp, { trans: 'auto', weather: sc.weather })
  }
}

if (bufPos > 0) chunks.push(buf.subarray(0, bufPos))
const outBuf = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
fs.writeFileSync(outPath, outBuf)
console.log(JSON.stringify({ mode, episodes: scenarios.length, samples: totalSamples, outPath }))
