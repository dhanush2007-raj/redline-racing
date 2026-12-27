import { elevation, roadPose } from './elevation.js'
import { roadHeight } from './surface.js'
import { countryTraffic, rivalTick } from './routes.js'
import { Challenges } from './challenges.js'
import { Climate } from './climate.js'
import { City } from './city.js'
import { Suspension, streetSeam } from './chassis.js'
import { damageState, impactAt, accumulate } from './damage.js'
import { extractRivalFeatures, inferSmartRival, expertRivalPolicy, RIVAL_INPUT_DIM } from './ml-rival.js'
import {
  computePursuitPlan,
  computePatrolPlan,
  assignPoliceRoles,
  hasPoliceLineOfSight,
  extractPoliceFeatures,
  inferPolicePolicy,
  expertPolicePolicy,
  POLICE_INPUT_DIM,
  POLICE_CRASH_THRESHOLD,
  POLICE_PURSUIT_SECONDS,
  POLICE_SEARCH_SECONDS,
} from './police-ai.js'
export { POLICE_CRASH_THRESHOLD, POLICE_PURSUIT_SECONDS, POLICE_SEARCH_SECONDS }
import { CatmullRomCurve3, Vector3 } from './vendor/three.module.min.js'
export const clamp = (v, a, b) => Math.max(a, Math.min(v, b))
export const wrap = (v, n) => ((v % n) + n) % n
export const angle = (v) => wrap(v + Math.PI, Math.PI * 2) - Math.PI
const { sin, cos, hypot, abs, atan2 } = Math
export const tracks = [
  ['Tokyo Drift', 'Tokyo, Japan', 'tokyo'],
  ['Miami Coast', 'Miami, USA', 'coast'],
  ['Alpine GP', 'Spielberg, Austria', 'alpine'],
  ['Marina GP', 'Singapore', 'marina'],
].map(([name, location, id], i) => ({
  name,
  location,
  id,
  race: i >= 2,
  night: i === 0 || i === 3,
  mode: i >= 2 ? 'Circuit race' : 'Free roam',
  model: i >= 2 ? 'Red Bull F1' : 'Toyota Supra MK4',
}))
export const LAPS = 3
export const RACE_TIME_LIMITS = {
  alpine: 210,
  marina: 220,
  'tokyo-street': 70,
  'tokyo-pass': 360,
  'coast-street': 90,
  'coast-pass': 450,
}
export const DEFAULT_SENSITIVITY = 65
export const DEFAULT_STEER_ANGLE = 'auto'
export const AUTO_STEER_ANGLE = { street: 31, race: 22 }
export const DEFAULT_WHEEL_DEG = 'auto'
export const AUTO_WHEEL_DEG = { street: 1080, race: 360 }
export const DEFAULT_STEER_ASSIST = true
export const DEFAULT_RIVAL_STRENGTH = 100
export const DEFAULT_RIVAL_COMP = 50
export const DEFAULT_SMART_RIVAL = true

const CIRCUIT_LANES = [-5.5, -2.75, 0, 2.75, 5.5]
const TRAFFIC_CAR_LENGTH = 4.6

export function random(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

// Intelligent Driver Model (IDM) longitudinal acceleration with bumper-gap clamping.
export function idmAccel(v, v0, gap, dv) {
  const a = 2.6,
    b = 3.8,
    T = 1.15,
    s0 = 2.4
  const desired = Math.max(0.5, v0)
  const free = 1 - Math.pow(Math.max(0, v) / desired, 4)
  let interaction = 0
  if (gap < 48) {
    const safeGap = Math.max(0.35, gap)
    const sStar = Math.max(0, s0 + v * T + (v * dv) / (2 * Math.sqrt(a * b)))
    interaction = (sStar / safeGap) ** 2
  }
  return clamp(a * (free - interaction), -9, 3)
}

// Evaluate candidate lanes for circuit rivals without per-tick allocations.
// Returns { lane, apexLane, apexClear, blocked, leadGap, leadSpeed } with hysteresis to prevent oscillation.
export function pickCircuitLane(sim, c, curLine, comp, pOffset) {
  const road = sim.road,
    len = road.length,
    halfLen = len * 0.5,
    p = sim.p
  const bend = angle(road.at(c.progress + 55).yaw - road.at(c.progress + 10).yaw)
  const apexLane = clamp(Math.sign(bend) * Math.min(5.2, abs(bend) * 9), -5.2, 5.2)
  const cornerWeight = clamp(abs(bend) * 4.5, 0, 1)
  let currentTarget = c.targetLane ?? c.lane
  if (!CIRCUIT_LANES.includes(currentTarget)) {
    let nearest = CIRCUIT_LANES[0],
      bestD = Infinity
    for (let i = 0; i < CIRCUIT_LANES.length; i++) {
      const d = abs(CIRCUIT_LANES[i] - currentTarget)
      if (d < bestD) {
        bestD = d
        nearest = CIRCUIT_LANES[i]
      }
    }
    currentTarget = nearest
    c.targetLane = nearest
  }
  let bestLane = currentTarget,
    bestScore = -Infinity,
    currentScore = -Infinity
  let apexClear = true

  for (let li = 0; li < CIRCUIT_LANES.length; li++) {
    const lane = CIRCUIT_LANES[li]
    let score = -abs(lane - apexLane) * (0.45 + 0.85 * comp) * cornerWeight - abs(lane - curLine) * 0.14
    if (lane === currentTarget) score += 0.65

    const checkCar = (o, oOffset) => {
      const ds = wrap(o.progress - c.progress + halfLen, len) - halfLen
      if (ds <= -6 || ds >= 44) return
      const closing = Math.max(0, (c.speed || 0) - (o.speed || 0))
      const reach = Math.min(44, 11 + closing * 1.8)
      if (ds >= reach) return
      const lat = abs(oOffset - lane)
      if (lat < 3.0) {
        if (ds < 7) score -= 140 * (1 - lat / 3.0)
        else score -= (reach - ds) * (1.8 + 1.2 * comp) * (1 - lat / 3.0)
      }
      if (li === 0 && ds > -4 && ds < Math.min(34, 11 + closing * 1.5) && abs(oOffset - apexLane) < 2.8)
        apexClear = false
    }
    checkCar(p, pOffset)
    for (let i = 0; i < sim.cars.length; i++) {
      const o = sim.cars[i]
      if (o === c || o.hidden) continue
      const oOff = sim.isSmartRival?.(o) ? (o.trackOffset ?? o.line ?? 0) : (o.line ?? o.lane ?? 0)
      checkCar(o, oOff)
    }
    if (lane === currentTarget) currentScore = score
    if (score > bestScore) {
      bestScore = score
      bestLane = lane
    }
  }
  const shouldSwitch = (c.laneHold || 0) <= 0 || bestScore > currentScore + 3.5
  const chosen = shouldSwitch ? bestLane : currentTarget
  if (chosen !== currentTarget) {
    c.targetLane = chosen
    c.laneHold = 0.65 - 0.25 * comp
  }
  // Check longitudinal clearance along current line and immediate merge path.
  let minLeadGap = Infinity,
    leadSpeed = Infinity
  const lookLine = curLine + clamp(chosen - curLine, -0.9, 0.9)
  const checkAhead = (o, oOffset) => {
    const ds = wrap(o.progress - c.progress + halfLen, len) - halfLen
    if (ds <= 0 || ds >= 28) return
    if (abs(oOffset - curLine) < 2.15 || (ds > 6 && abs(oOffset - lookLine) < 2.05)) {
      if (ds < minLeadGap) {
        minLeadGap = ds
        leadSpeed = o.speed
      }
    }
  }
  checkAhead(p, pOffset)
  for (let i = 0; i < sim.cars.length; i++) {
    const o = sim.cars[i]
    if (o === c || o.hidden) continue
    const oOff = sim.isSmartRival?.(o) ? (o.trackOffset ?? o.line ?? 0) : (o.line ?? o.lane ?? 0)
    checkAhead(o, oOff)
  }
  return {
    lane: chosen,
    apexLane,
    apexClear,
    blocked: minLeadGap < 24,
    leadGap: minLeadGap,
    leadSpeed,
  }
}

// Arc-length parametrization keeps vehicle speeds independent of control point spacing.
function circuit(id) {
  const path =
    id === 'alpine'
      ? [
          [0, 0],
          [0, -180],
          [34, -253],
          [195, -300],
          [288, -271],
          [326, -200],
          [300, -128],
          [171, -51],
          [161, 12],
          [229, 66],
          [365, 95],
          [402, 176],
          [333, 233],
          [128, 232],
          [31, 176],
          [0, 110],
        ]
      : [
          [0, 0],
          [0, -220],
          [58, -285],
          [170, -280],
          [211, -233],
          [206, -167],
          [143, -106],
          [160, -53],
          [310, -49],
          [399, -18],
          [419, 54],
          [373, 112],
          [280, 134],
          [238, 208],
          [115, 245],
          [22, 187],
          [0, 104],
        ]
  const curve = new CatmullRomCurve3(
    path.map(([x, z]) => new Vector3(x, 0, z)),
    true,
  )
  curve.arcLengthDivisions = 2500
  const length = curve.getLength(),
    count = Math.ceil(length / 3),
    ds = length / count
  const cells = new Map()
  const points = Array.from({ length: count }, (_, i) => {
    const { x, z } = curve.getPointAt(i / count),
      d = curve.getTangentAt(i / count)
    const q = { x, z, yaw: atan2(d.x, -d.z), s: i * ds }
    const key = Math.floor(x / 48) * 10000 + Math.floor(z / 48)
    let bucket = cells.get(key)
    if (!bucket) cells.set(key, (bucket = []))
    bucket.push(q)
    return q
  })
  function at(s, offset = 0) {
    const f = wrap(s, length) / ds,
      i = Math.floor(f),
      a = points[i],
      b = points[(i + 1) % count],
      t = f - i
    const yaw = a.yaw + t * angle(b.yaw - a.yaw)
    return {
      x: a.x + t * (b.x - a.x) + offset * cos(yaw),
      z: a.z + t * (b.z - a.z) + offset * sin(yaw),
      yaw,
    }
  }
  function nearest(x, z) {
    let min = Infinity,
      p
    const ix = Math.floor(x / 48),
      iz = Math.floor(z / 48)
    const scan = (list) => {
      if (!list) return
      for (const a of list) {
        const d = (x - a.x) ** 2 + (z - a.z) ** 2
        if (d < min) {
          min = d
          p = a
        }
      }
    }
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) scan(cells.get((ix + i) * 10000 + (iz + j)))
    if (!p || min > 48 * 48) scan(points)
    const dx = x - p.x,
      dz = z - p.z
    return {
      s: wrap(p.s + dx * sin(p.yaw) - dz * cos(p.yaw), length),
      offset: dx * cos(p.yaw) + dz * sin(p.yaw),
      yaw: p.yaw,
    }
  }
  return { points, at, nearest, length, ds }
}
// A rounded block loop. The lane offset swaps sides for left-hand traffic.
function route(city, x, z, width, height, offset, dir) {
  const r = 14 - offset,
    w = width - 28,
    h = height - 28,
    arc = (r * Math.PI) / 2
  const length = 2 * (w + h) + 4 * arc
  return (car, dt) => {
    car.path = wrap(car.path + (dir * dt * car.speed) / (car.stretch || 1), length)
    let s = car.path,
      a = Math.PI / 2,
      u = x + 14,
      v = z + offset
    for (let i = 0; i < 4; i++) {
      const d = i % 2 ? h : w
      u += sin(a) * Math.min(s, d)
      v -= cos(a) * Math.min(s, d)
      if (s <= d) break
      s -= d
      const end = a + Math.min(arc, s) / r
      u += r * (cos(a) - cos(end))
      v += r * (sin(a) - sin(end))
      a = end
      if (s <= arc) break
      s -= arc
    }
    Object.assign(car, city.pose(u, v, a + (dir < 0 ? Math.PI : 0)))
  }
}
const specs = [
  {
    mass: 1540,
    wheelbase: 2.545,
    red: 7100,
    idle: 850,
    caps: [68, 110, 158, 201, 249, 295],
    power: 240000,
    drag: 0.39,
    grip: 1.04,
  },
  {
    mass: 798,
    wheelbase: 3.4,
    red: 14500,
    idle: 3500,
    caps: [104, 141, 174, 213, 247, 284, 323, 362],
    power: 735000,
    drag: 0.78,
    grip: 1.81,
  },
]
const policeSpecs = [
  {
    mass: 1620,
    wheelbase: 2.76,
    red: 7400,
    idle: 900,
    caps: [72, 118, 168, 215, 265, 315],
    power: 335000,
    drag: 0.37,
    grip: 1.24,
  },
  {
    mass: 840,
    wheelbase: 3.4,
    red: 14500,
    idle: 3500,
    caps: [108, 146, 180, 220, 255, 294, 332, 372],
    power: 760000,
    drag: 0.76,
    grip: 1.86,
  },
]
export class Simulation {
  constructor(track) {
    this.track = track
    this.climate = new Climate(track)
    this.race = track.race
    this.spec = specs[+this.race]
    this.stepX = track.id === 'coast' ? 102 : 128
    this.stepZ = track.id === 'coast' ? 188 : 128
    this.X = this.stepX * 3
    this.Z = this.stepZ * 3
    this.blocked = 0
    this.time = this.travel = 0
    this.timeLimit = this.race ? RACE_TIME_LIMITS[track.id] || 210 : null
    this.timedOut = false
    this.finished = false
    this.cooldown = 0
    this.cars = []
    this.impact = 0
    this.rivalStrength = DEFAULT_RIVAL_STRENGTH
    this.rivalComp = DEFAULT_RIVAL_COMP
    this.smartRival = DEFAULT_SMART_RIVAL
    this.wheelRatio = this.race
      ? (AUTO_WHEEL_DEG.race * 0.5) / AUTO_STEER_ANGLE.race
      : (AUTO_WHEEL_DEG.street * 0.5) / AUTO_STEER_ANGLE.street
    this._mlFeatures = new Float32Array(RIVAL_INPUT_DIM)
    this._policeFeatures = new Float32Array(POLICE_INPUT_DIM)
    this._nearCache = null
    this.policeSpec = policeSpecs[0]
    this.policeFleet = []
    this.wanted = {
      stars: 0,
      hits: 0,
      timer: 0,
      lastHitTime: -99,
      lastRamTime: -99,
      active: false,
      sightLost: false,
      lastSeenX: 0,
      lastSeenZ: 0,
      lastSeenYaw: 0,
      lastSeenTime: -99,
      searchPhase: 'chase',
      searchTimer: 0,
      searchLimit: POLICE_SEARCH_SECONDS,
      roleSwitches: 0,
    }
    this.p = {
      suspension: new Suspension(this.spec, this.race),
      damage: damageState(),
      speed: 0,
      side: 0,
      turn: 0,
      steer: 0,
      steerDeg: 0,
      baseLockDeg: this.race ? AUTO_STEER_ANGLE.race : AUTO_STEER_ANGLE.street,
      maxLockDeg: this.race ? AUTO_STEER_ANGLE.race : AUTO_STEER_ANGLE.street,
      wheelDeg: 0,
      gear: 1,
      rpm: this.spec.idle,
      shift: 0,
      progress: 0,
      braking: false,
      slip: 0,
      throttle: 0,
      pedal: 0,
      hand: 0,
      ax: 0,
      ay: 0,
      shock: 0,
      scrape: 0,
      reverseHold: 0,
      reverse: false,
    }
    if (this.race) {
      this.road = circuit(track.id)
      this.countdown = 3
      for (let i = 0; i < 5; i++) {
        const progress = -5 - i * 8,
          lane = i % 2 ? 2.35 : -2.35
        const car = {
          ...this.road.at(progress, lane),
          progress,
          lane,
          line: lane,
          targetLane: i % 2 ? 2.75 : -2.75,
          laneHold: 0,
          speed: 0,
          skill: 0.87 - i * 0.055,
        }
        if (i === 0) {
          // Car 0 is the physics-driven ML Smart Rival (driven by the trained 2x32 MLP).
          Object.assign(car, {
            ml: true,
            _mlActive: true,
            suspension: new Suspension(this.spec, true),
            damage: damageState(),
            side: 0,
            turn: 0,
            steer: 0,
            gear: 1,
            rpm: this.spec.idle,
            shift: 0,
            throttle: 0,
            pedal: 0,
            hand: 0,
            ax: 0,
            ay: 0,
            trackOffset: lane,
            offroad: false,
            stuckTimer: 0,
            reverseTimer: 0,
            deadlockTimer: 0,
          })
        }
        this.cars.push(car)
      }
      this.p.progress = -45
      Object.assign(this.p, this.road.at(-45, 2.35))
    } else {
      this.countdown = 0
      this.city = new City(this)
      Object.assign(this.p, { x: track.id === 'coast' ? this.X + 2.5 : -2.5, z: 46, yaw: 0 })
      const rand = random(42)
      // Nearby vehicles make the entrance to the city immediately active.
      const outer = this.stepX * 3
      for (let i = 0; i < 2; i++) {
        const dir = i ? 1 : -1
        const left = track.id === 'coast' ? outer - this.stepX : 0
        const lane = (i ? 1 : -1) * 6 * (track.id === 'coast' ? 1 : -1)
        const follow = route(this.city, left, -this.Z, this.stepX, this.Z * 2, lane, dir)
        const quarter = ((14 - lane) * Math.PI) / 2
        const path =
          track.id === 'coast'
            ? this.stepX - 28 + quarter + this.Z - 14 + (i ? -49 : 19)
            : 2 * (this.stepX - 28) + 3 * quarter + 3 * this.Z - 42 - (i ? 19 : -49)
        const car = { path, follow, speed: 11, cruise: 11 }
        follow(car, 0)
        this.cars.push(car)
      }
      for (let i = 0; i < 46; i++) {
        let a, b, w, h, valid = false
        for (let tries = 0; tries < 12; tries++) {
          a = Math.floor(rand() * 6)
          b = Math.floor(rand() * 6)
          w = 1 + Math.floor(rand() * (6 - a))
          h = 1 + Math.floor(rand() * (6 - b))
          const ix0 = a - 3,
            ix1 = ix0 + w,
            iz0 = b - 3,
            iz1 = iz0 + h
          // Keep Tokyo city traffic loops out of the closed Imperial Palace interior (-1, -1).
          const crossesPalace =
            !this.city.coast &&
            (((ix0 === -1 || ix1 === -1) && iz0 < 0 && iz1 > -2) ||
              ((iz0 === -1 || iz1 === -1) && ix0 < 0 && ix1 > -2))
          if (!crossesPalace) {
            valid = true
            break
          }
        }
        if (!valid) continue
        const dir = i % 2 ? 1 : -1
        const follow = route(
          this.city,
          (a - 3) * this.stepX,
          (b - 3) * this.stepZ,
          w * this.stepX,
          h * this.stepZ,
          dir * (track.id === 'tokyo' ? -1 : 1) * (i % 3 ? 6 : 2.7),
          dir,
        )
        const speed = 8 + rand() * 6,
          car = { follow, path: rand() * 3100, speed, cruise: speed }
        follow(car, 0)
        if (
          hypot(car.x - this.p.x, car.z - this.p.z) > 22 &&
          !this.cars.some((c) => hypot(car.x - c.x, car.z - c.z) < 10)
        )
          this.cars.push(car)
      }
      countryTraffic(this)
      this.rivals = Array.from({ length: 3 }, (_, rival) => ({
        rival,
        x: 0,
        z: 0,
        yaw: 0,
        speed: 0,
        hidden: true,
      }))
      this.cars.push(...this.rivals)
      this.challenges = new Challenges(this)
      this.city.addTraffic(this.cars)
      this.initPoliceFleet()
    }
    this.locate()
    this.prevP = {
      wheels: Array.from({ length: 4 }, () => ({ height: 0, spin: 0, steer: 0 })),
    }
    this.snapInterpolation()
  }
  isSmartRival(c) {
    return !!(c && c.ml && this.smartRival)
  }
  trackNearest(x, z) {
    const c = this._nearCache
    if (c && c.x === x && c.z === z) return c.res
    const res = this.road.nearest(x, z)
    this._nearCache = { x, z, res }
    return res
  }
  capturePrev() {
    const p = this.p,
      s = p.suspension,
      prev = this.prevP
    prev.x = p.x
    prev.y = p.y || 0
    prev.z = p.z
    prev.yaw = p.yaw
    prev.grade = p.grade || 0
    prev.bank = p.bank || 0
    prev.slopeX = p.slopeX || 0
    prev.slopeZ = p.slopeZ || 0
    prev.steer = p.steer
    prev.heave = s.heave
    prev.pitch = s.pitch
    prev.roll = s.roll
    for (let i = 0; i < 4; i++) {
      const w = s.wheels[i],
        pw = prev.wheels[i]
      pw.height = w.height
      pw.spin = w.spin
      pw.steer = w.steer
    }
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i]
      let cp = c.prev
      if (!cp) cp = c.prev = {}
      cp.x = c.x
      cp.y = c.y || 0
      cp.z = c.z
      cp.yaw = c.yaw
      cp.hidden = !!c.hidden
    }
    for (let i = 0; i < this.policeFleet.length; i++) {
      this.snapPolicePrev(this.policeFleet[i])
    }
  }
  snapPolicePrev(cop) {
    const s = cop.suspension
    let cp = cop.prev
    if (!cp || !cp.wheels) {
      cp = cop.prev = {
        wheels: Array.from({ length: 4 }, () => ({ height: 0, spin: 0, steer: 0 })),
      }
    }
    cp.x = cop.x
    cp.y = cop.y || 0
    cp.z = cop.z
    cp.yaw = cop.yaw
    cp.grade = cop.grade || 0
    cp.bank = cop.bank || 0
    cp.slopeX = cop.slopeX || 0
    cp.slopeZ = cop.slopeZ || 0
    cp.heave = s ? s.heave : 0
    cp.pitch = s ? s.pitch : 0
    cp.roll = s ? s.roll : 0
    cp.hidden = !!cop.hidden
    if (s) {
      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const w = s.wheels[wIdx],
          pw = cp.wheels[wIdx]
        pw.height = w.height
        pw.spin = w.spin
        pw.steer = w.steer
      }
    }
  }
  snapInterpolation() {
    this.capturePrev()
  }
  poseAt(alpha, out) {
    const a = clamp(alpha ?? 1, 0, 1),
      p = this.p,
      prev = this.prevP,
      s = p.suspension
    const dx = p.x - prev.x,
      dz = p.z - prev.z
    const t = dx * dx + dz * dz > 225 ? 1 : a
    out.x = prev.x + dx * t
    out.y = prev.y + ((p.y || 0) - prev.y) * t
    out.z = prev.z + dz * t
    out.yaw = prev.yaw + angle(p.yaw - prev.yaw) * t
    out.grade = prev.grade + ((p.grade || 0) - prev.grade) * t
    out.bank = prev.bank + ((p.bank || 0) - prev.bank) * t
    out.slopeX = prev.slopeX + ((p.slopeX || 0) - prev.slopeX) * t
    out.slopeZ = prev.slopeZ + ((p.slopeZ || 0) - prev.slopeZ) * t
    out.steer = prev.steer + (p.steer - prev.steer) * t
    out.heave = prev.heave + (s.heave - prev.heave) * t
    out.pitch = prev.pitch + (s.pitch - prev.pitch) * t
    out.roll = prev.roll + (s.roll - prev.roll) * t
    for (let i = 0; i < 4; i++) {
      const w = s.wheels[i],
        pw = prev.wheels[i],
        ow = out.wheels[i]
      ow.height = pw.height + (w.height - pw.height) * t
      ow.spin = pw.spin + (w.spin - pw.spin) * t
      ow.steer = pw.steer + (w.steer - pw.steer) * t
      ow.compression = w.compression
      ow.damage = w.damage
    }
    return out
  }
  carPoseAt(c, alpha, out) {
    const a = clamp(alpha ?? 1, 0, 1),
      prev = c.prev
    if (!prev || prev.hidden !== !!c.hidden) {
      out.x = c.x
      out.y = c.y || 0
      out.z = c.z
      out.yaw = c.yaw
      return out
    }
    const dx = c.x - prev.x,
      dz = c.z - prev.z
    const t = dx * dx + dz * dz > 225 ? 1 : a
    out.x = prev.x + dx * t
    out.y = prev.y + ((c.y || 0) - prev.y) * t
    out.z = prev.z + dz * t
    out.yaw = prev.yaw + angle(c.yaw - prev.yaw) * t
    return out
  }
  policePoseAt(cop, alpha, out) {
    const a = clamp(alpha ?? 1, 0, 1),
      prev = cop.prev,
      s = cop.suspension
    const snap = !prev || !prev.wheels || prev.hidden !== !!cop.hidden
    const dx = snap ? 0 : cop.x - prev.x
    const dz = snap ? 0 : cop.z - prev.z
    const t = snap || dx * dx + dz * dz > 225 ? 1 : a
    out.x = snap ? cop.x : prev.x + dx * t
    out.y = snap ? cop.y || 0 : prev.y + ((cop.y || 0) - prev.y) * t
    out.z = snap ? cop.z : prev.z + dz * t
    out.yaw = snap ? cop.yaw : prev.yaw + angle(cop.yaw - prev.yaw) * t
    out.grade = snap ? cop.grade || 0 : prev.grade + ((cop.grade || 0) - prev.grade) * t
    out.bank = snap ? cop.bank || 0 : prev.bank + ((cop.bank || 0) - prev.bank) * t
    out.slopeX = snap ? cop.slopeX || 0 : prev.slopeX + ((cop.slopeX || 0) - prev.slopeX) * t
    out.slopeZ = snap ? cop.slopeZ || 0 : prev.slopeZ + ((cop.slopeZ || 0) - prev.slopeZ) * t
    out.heave = s ? (snap ? s.heave : prev.heave + (s.heave - prev.heave) * t) : 0
    out.pitch = s ? (snap ? s.pitch : prev.pitch + (s.pitch - prev.pitch) * t) : 0
    out.roll = s ? (snap ? s.roll : prev.roll + (s.roll - prev.roll) * t) : 0
    if (out.wheels && s) {
      for (let i = 0; i < 4; i++) {
        const w = s.wheels[i],
          pw = prev?.wheels?.[i],
          ow = out.wheels[i]
        ow.height = snap || !pw ? w.height : pw.height + (w.height - pw.height) * t
        ow.spin = snap || !pw ? w.spin : pw.spin + (w.spin - pw.spin) * t
        ow.steer = snap || !pw ? w.steer : pw.steer + (w.steer - pw.steer) * t
        ow.compression = w.compression
        ow.load = w.load
      }
    }
    return out
  }
  repair() {
    const p = this.p
    p.damage = damageState()
    if (p.suspension?.wheels) {
      for (let i = 0; i < p.suspension.wheels.length; i++) {
        const w = p.suspension.wheels[i]
        w.damage = 0
        w.toe = 0
        if (w.load > 0 && w.staticLoad > 0) {
          const load = w.load / w.staticLoad
          w.grip =
            w.load *
            (w.off ? 0.46 : w.curb ? 0.86 : 1) *
            clamp(1 - 0.065 * (load - 1), 0.82, 1.065)
        }
      }
    }
    p.shock = 0
    p.scrape = 0
    this.lastHit = null
    this.impact = 0
    this.onRepair?.()
  }
  reset() {
    this.challenges?.reset()
    let p = this.p
    if (this.race) Object.assign(p, this.road.at(p.progress))
    else Object.assign(p, this.city.recover(p))
    p.speed = p.turn = p.side = p.steer = p.steerDeg = p.wheelDeg = p.shift = p.slip = 0
    p.gear = 1
    p.suspension.reset()
    p.damage = damageState()
    this.blocked = 0
    this._nearCache = null
    this.locate()
    this.lastHit = null
    this.offroad = this.wrong = p.braking = false
    this.cooldown = this.impact = 0
    Object.assign(p, {
      throttle: 0,
      pedal: 0,
      hand: 0,
      ax: 0,
      ay: 0,
      shock: 0,
      scrape: 0,
      reverseHold: 0,
      reverse: false,
      rpm: this.spec.idle,
    })
    this.clearWanted()
    this.snapInterpolation()
  }
  get police() {
    // Primary nearest chasing cruiser (or nearest patrolling cruiser in free roam, null in races).
    if (this.race || !this.policeFleet.length) return null
    let best = null,
      bestD = Infinity
    for (let i = 0; i < this.policeFleet.length; i++) {
      const c = this.policeFleet[i]
      if (c.chasing && c.dist < bestD) {
        best = c
        bestD = c.dist
      }
    }
    return best || this.policeFleet[0]
  }
  initPoliceFleet() {
    if (this.race || !this.city) {
      this.policeFleet = []
      return
    }
    const coast = this.track.id === 'coast'
    const defs = coast
      ? [
          { loop: [[3, -1], [2, -1], [2, 1], [3, 1]], start: [3, -0.45], yaw: Math.PI, speed: 13 },
          { loop: [[2, 0], [3, 0], [3, -2], [2, -2]], start: [2, 0.35], yaw: 0, speed: 14 },
          { loop: [[1, 1], [2, 1], [2, -1], [1, -1]], start: [1, 0.2], yaw: 0, speed: 12.5 },
          { loop: [[-1, -1], [1, -1], [1, 1], [-1, 1]], start: [0, -1], yaw: Math.PI / 2, speed: 13.5 },
          { loop: [[-2, 0], [0, 0], [0, -2], [-2, -2]], start: [-1, 0], yaw: Math.PI / 2, speed: 13 },
        ]
      : [
          { loop: [[0, -1], [1, -1], [1, 1], [0, 1]], start: [0, -0.65], yaw: 0, speed: 13.5 },
          { loop: [[-2, 0], [-2, -2], [0, -2], [0, 0]], start: [-2, 0.1], yaw: 0, speed: 13 },
          { loop: [[1, 0], [2, 0], [2, -2], [1, -2]], start: [1, -0.35], yaw: 0, speed: 14 },
          { loop: [[-2, 1], [0, 1], [0, 2], [-2, 2]], start: [-1, 1], yaw: Math.PI / 2, speed: 12.5 },
          { loop: [[2, 1], [3, 1], [3, -1], [2, -1]], start: [2, 0.6], yaw: 0, speed: 13.5 },
        ]
    const laneShift = (coast ? 1 : -1) * 3.8
    this.policeFleet = defs.map((d, id) => {
      const lx = d.start[0] * this.stepX + (d.yaw === 0 ? laneShift : 0)
      const lz = d.start[1] * this.stepZ + (d.yaw !== 0 ? laneShift : 0)
      const pose = this.city.pose(lx, lz, d.yaw)
      const cop = {
        id,
        police: true,
        chasing: false,
        roleIdx: id,
        roleHold: 0,
        hasSight: false,
        trafficHit: false,
        hidden: false,
        visible: false,
        patrolLoop: d.loop,
        patrolIdx: 0,
        patrolSpeed: d.speed,
        lightsPhase: id * 0.23,
        sirenMode: 'off',
        dist: hypot(this.p.x - pose.x, this.p.z - pose.z),
        closingSpeed: 0,
        x: pose.x,
        y: 0,
        z: pose.z,
        yaw: pose.yaw,
        baseY: 0,
        baseGrade: 0,
        baseYaw: pose.yaw,
        rise: 0,
        grade: 0,
        bank: 0,
        slopeX: 0,
        slopeZ: 0,
        waveX: 0,
        waveZ: 0,
        normalAccel: 0,
        mile: null,
        tunnel: false,
        wallHit: false,
        wallClosing: 0,
        speed: d.speed,
        side: 0,
        turn: 0,
        steer: 0,
        gear: 2,
        rpm: this.policeSpec.idle + 1400,
        shift: 0,
        throttle: 0.3,
        pedal: 0,
        ax: 0,
        ay: 0,
        braking: false,
        contact: 0,
        stuckTimer: 0,
        reverseTimer: 0,
        reverseCooldown: 0,
        deadlockTimer: 0,
        suspension: new Suspension(this.policeSpec, false),
        damage: damageState(),
        surface: {},
        prev: null,
      }
      this.locatePolice(cop)
      this.snapPolicePrev(cop)
      return cop
    })
    // Ensure no civilian traffic car spawns overlapped with a patrolling police cruiser at startup.
    for (const cop of this.policeFleet) {
      for (const car of this.cars) {
        if (!car.hidden && car.follow && hypot(car.x - cop.x, car.z - cop.z) < 14) {
          car.path += 45
          car.follow(car, 0)
        }
      }
    }
  }
  locatePolice(cop) {
    const city = this.city
    if (!city) return cop
    const surf = city.surfaceAt(cop.x, cop.z)
    cop.mile = surf.mile
    cop.roadBase = surf.base
    cop.tunnel = surf.tunnel
    cop.baseY = surf.base?.y || 0
    cop.baseGrade = surf.base?.grade || 0
    cop.baseYaw = surf.base ? surf.base.yaw : cop.yaw
    roadPose(cop, cop, false, surf.base)
    const surfOut = (cop.surface ??= {})
    surfOut.x = cop.x
    surfOut.y = cop.y
    surfOut.z = cop.z
    surfOut.yaw = cop.yaw
    surfOut.grade = cop.grade
    surfOut.bank = cop.bank
    surfOut.slopeX = cop.slopeX
    surfOut.slopeZ = cop.slopeZ
    return cop
  }
  samplePoliceSuspension(cop) {
    this.locatePolice(cop)
    const sus = cop.suspension
    if (!sus || !this.city) return
    const c = cos(cop.yaw),
      s = sin(cop.yaw)
    sus.normalAccel = clamp(cop.normalAccel || 0, -0.88 * 9.81, 1.2 * 9.81)
    const base = cop.roadBase
    const tunnel = cop.tunnel
    for (let i = 0; i < sus.wheels.length; i++) {
      const w = sus.wheels[i]
      const wx = cop.x + c * w.x - s * w.mountZ
      const wz = cop.z + s * w.x + c * w.mountZ
      const rough = roadHeight(wx, wz, false)
      w.curb = false
      w.off = false
      if (base) {
        const ws = base.s - w.mountZ * cos(cop.yaw - base.yaw) - w.x * sin(cop.yaw - base.yaw)
        const joints = tunnel ? Math.exp(-Math.pow(sin((ws * Math.PI) / 15) * 31, 2)) * 0.006 : 0
        w.terrain = rough * 0.76 + joints
      } else if (this.city.bypass(wx, wz)) {
        w.terrain = rough
      } else {
        const { x: u, z: v } = this.city.local(wx, wz)
        const dx = abs(u - Math.round(u / this.stepX) * this.stepX),
          dz = abs(v - Math.round(v / this.stepZ) * this.stepZ)
        const seam = Math.max(
          dx < 9.9 ? streetSeam(v, this.stepZ) : 0,
          dz < 9.9 ? streetSeam(u, this.stepX) : 0,
        )
        w.terrain = rough + 0.011 * seam
      }
      w.terrain += elevation(wx, wz, false) - cop.rise - (wx - cop.x) * cop.waveX - (wz - cop.z) * cop.waveZ
    }
  }
  clearWanted() {
    this.wanted.stars = 0
    this.wanted.hits = 0
    this.wanted.timer = 0
    this.wanted.lastHitTime = -99
    this.wanted.lastRamTime = -99
    this.wanted.active = false
    this.wanted.sightLost = false
    this.wanted.searchPhase = 'chase'
    this.wanted.searchTimer = 0
    this.wanted.roleSwitches = 0
    for (let i = 0; i < this.policeFleet.length; i++) {
      const cop = this.policeFleet[i]
      cop.chasing = false
      cop.hasSight = false
      cop.roleHold = 0
      cop.searchNodes = null
      cop.searchIdx = 0
      cop.roamP0 = null
      cop.roamP1 = null
      cop.roamP2 = null
      cop.roamP3 = null
      cop.patrolSplineDir = 0
      cop.sirenMode = 'off'
      cop.stuckTimer = cop.reverseTimer = cop.reverseCooldown = cop.deadlockTimer = 0
    }
  }
  dispatchNearestPolice(targetCount) {
    if (this.race || !this.policeFleet.length) return
    const p = this.p
    this.wanted.sightLost = false
    this.wanted.searchPhase = 'chase'
    this.wanted.searchTimer = 0
    this.wanted.lastSeenX = p.x
    this.wanted.lastSeenZ = p.z
    this.wanted.lastSeenYaw = p.yaw
    this.wanted.lastSeenTime = this.time
    const chasing = this.policeFleet.filter((c) => c.chasing)
    const need = Math.min(this.policeFleet.length, targetCount) - chasing.length
    if (need <= 0) return
    const candidates = this.policeFleet
      .filter((c) => !c.chasing)
      .sort((a, b) => hypot(a.x - p.x, a.z - p.z) - hypot(b.x - p.x, b.z - p.z))
    for (let i = 0; i < Math.min(need, candidates.length); i++) {
      const cop = candidates[i]
      cop.chasing = true
      cop.hidden = false
      cop.roleHold = 0
      cop.searchNodes = null
      cop.stuckTimer = cop.reverseTimer = cop.deadlockTimer = 0
      // Never pop out of nowhere near player; only if cruiser is way across the far mountain (> 750 m), route it to an outer city avenue off-screen.
      const d = hypot(cop.x - p.x, cop.z - p.z)
      if (d > 750 && this.city && !this.city.outside(p.x, p.z) && !this.city.bypass(p.x, p.z)) {
        const loc = this.city.local(p.x, p.z)
        let ix = clamp(Math.round(loc.x / this.stepX) + (i % 2 ? 2 : -2), -3, 3)
        const iz = clamp(Math.round(loc.z / this.stepZ) + (i < 2 ? -2 : 2), -3, 3)
        if (this.city.isBlockedNode?.(ix, iz)) ix = 0
        const wp = this.city.world(ix * this.stepX, iz * this.stepZ)
        cop.x = wp.x
        cop.z = wp.z
        cop.yaw = atan2(p.x - wp.x, wp.z - p.z)
        cop.speed = 20
        cop.side = cop.turn = cop.steer = 0
        cop.suspension?.reset()
        this.locatePolice(cop)
        this.snapPolicePrev(cop)
      }
    }
  }
  gear(delta) {
    const { p, spec } = this,
      n = p.gear + delta
    if (!p.shift && n >= 1 && n <= spec.caps.length && p.speed * 3.6 < spec.caps[n - 1] * 1.03) {
      p.gear = n
      p.shift = this.race ? 0.065 : 0.19
    }
  }
  syncSteering(settings = {}) {
    const p = this.p
    const rawAngle = settings.steerAngle
    let baseLock
    if (rawAngle === undefined) {
      baseLock = this.race ? 0.52 : 0.58
    } else if (rawAngle === 'auto' || rawAngle === null || rawAngle === '' || +rawAngle === 0) {
      baseLock = ((this.race ? AUTO_STEER_ANGLE.race : AUTO_STEER_ANGLE.street) * Math.PI) / 180
    } else {
      const parsed = Number(rawAngle)
      baseLock = Number.isFinite(parsed)
        ? (clamp(parsed, 16, 42) * Math.PI) / 180
        : ((this.race ? AUTO_STEER_ANGLE.race : AUTO_STEER_ANGLE.street) * Math.PI) / 180
    }
    const capLock = rawAngle === undefined ? Math.max(0.64, baseLock * 1.1) : baseLock
    const rawWheel = settings.wheelDeg
    const parsedWheel =
      rawWheel != null && rawWheel !== '' && rawWheel !== 'auto' ? Number(rawWheel) : NaN
    const lockToLock =
      Number.isFinite(parsedWheel) && parsedWheel > 0
        ? clamp(parsedWheel, 180, 1080)
        : this.race
          ? AUTO_WHEEL_DEG.race
          : AUTO_WHEEL_DEG.street
    this.wheelRatio = ((lockToLock * Math.PI) / 360) / baseLock
    const refLock = this.race ? 0.52 : 0.58
    const speedKnee =
      rawAngle === undefined
        ? this.race
          ? 158
          : 96
        : (this.race ? 158 : 96) * Math.pow(refLock / baseLock, 0.85)
    const speed = abs(p.speed)
    const maxLock = Math.min(capLock, baseLock / (1 + speed ** 2 / speedKnee))
    p.steer = clamp(p.steer, -capLock, capLock)
    p.steerDeg = (p.steer * 180) / Math.PI
    p.baseLockDeg = (baseLock * 180) / Math.PI
    p.maxLockDeg = (maxLock * 180) / Math.PI
    p.wheelDeg = p.steerDeg * this.wheelRatio
    return { rawAngle, baseLock, capLock, maxLock }
  }
  // Tire forces are expressed as acceleration at the centre of mass.
  tick(dt, input, settings = {}) {
    if (this.finished) return
    this.capturePrev()
    this._nearCache = null
    this.rivalStrength = clamp(settings.rivalStrength ?? DEFAULT_RIVAL_STRENGTH, 50, 125)
    this.rivalComp = clamp(settings.rivalComp ?? DEFAULT_RIVAL_COMP, 0, 100)
    this.smartRival = settings.smartRival ?? DEFAULT_SMART_RIVAL
    const steerCfg = this.syncSteering(settings)
    this.climate.tick(dt, settings)
    const p = this.p,
      { mass, wheelbase: L, idle, red, caps, power, drag, grip } = this.spec
    const ease = (from, to, k) => from + (to - from) * -Math.expm1(-dt * k)
    const gasIn = typeof input.gas === 'number' ? clamp(input.gas, 0, 1) : +!!input.gas
    const brakeIn = typeof input.brake === 'number' ? clamp(input.brake, 0, 1) : +!!input.brake
    const handIn = typeof input.hand === 'number' ? clamp(input.hand, 0, 1) : +!!input.hand
    if (this.countdown > 0) {
      this.countdown = Math.max(0, this.countdown - dt)
      p.rpm = ease(p.rpm, gasIn > 0.05 ? red * (0.2 + 0.28 * gasIn) : idle, 9)
      return
    }
    this.time += dt
    this.cooldown -= dt
    this.impact = 0
    p.scrape *= Math.exp(-dt * 10)
    p.shock = Math.max(0, p.shock - dt)
    const u = p.speed,
      v = p.side,
      speed = abs(u),
      kmh = speed * 3.6
    p.shift = Math.max(0, p.shift - dt)
    if ((settings.trans ?? 'auto') === 'auto' && !p.reverse) {
      if (kmh > caps[p.gear - 1] * 0.96) this.gear(1)
      else if (p.gear > 1 && kmh < caps[p.gear - 2] * 0.77) this.gear(-1)
    }
    // Reverse is selected deliberately, never just because an impact pushed us backwards.
    p.reverseHold = brakeIn > 0.1 && gasIn < 0.05 && u < 0.18 && !p.shock ? p.reverseHold + dt : 0
    p.reverse = p.reverseHold > 0.24
    const brakeCmd = !p.reverse ? (u < -0.3 ? Math.max(brakeIn, gasIn) : brakeIn) : 0
    const gasCmd = p.shock ? 0 : p.reverse ? brakeIn : u >= -0.3 && brakeCmd <= 0.02 ? gasIn : 0
    p.throttle = ease(p.throttle, gasCmd, gasCmd > 0.01 ? 13 : 26)
    p.pedal = ease(p.pedal, brakeCmd, brakeCmd > 0.01 ? 19 : 30)
    p.hand = ease(p.hand, handIn, handIn > 0.01 ? 16 : 5.7)
    p.braking = p.pedal > 0.07 || p.hand > 0.15
    const limit = p.reverse ? 43 : caps[p.gear - 1],
      ratio = kmh / limit
    const clutch = p.shift ? 0 : clamp(1 - p.hand * 1.5, 0, 1)
    const rev = Math.max(idle, p.throttle * red * (0.29 + 0.6 * p.hand), Math.min(1, ratio) * red)
    p.rpm = ease(p.rpm, rev, p.shift ? 21 : 13)
    const cleanDown = this.race ? 0.00215 * speed ** 2 : 0,
      down = cleanDown * p.damage.aero
    p.suspension.sample(this)
    p.suspension.integrate(dt, p.ax, p.ay, mass * down, mass * cleanDown * L * p.damage.aeroBalance)
    const mu =
      grip * (1 - (this.tunnel ? 0 : this.climate.wet * 0.115)) * (this.track.id === 'tokyo' ? 0.94 : 1)
    const g = mu * (9.81 + down)
    const hasAnalogSteer = typeof input.steer === 'number' && Number.isFinite(input.steer)
    const sensitivity = clamp((settings.sens ?? DEFAULT_SENSITIVITY) / 50, 0.4, 2)
    const rawDemand = hasAnalogSteer ? clamp(input.steer, -1, 1) : +!!input.right - +!!input.left
    const analogExpo = clamp(1.65 - 0.42 * sensitivity, 0.85, 1.55)
    const demand = hasAnalogSteer
      ? Math.sign(rawDemand) * Math.pow(abs(rawDemand), analogExpo)
      : rawDemand
    const { rawAngle, baseLock, capLock, maxLock } = steerCfg
    const assistOn = settings.steerAssist ?? DEFAULT_STEER_ASSIST
    const beta = Math.atan2(v, Math.max(speed, 4))
    // Filter digital directions, but allow a faster change of lock when catching a slide.
    const counter = assistOn ? clamp((abs(beta) - 0.055) * 4, 0, 1) * (u > 4 ? 1 : 0) : 0
    const assist = assistOn ? clamp(beta * 0.74, -0.43, 0.43) * counter * (1 - p.hand * 0.76) : 0
    // Keep short taps usable at speed. A reversal crosses centre sooner
    // without jumping directly from full left lock to full right lock.
    const fast = clamp((speed - 22) / 32, 0, 1)
    // Preserve the parking turning circle and ramp in the extra lock as the car pulls away.
    const rolling = clamp((speed - 3) / 7, 0, 1)
    const gainSlope =
      rawAngle !== undefined && sensitivity < 1 ? 0.22 - 0.08 * fast : 0.52 - 0.24 * fast
    const gain = hasAnalogSteer ? 1 : 1 + (sensitivity - 1) * gainSlope * rolling
    const steering = clamp(demand * maxLock * gain + assist, -capLock, capLock)
    const reversing = demand * p.steer < 0
    const response = hasAnalogSteer
      ? clamp(16 + 10 * sensitivity, 20, 34)
      : demand
        ? 5.45 + 2.65 * sensitivity + (reversing ? 3 : 0) - 0.7 * fast
        : 12.5
    p.steer = ease(p.steer, steering, response + counter * 6)
    p.steerDeg = (p.steer * 180) / Math.PI
    p.baseLockDeg = (baseLock * 180) / Math.PI
    p.maxLockDeg = (maxLock * 180) / Math.PI
    p.wheelDeg = p.steerDeg * this.wheelRatio
    // Resolve longitudinal and lateral forces at each loaded contact patch.
    // The rear differential can redistribute torque up to the available grip.
    const engine = (((power / mass) * 3.6) / limit) * (0.91 + 0.28 * sin(Math.min(1, ratio) * Math.PI))
    const requested =
      p.damage.power * p.throttle * clutch * (p.reverse ? -4.3 : engine) * clamp((1 - ratio) * 45, 0, 1)
    const wheels = p.suspension.wheels,
      lock = Math.tan(p.steer)
    const rearLimit = ((wheels[2].grip + wheels[3].grip) * mu) / mass
    const thrust = clamp(requested, -rearLimit, rearLimit)
    const resistance =
      ((drag + p.damage.drag) * u * u) / mass +
      0.14 +
      (0.33 + speed * 0.018) * (1 - p.throttle) +
      (this.offroad ? 3 : 0)
    const tire = (slip, cap, stiffness) =>
      -cap * Math.tanh(stiffness * slip) * (1 - 0.16 * clamp((abs(slip) - 0.14) * 2, 0, 1))
    let ax = -Math.sign(u) * Math.min(speed / dt, resistance),
      ay = 0,
      yawTorque = 0,
      rearSlip = 0
    const brakeRequest = Math.min(
      Math.max(0, speed / dt - resistance),
      g * Math.min(0.99, p.pedal * 0.98 + p.hand * 0.37),
    )
    // Ideal Ackermann at parking/hairpin speeds; progressively reduced at F1 racing speeds.
    const ackermann = this.race ? clamp(1 - (speed - 12) / 38, 0.35, 1) : 1
    for (const w of wheels) {
      const front = !w.axle
      // Ackermann geometry: both front wheels follow their own turning radius.
      const steer =
        (front ? Math.atan(lock / Math.max(0.25, 1 - (ackermann * w.x * lock) / L)) : 0) + w.toe
      const vx = u - p.turn * w.x
      const slip = Math.atan((v - p.turn * w.z) / Math.max(abs(vx), 3.5)) - steer * clamp(vx / 3.5, -1, 1)
      const cap = (w.grip * mu) / mass
      const bias = p.hand > p.pedal ? 0.025 : this.race ? 0.575 : 0.62
      const braking = Math.min(cap, brakeRequest * (front ? bias : 1 - bias) * 0.5)
      const drive = front || !rearLimit ? 0 : (thrust * cap) / rearLimit
      // Combined-slip tire limit. A saturated patch shares its traction
      // between cornering and drive/braking instead of clipping one abruptly.
      let longitudinal = drive - Math.sign(u) * braking
      let lateral = tire(slip, cap, front ? 10.8 : 11.6) * (front ? 1 : 1 - 0.79 * p.hand)
      const total = hypot(longitudinal, lateral)
      if (total > cap) {
        longitudinal *= cap / total
        lateral *= cap / total
      }
      const fx = longitudinal * cos(steer) - lateral * sin(steer)
      const fy = lateral * cos(steer) + longitudinal * sin(steer)
      ax += fx
      ay += fy
      yawTorque += -w.z * fy - w.x * fx
      if (!front) rearSlip += abs(slip) * 0.5
      w.steer = steer
      const rolling = vx * cos(steer) + (v - p.turn * w.z) * sin(steer)
      if (w.load) w.omega = (rolling / (this.race ? 0.355 : 0.361)) * (front ? 1 : 1 - p.hand)
      else w.omega *= Math.exp(-dt * (0.15 + braking * 6))
      w.spin -= dt * w.omega
    }
    ax -= 9.81 * (p.grade || 0)
    const restoring = counter * (1 - p.hand) * beta * 3.1
    const damp = (this.race ? 1.82 : 1.46) - 0.82 * p.hand + counter * 2.3
    p.turn += dt * (yawTorque / (0.245 * L * L) - p.turn * damp + restoring)
    p.turn = clamp(p.turn, -2.7, 2.7)
    // Static contact patches resist small differences in drive torque at rest.
    if (speed === 0 && v === 0 && abs(p.turn) < 0.001) p.turn = 0
    const dYaw = p.turn * dt,
      forward = u + dt * ax,
      lateral = v + dt * ay
    // Rotate velocity into the new body frame without injecting energy during a slide.
    p.speed = cos(dYaw) * forward + sin(dYaw) * lateral
    p.side = cos(dYaw) * lateral - sin(dYaw) * forward
    if (speed < 4) {
      const k = (1 - speed / 4) * Math.min(dt * 24, 1)
      p.turn += ((u * Math.tan(p.steer)) / L - p.turn) * k
      p.side += (p.turn * wheels[2].z - p.side) * k
    }
    if (abs(p.speed) < 0.025 && gasCmd <= 0.01) p.speed = 0
    p.ax = ease(p.ax, ax, 10)
    p.ay = ease(p.ay, ay, 10)
    if (this.blocked > 0.4 && demand && p.throttle > 0.25) {
      const pivot = dt * p.steer * p.throttle * (p.reverse ? -1 : 1) * 1.64
      p.yaw += pivot
    }
    p.yaw += dYaw
    p.slip = rearSlip * Math.min(1, speed / 6)
    p.x += (sin(p.yaw) * p.speed + cos(p.yaw) * p.side) * dt
    p.z += (-cos(p.yaw) * p.speed + sin(p.yaw) * p.side) * dt
    this._nearCache = null
    this.travel += hypot(speed, v) * dt
    this.others(dt)
    this.stepPolice(dt)
    this.atWall = false
    this.boundaries()
    this.locate()
    this.blocked =
      p.throttle > 0.25 && hypot(p.speed, p.side) < (this.blocked > 0.4 ? 2.5 : 0.85)
        ? this.atWall
          ? this.blocked + dt
          : Math.max(0, this.blocked - dt * 0.07)
        : 0
    this.challenges?.tick(dt)
    if (this.impact > 1.2 && this.cooldown < 0) {
      this.cooldown = 0.19
      this.hit?.(this.impact, this.contact)
    }
  }
  // Real vehicle physics step for the ML-driven Smart Rival on circuits (same dynamics as player).
  stepSmartRival(c, dt, laneInfo, strength, comp, policyOverride = null) {
    const { mass, wheelbase: L, idle, red, caps, power, drag, grip } = this.spec
    const ease = (from, to, k) => from + (to - from) * -Math.expm1(-dt * k)
    const ref = this.road.nearest(c.x, c.z)
    c.trackOffset = ref.offset
    c.line = ref.offset
    const rbScale = comp * 2
    const rubber = 1 + clamp((this.p.progress - c.progress) / 600, -0.06 * rbScale, 0.08 * rbScale)
    const rawPace = clamp(strength * rubber * (0.93 + 0.12 * comp), 0.55, 1.22)
    // Like a real driver, ease cornering pace slightly if forced wide near the track edge
    // so the ML policy keeps all four tires on the asphalt instead of washing onto grass.
    const edgeEase = clamp(1 - Math.max(0, abs(ref.offset) - 6.2) * 0.14, 0.58, 1)
    const paceScale = clamp(rawPace * edgeEase, 0.55, 1.22)
    let trafficBrake = 0
    if (laneInfo.blocked && laneInfo.leadGap < 22) {
      const closing = Math.max(0, c.speed - laneInfo.leadSpeed)
      trafficBrake = clamp((22 - laneInfo.leadGap) / 16 + closing / 28, 0, 1)
    }
    const targetOffset =
      laneInfo.apexClear && laneInfo.apexLane !== undefined
        ? clamp(laneInfo.apexLane * (0.55 + 0.45 * comp), -5.4, 5.4)
        : laneInfo.lane
    extractRivalFeatures(this._mlFeatures, this, c, ref, targetOffset, paceScale, trafficBrake)
    const activeOverride = policyOverride || this._smartRivalOverride
    let ctrl = activeOverride
      ? activeOverride(this, c, ref, targetOffset, paceScale, trafficBrake, this._mlFeatures)
      : inferSmartRival(this._mlFeatures) ||
        expertRivalPolicy(this, c, ref, targetOffset, paceScale, trafficBrake)

    // Unstick & turnaround safeguard if pinned or spun backwards against a barrier after a hard ram.
    const headingErr = angle(ref.yaw - c.yaw)
    const wallSign = Math.sign(ref.offset) || 1
    const nearWall = abs(ref.offset) > 8.2
    const wrongWay = abs(headingErr) > 1.75
    const pinned = abs(c.speed) < 2.0 && (nearWall || wrongWay)
    if (pinned) {
      c.stuckTimer = (c.stuckTimer || 0) + dt
      c.deadlockTimer = (c.deadlockTimer || 0) + dt
    } else {
      c.stuckTimer = Math.max(0, (c.stuckTimer || 0) - dt * 2)
      c.deadlockTimer = Math.max(0, (c.deadlockTimer || 0) - dt * 1.5)
    }
    // Marshal recovery fallback only if truly deadlocked for >4.5 s despite unstick attempts.
    if (c.deadlockTimer > 4.5) {
      const safe = this.road.at(ref.s, clamp(ref.offset, -5, 5))
      Object.assign(c, safe, {
        speed: 8,
        side: 0,
        turn: 0,
        steer: 0,
        gear: 1,
        stuckTimer: 0,
        reverseTimer: 0,
        deadlockTimer: 0,
      })
      c.suspension?.reset()
      return
    }
    if (c.stuckTimer > 0.75) {
      c.reverseTimer = 1.05
      c.stuckTimer = 0
    }
    let reversing = false
    const noseIntoWall = sin(c.yaw - ref.yaw) * wallSign > -0.15
    if ((c.reverseTimer || 0) > 0) {
      c.reverseTimer = Math.max(0, c.reverseTimer - dt)
      reversing = true
      // Back away from the barrier: if nose faces the wall, turn wheels toward wall in reverse to swing nose inward.
      ctrl = { steer: noseIntoWall ? wallSign : -wallSign, gas: 0, brake: 0.78 }
    } else if (wrongWay && abs(c.speed) < 12) {
      if (abs(ref.offset) > 9.0 && noseIntoWall) {
        reversing = true
        ctrl = { steer: wallSign, gas: 0, brake: 0.78 }
      } else {
        // Turn inward away from the nearest barrier to complete a clean U-turn.
        const turnDir = abs(ref.offset) > 3.5 ? -wallSign * Math.sign(cos(c.yaw - ref.yaw) || -1) : Math.sign(headingErr) || 1
        ctrl = { steer: clamp(turnDir, -1, 1), gas: 0.45, brake: 0 }
      }
    }

    const u = c.speed,
      v = c.side || 0,
      speed = abs(u),
      kmh = speed * 3.6
    c.shift = Math.max(0, (c.shift || 0) - dt)
    if (!reversing) {
      if (kmh > caps[c.gear - 1] * 0.96 && c.gear < caps.length && !c.shift) {
        c.gear++
        c.shift = 0.065
      } else if (c.gear > 1 && kmh < caps[c.gear - 2] * 0.77 && !c.shift) {
        c.gear--
        c.shift = 0.065
      }
    }
    const throttleCap = paceScale < 0.98 ? clamp(0.35 + 0.65 * paceScale, 0.45, 1) : 1
    const gasCmd = reversing ? ctrl.brake : clamp(ctrl.gas * throttleCap, 0, 1)
    const brakeCmd = reversing ? 0 : clamp(ctrl.brake, 0, 1)
    c.throttle = ease(c.throttle || 0, gasCmd, gasCmd > 0.01 ? 13 : 26)
    c.pedal = ease(c.pedal || 0, brakeCmd, brakeCmd > 0.01 ? 19 : 30)
    c.braking = c.pedal > 0.07
    const limit = reversing ? 43 : caps[c.gear - 1],
      ratio = kmh / limit
    const clutch = c.shift ? 0 : 1
    c.rpm = ease(c.rpm || idle, Math.max(idle, c.throttle * red * 0.29, Math.min(1, ratio) * red), 13)

    const cleanDown = 0.00215 * speed ** 2
    const down = cleanDown * (c.damage?.aero ?? 1)
    // Sample track curb/off-road directly for the physics rival.
    const sus = c.suspension
    const ca = cos(c.yaw),
      sa = sin(c.yaw),
      da = c.yaw - ref.yaw
    for (const w of sus.wheels) {
      const off = ref.offset + w.x * cos(da) - w.mountZ * sin(da)
      w.curb = abs(off) > 8.92 && abs(off) < 9.77
      w.off = abs(off) >= 9.77
      w.terrain = w.curb ? 0.03 : w.off ? -0.025 : 0
    }
    sus.normalAccel = 0
    sus.integrate(dt, c.ax || 0, c.ay || 0, mass * down, 0)

    const gripBoost = clamp(0.92 + 0.14 * paceScale, 0.95, 1.14)
    const mu = grip * (1 - this.climate.wet * 0.115) * gripBoost
    const g = mu * (9.81 + down)
    const maxLock = Math.min(0.64, 0.52 / (1 + (speed * speed) / 260))
    const beta = Math.atan2(v, Math.max(speed, 4))
    const counter = clamp((abs(beta) - 0.055) * 4, 0, 1) * (u > 4 ? 1 : 0)
    const assist = clamp(beta * 0.74, -0.43, 0.43) * counter
    const steering = clamp(clamp(ctrl.steer, -1, 1) * maxLock + assist, -0.64, 0.64)
    c.steer = ease(c.steer || 0, steering, 22 + counter * 6)

    const powerScale = clamp(0.35 + 0.65 * paceScale, 0.45, 1.18)
    const engine =
      (((power * powerScale) / mass) * 3.6 / limit) * (0.91 + 0.28 * sin(Math.min(1, ratio) * Math.PI))
    const requested =
      (c.damage?.power ?? 1) * c.throttle * clutch * (reversing ? -4.3 : engine) * clamp((1 - ratio) * 45, 0, 1)
    const wheels = sus.wheels,
      lock = Math.tan(c.steer)
    const rearLimit = ((wheels[2].grip + wheels[3].grip) * mu) / mass
    const thrust = clamp(requested, -rearLimit, rearLimit)
    const resistance =
      ((drag + (c.damage?.drag || 0)) * u * u) / mass +
      0.14 +
      (0.33 + speed * 0.018) * (1 - c.throttle) +
      (c.offroad ? 3 : 0)
    const tire = (slip, cap, stiffness) =>
      -cap * Math.tanh(stiffness * slip) * (1 - 0.16 * clamp((abs(slip) - 0.14) * 2, 0, 1))
    let ax = -Math.sign(u) * Math.min(speed / dt, resistance),
      ay = 0,
      yawTorque = 0
    const brakeRequest = Math.min(Math.max(0, speed / dt - resistance), g * Math.min(0.99, c.pedal * 0.98))
    for (const w of wheels) {
      const front = !w.axle
      const steer = (front ? Math.atan(lock / Math.max(0.25, 1 - (w.x * lock) / L)) : 0) + w.toe
      const vx = u - c.turn * w.x
      const slip = Math.atan((v - c.turn * w.z) / Math.max(abs(vx), 3.5)) - steer * clamp(vx / 3.5, -1, 1)
      const cap = (w.grip * mu) / mass
      const braking = Math.min(cap, brakeRequest * (front ? 0.575 : 0.425) * 0.5)
      const drive = front || !rearLimit ? 0 : (thrust * cap) / rearLimit
      let longitudinal = drive - Math.sign(u) * braking
      let lateral = tire(slip, cap, front ? 10.8 : 11.6)
      const total = hypot(longitudinal, lateral)
      if (total > cap) {
        longitudinal *= cap / total
        lateral *= cap / total
      }
      const fx = longitudinal * cos(steer) - lateral * sin(steer)
      const fy = lateral * cos(steer) + longitudinal * sin(steer)
      ax += fx
      ay += fy
      yawTorque += -w.z * fy - w.x * fx
    }
    const restoring = counter * beta * 3.1
    const damp = 1.82 + counter * 2.3
    c.turn = clamp(c.turn + dt * (yawTorque / (0.245 * L * L) - c.turn * damp + restoring), -2.7, 2.7)
    const dYaw = c.turn * dt,
      forward = u + dt * ax,
      lateral = v + dt * ay
    c.speed = cos(dYaw) * forward + sin(dYaw) * lateral
    c.side = cos(dYaw) * lateral - sin(dYaw) * forward
    if (speed < 4) {
      const k = (1 - speed / 4) * Math.min(dt * 24, 1)
      c.turn += ((u * Math.tan(c.steer)) / L - c.turn) * k
      c.side += (c.turn * wheels[2].z - c.side) * k
    }
    if (abs(c.speed) < 0.025 && gasCmd <= 0.01) c.speed = 0
    c.ax = ease(c.ax || 0, ax, 10)
    c.ay = ease(c.ay || 0, ay, 10)
    c.yaw += dYaw
    c.x += (sin(c.yaw) * c.speed + cos(c.yaw) * c.side) * dt
    c.z += (-cos(c.yaw) * c.speed + sin(c.yaw) * c.side) * dt

    c.wallHit = false
    c.carHit = false
    // Oriented separation from rail rivals BEFORE wall clamping so separation never pushes past barriers
    // and never causes false lateral shoves during clean side-by-side overtakes (2.75 m lane width).
    const fx = sin(c.yaw),
      fz = -cos(c.yaw),
      rx = cos(c.yaw),
      rz = sin(c.yaw)
    for (let i = 0; i < this.cars.length; i++) {
      const o = this.cars[i]
      if (o === c || o.hidden) continue
      const dx = c.x - o.x,
        dz = c.z - o.z
      if (dx * dx + dz * dz >= 34) continue
      const along = dx * fx + dz * fz
      const across = dx * rx + dz * rz
      const penLong = 5.35 - abs(along)
      const penLat = 2.02 - abs(across)
      if (penLong > 0 && penLat > 0) {
        c.carHit = true
        if (penLat < penLong) {
          const sgn = across >= 0 ? 1 : -1
          c.x += rx * sgn * penLat * 0.6
          c.z += rz * sgn * penLat * 0.6
        } else {
          const sgn = along >= 0 ? 1 : -1
          c.x += fx * sgn * penLong * 0.6
          c.z += fz * sgn * penLong * 0.6
          if (along < 0 && c.speed > o.speed) c.speed = Math.max(o.speed * 0.94, c.speed - 6 * dt)
        }
      }
    }

    // Track boundary walls & progress tracking for the physics rival.
    const nextRef = this.road.nearest(c.x, c.z),
      len = this.road.length
    const delta = (angle(((nextRef.s - c.progress) * Math.PI * 2) / len) * len) / (Math.PI * 2)
    c.progress += delta
    c.trackOffset = nextRef.offset
    c.line = nextRef.offset
    c.offroad = abs(nextRef.offset) > 9.4
    const edge = 13.74 - 0.96 * abs(cos(c.yaw - nextRef.yaw)) - 2.66 * abs(sin(c.yaw - nextRef.yaw))
    if (abs(nextRef.offset) > edge) {
      c.wallHit = true
      const sign = -Math.sign(nextRef.offset)
      const nx = sign * cos(nextRef.yaw),
        nz = sign * sin(nextRef.yaw),
        depth = abs(nextRef.offset) - edge
      c.x += nx * depth
      c.z += nz * depth
      c.trackOffset = nextRef.offset + sign * depth
      c.line = c.trackOffset
      const f = nx * sin(c.yaw) - nz * cos(c.yaw),
        r = nx * cos(c.yaw) + nz * sin(c.yaw)
      const closing = -(c.speed * f + c.side * r)
      if (closing > 0) {
        const tangent = c.speed * r - c.side * f
        const slide = Math.sign(tangent) * Math.max(0, abs(tangent) - 0.29 * closing)
        c.speed = r * slide
        c.side = -f * slide
        c.turn *= clamp(1 - closing * 0.09, 0.2, 0.98)
      }
    }
    if (c.progress >= LAPS * len && !c.finish) c.finish = this.time
  }
  policeWall(cop, nx, nz, depth) {
    cop.x += nx * depth
    cop.z += nz * depth
    const f = nx * sin(cop.yaw) - nz * cos(cop.yaw),
      r = nx * cos(cop.yaw) + nz * sin(cop.yaw)
    const closing = -(cop.speed * f + cop.side * r)
    if (closing <= 0) return
    cop.wallHit = true
    cop.wallClosing = Math.max(cop.wallClosing || 0, closing)
    const tangent = cop.speed * r - cop.side * f
    const slide = Math.sign(tangent) * Math.max(0, abs(tangent) - 0.29 * closing)
    cop.speed = r * slide
    cop.side = -f * slide
    cop.turn *= clamp(1 - closing * 0.09, 0.2, 0.98)
  }
  stepPolice(dt, policyOverride = null) {
    if (this.race || !this.policeFleet.length) return
    const inChallenge = !!this.challenges?.run
    if (inChallenge && this.wanted.stars > 0) this.clearWanted()

    // Update hidden pursuit countdown, line-of-sight, and search-escape state machine.
    const chasingList = this.policeFleet.filter((c) => c.chasing && !inChallenge)
    if (this.wanted.stars > 0) {
      this.wanted.timer = Math.max(0, this.wanted.timer - dt)
      this.wanted.active = this.wanted.timer > 0
      if (this.wanted.timer <= 0) {
        this.clearWanted()
      } else if (chasingList.length > 0) {
        let anySight = false
        for (let i = 0; i < chasingList.length; i++) {
          const cop = chasingList[i]
          cop.hasSight = hasPoliceLineOfSight(this, cop, this.p.x, this.p.z)
          if (cop.hasSight) anySight = true
        }
        if (anySight) {
          this.wanted.sightLost = false
          this.wanted.searchPhase = 'chase'
          this.wanted.searchTimer = 0
          this.wanted.lastSeenX = this.p.x
          this.wanted.lastSeenZ = this.p.z
          this.wanted.lastSeenYaw = this.p.yaw
          this.wanted.lastSeenTime = this.time
          for (let i = 0; i < chasingList.length; i++) {
            chasingList[i].searchNodes = null
            chasingList[i].searchIdx = 0
          }
        } else {
          this.wanted.sightLost = true
          this.wanted.searchTimer += dt
          if (this.wanted.searchPhase !== 'search') {
            this.wanted.searchPhase = 'investigate'
            let reachedLast = this.wanted.searchTimer > 5.0
            if (!reachedLast) {
              for (let i = 0; i < chasingList.length; i++) {
                if (
                  hypot(chasingList[i].x - this.wanted.lastSeenX, chasingList[i].z - this.wanted.lastSeenZ) <
                  22
                ) {
                  reachedLast = true
                  break
                }
              }
            }
            if (reachedLast) this.wanted.searchPhase = 'search'
          }
          if (this.wanted.searchTimer >= (this.wanted.searchLimit || POLICE_SEARCH_SECONDS)) {
            this.clearWanted()
          }
        }
      }
    } else {
      this.wanted.active = false
    }

    // Hysteresis-stabilized road-aware role assignment (front blocker chosen by who can get ahead along the roads).
    const activeChasers = this.wanted.stars > 0 ? this.policeFleet.filter((c) => c.chasing && !inChallenge) : []
    if (activeChasers.length > 0) {
      this.wanted.roleSwitches = (this.wanted.roleSwitches || 0) + assignPoliceRoles(this, activeChasers, dt)
    }

    const { mass, wheelbase: L, idle, red, caps, power, drag, grip } = this.policeSpec
    const ease = (from, to, k) => from + (to - from) * -Math.expm1(-dt * k)

    for (let fi = 0; fi < this.policeFleet.length; fi++) {
      const cop = this.policeFleet[fi]
      cop.hidden = inChallenge
      cop.wallHit = false
      cop.wallClosing = 0
      cop.trafficHit = false
      if (cop.hidden) {
        cop.sirenMode = 'off'
        continue
      }
      cop.contact = Math.max(0, (cop.contact || 0) - dt)
      cop.dist = hypot(this.p.x - cop.x, this.p.z - cop.z)

      // Keep far patrolling 4-wheel real-physics cruisers at 60 Hz (max 1/60 s step) instead of 10 Hz
      // so tire & yaw Euler integration never oscillates on distant 90-degree corners (5 cars = <0.02 ms/frame).
      let stepDt = dt
      if (!cop.chasing && cop.dist > 280 && cop.contact <= 0) {
        cop.farDt = (cop.farDt || 0) + dt
        if (cop.farDt < 1 / 60 - 1e-6) continue
        stepDt = Math.min(cop.farDt, 1 / 60)
        cop.farDt = Math.max(0, cop.farDt - stepDt)
      } else if (cop.farDt) {
        stepDt = Math.min(dt + cop.farDt, 1 / 60)
        cop.farDt = 0
      }

      const plan = cop.chasing
        ? computePursuitPlan(this, cop, cop.roleIdx)
        : computePatrolPlan(this, cop)
      cop.dist = plan.distToPlayer
      cop.closingSpeed = plan.closingSpeed
      if (cop.chasing) {
        cop.lightsPhase += stepDt
        cop.sirenMode = plan.distToPlayer < 18 ? 'phaser' : plan.distToPlayer < 48 ? 'yelp' : 'wail'
      } else {
        cop.sirenMode = 'off'
      }

      let action
      if (policyOverride) {
        action = policyOverride(this, cop, plan)
      } else if (cop._useExpert) {
        action = expertPolicePolicy(this, cop, plan)
      } else {
        extractPoliceFeatures(this._policeFeatures, this, cop, plan)
        action = inferPolicePolicy(this._policeFeatures) || expertPolicePolicy(this, cop, plan)
      }

      // Orientation-aware wall-pin unsticking and J-turn recovery (ignore when boxing in a stopped player
      // or calmly yielding behind traffic on an open road during patrol).
      cop.reverseCooldown = Math.max(0, (cop.reverseCooldown || 0) - stepDt)
      const yieldingPatrol =
        !cop.chasing && plan.obsDist < 12 && plan.frontClear > 6.5 && abs(plan.headingErr) < 0.9
      const stuckNow = abs(cop.speed) < 2.2 && (!cop.chasing || plan.distToPlayer > 8.5) && cop.reverseTimer <= 0
      const stuckThreshold = yieldingPatrol ? 3.2 : 0.65
      cop.stuckTimer = stuckNow ? cop.stuckTimer + stepDt : Math.max(0, cop.stuckTimer - stepDt * 2.5)
      if (cop.stuckTimer > stuckThreshold && cop.reverseTimer <= 0 && cop.reverseCooldown <= 0) {
        cop.reverseTimer = 0.68
        cop.reverseCooldown = 2.0
        cop.stuckTimer = 0
        if (!cop.chasing) cop.roamP0 = null // re-sync forward street after backing off wall/deadlock
        cop.reverseSteer =
          plan.leftClear < 3.2
            ? -0.52
            : plan.rightClear < 3.2
              ? 0.52
              : -Math.sign(plan.headingErr || 1) * 0.72
      }
      let steerCmd = clamp(action.steer, -1, 1)
      let gasCmd = clamp(action.gas, 0, 1)
      let brakeCmd = clamp(action.brake, 0, 1)
      let reversing = false
      if (cop.reverseTimer > 0) {
        cop.reverseTimer = Math.max(0, cop.reverseTimer - stepDt)
        reversing = true
        gasCmd = 0.86
        brakeCmd = 0
        steerCmd = cop.reverseSteer || -0.6
      } else if (cop.chasing && abs(plan.headingErr) > 2.2 && cop.speed < 8 && cop.reverseCooldown <= 0) {
        cop.reverseTimer = 0.72
        cop.reverseCooldown = 2.2
        cop.reverseSteer = -Math.sign(plan.headingErr || 1) * 0.85
        reversing = true
        gasCmd = 0.84
        brakeCmd = 0
        steerCmd = cop.reverseSteer
      }

      // Real-world 4-wheel vehicle physics (weight transfer, Ackermann steering, combined-slip tires, gears).
      const u = cop.speed,
        v = cop.side,
        speed = abs(u),
        kmh = speed * 3.6
      cop.shift = Math.max(0, cop.shift - stepDt)
      if (!reversing) {
        if (kmh > caps[cop.gear - 1] * 0.95 && cop.gear < caps.length && !cop.shift) {
          cop.gear++
          cop.shift = 0.14
        } else if (cop.gear > 1 && kmh < caps[cop.gear - 2] * 0.76 && !cop.shift) {
          cop.gear--
          cop.shift = 0.14
        }
      }
      const easeStep = (from, to, k) => from + (to - from) * -Math.expm1(-stepDt * k)
      cop.throttle = easeStep(cop.throttle, gasCmd, gasCmd > 0.01 ? 14 : 26)
      cop.pedal = easeStep(cop.pedal, brakeCmd, brakeCmd > 0.01 ? 20 : 30)
      cop.braking = cop.pedal > 0.08
      const limit = reversing ? 34 : caps[cop.gear - 1],
        ratio = kmh / limit
      const clutch = cop.shift ? 0 : 1
      const rev = Math.max(idle, cop.throttle * red * 0.34, Math.min(1, ratio) * red)
      cop.rpm = easeStep(cop.rpm, rev, cop.shift ? 21 : 13)

      this.samplePoliceSuspension(cop)
      cop.suspension.integrate(stepDt, cop.ax, cop.ay, 0, 0)
      const mu = grip * (1 - (cop.tunnel ? 0 : this.climate.wet * 0.115))
      const g = mu * 9.81
      const maxLock = Math.min(0.6, 0.56 / (1 + (speed * speed) / 120))
      cop.steer = easeStep(cop.steer, clamp(steerCmd * maxLock, -0.6, 0.6), 20)

      const engine = (((power / mass) * 3.6) / limit) * (0.91 + 0.28 * sin(Math.min(1, ratio) * Math.PI))
      const requested = cop.throttle * clutch * (reversing ? -5.8 : engine) * clamp((1 - ratio) * 45, 0, 1)
      const wheels = cop.suspension.wheels,
        lock = Math.tan(cop.steer)
      const rearLimit = ((wheels[2].grip + wheels[3].grip) * mu) / mass
      const thrust = clamp(requested, -rearLimit, rearLimit)
      const resistance = (drag * u * u) / mass + 0.14 + (0.33 + speed * 0.018) * (1 - cop.throttle)
      const tire = (slip, cap, stiffness) =>
        -cap * Math.tanh(stiffness * slip) * (1 - 0.16 * clamp((abs(slip) - 0.14) * 2, 0, 1))
      let ax = -Math.sign(u) * Math.min(speed / stepDt, resistance),
        ay = 0,
        yawTorque = 0
      const brakeRequest = Math.min(Math.max(0, speed / stepDt - resistance), g * Math.min(0.99, cop.pedal * 0.98))
      for (const w of wheels) {
        const front = !w.axle
        const steer = front ? Math.atan(lock / Math.max(0.25, 1 - (w.x * lock) / L)) : 0
        const vx = u - cop.turn * w.x
        const slip = Math.atan((v - cop.turn * w.z) / Math.max(abs(vx), 3.5)) - steer * clamp(vx / 3.5, -1, 1)
        const cap = (w.grip * mu) / mass
        const braking = Math.min(cap, brakeRequest * (front ? 0.62 : 0.38) * 0.5)
        const drive = front || !rearLimit ? 0 : (thrust * cap) / rearLimit
        let longitudinal = drive - Math.sign(u) * braking
        let lateral = tire(slip, cap, front ? 10.8 : 11.6)
        const total = hypot(longitudinal, lateral)
        if (total > cap) {
          longitudinal *= cap / total
          lateral *= cap / total
        }
        const fx = longitudinal * cos(steer) - lateral * sin(steer)
        const fy = lateral * cos(steer) + longitudinal * sin(steer)
        ax += fx
        ay += fy
        yawTorque += -w.z * fy - w.x * fx
        w.steer = steer
        const rolling = vx * cos(steer) + (v - cop.turn * w.z) * sin(steer)
        if (w.load) w.omega = rolling / 0.355
        else w.omega *= Math.exp(-stepDt * (0.15 + braking * 6))
        w.spin -= stepDt * w.omega
      }
      ax -= 9.81 * (cop.grade || 0)
      cop.turn += stepDt * (yawTorque / (0.245 * L * L) - cop.turn * 1.58)
      cop.turn = clamp(cop.turn, -2.7, 2.7)
      const dYaw = cop.turn * stepDt,
        forward = u + stepDt * ax,
        lateral = v + stepDt * ay
      cop.speed = cos(dYaw) * forward + sin(dYaw) * lateral
      cop.side = cos(dYaw) * lateral - sin(dYaw) * forward
      if (speed < 4) {
        const k = (1 - speed / 4) * Math.min(stepDt * 24, 1)
        cop.turn += ((u * Math.tan(cop.steer)) / L - cop.turn) * k
        cop.side += (cop.turn * wheels[2].z - cop.side) * k
      }
      if (abs(cop.speed) < 0.025 && gasCmd <= 0.01) cop.speed = 0
      cop.ax = easeStep(cop.ax, ax, 10)
      cop.ay = easeStep(cop.ay, ay, 10)
      if (reversing && abs(cop.speed) < 5) cop.yaw += stepDt * cop.steer * -1.4
      cop.yaw += dYaw
      cop.x += (sin(cop.yaw) * cop.speed + cos(cop.yaw) * cop.side) * stepDt
      cop.z += (-cos(cop.yaw) * cop.speed + sin(cop.yaw) * cop.side) * stepDt

      // Police-to-police separation BEFORE wall clamping so multiple units surround cleanly without overlapping!
      const fx = sin(cop.yaw),
        fz = -cos(cop.yaw),
        rx = cos(cop.yaw),
        rz = sin(cop.yaw)
      for (let j = 0; j < this.policeFleet.length; j++) {
        if (j === fi) continue
        const o = this.policeFleet[j]
        if (o.hidden) continue
        const dx = cop.x - o.x,
          dz = cop.z - o.z
        if (dx * dx + dz * dz >= 30) continue
        const along = dx * fx + dz * fz
        const across = dx * rx + dz * rz
        const penLong = 4.9 - abs(along)
        const penLat = 2.05 - abs(across)
        if (penLong > 0 && penLat > 0) {
          if (penLat < penLong) {
            const sgn = across >= 0 ? 1 : -1
            cop.x += rx * sgn * penLat * 0.5
            cop.z += rz * sgn * penLat * 0.5
          } else {
            const sgn = along >= 0 ? 1 : -1
            cop.x += fx * sgn * penLong * 0.5
            cop.z += fz * sgn * penLong * 0.5
          }
        }
      }

      // Police-to-normal-traffic physical separation BEFORE wall clamping so police never phase inside civilian cars!
      for (let j = 0; j < this.cars.length; j++) {
        const o = this.cars[j]
        if (o.hidden || o.rival != null) continue
        const dx = cop.x - o.x,
          dz = cop.z - o.z
        if (dx * dx + dz * dz >= 30) continue
        const along = dx * fx + dz * fz
        const across = dx * rx + dz * rz
        const penLong = 4.85 - abs(along)
        const penLat = 2.02 - abs(across)
        if (penLong > 0 && penLat > 0) {
          cop.trafficHit = true
          if (penLat < penLong) {
            const sgn = across >= 0 ? 1 : -1
            const copShare = cop.chasing ? 0.72 : 0.8
            cop.x += rx * sgn * penLat * copShare
            cop.z += rz * sgn * penLat * copShare
            o.ox = clamp((o.ox || 0) - rx * sgn * penLat * (1 - copShare), -3.5, 3.5)
            o.oz = clamp((o.oz || 0) - rz * sgn * penLat * (1 - copShare), -3.5, 3.5)
            o.vx ??= 0
            o.vz ??= 0
            cop.side *= 0.65
          } else {
            const sgn = along >= 0 ? 1 : -1
            const copShare = cop.chasing ? 0.72 : 0.8
            cop.x += fx * sgn * penLong * copShare
            cop.z += fz * sgn * penLong * copShare
            o.ox = clamp((o.ox || 0) - fx * sgn * penLong * (1 - copShare), -3.5, 3.5)
            o.oz = clamp((o.oz || 0) - fz * sgn * penLong * (1 - copShare), -3.5, 3.5)
            o.vx ??= 0
            o.vz ??= 0
            o.contact = Math.max(o.contact || 0, 0.2)
            const oProj = Math.max(0, sin(o.yaw) * o.speed * fx - cos(o.yaw) * o.speed * fz)
            if (sgn < 0 && cop.speed > oProj) cop.speed = Math.max(oProj * 0.85, cop.speed - 3.8)
            if (sgn < 0 && abs(cop.speed) < 4) {
              const latSlide = across >= 0 ? 1 : -1
              cop.x += rx * latSlide * 0.14
              cop.z += rz * latSlide * 0.14
            }
          }
          cop.contact = Math.max(cop.contact || 0, 0.12)
        }
      }

      // Strict city/highway wall clamping so every cruiser stays strictly inside roads.
      for (const end of [-1.33, 0, 1.33]) {
        this.city.wall(cop.x + sin(cop.yaw) * end, cop.z - cos(cop.yaw) * end, (nx, nz, depth) =>
          this.policeWall(cop, nx, nz, depth),
        )
      }

      // Real physical momentum collision with player car.
      const cdx = cop.x - this.p.x,
        cdz = cop.z - this.p.z
      if (cdx * cdx + cdz * cdz < 5.8 * 5.8) {
        const preX = cop.x,
          preZ = cop.z
        this.collide(cop)
        if (cop.x !== preX || cop.z !== preZ) {
          for (const end of [-1.33, 0, 1.33]) {
            this.city.wall(cop.x + sin(cop.yaw) * end, cop.z - cos(cop.yaw) * end, (nx, nz, depth) =>
              this.policeWall(cop, nx, nz, depth),
            )
          }
        }
      }
      this.locatePolice(cop)
    }
  }
  // A static wall absorbs closing velocity. Only tangential velocity survives, less scrape friction.
  wall(nx, nz, depth) {
    const p = this.p
    p.x += nx * depth
    p.z += nz * depth
    const f = nx * sin(p.yaw) - nz * cos(p.yaw),
      r = nx * cos(p.yaw) + nz * sin(p.yaw)
    const closing = -(p.speed * f + p.side * r)
    if (closing <= 0) return
    const tangent = p.speed * r - p.side * f
    // A fixed minimum slide speed killed every 120 Hz launch impulse.
    // Keep static resistance proportional to the impulse at parking speeds.
    this.atWall = true
    const slide =
      Math.sign(tangent) * Math.max(0, abs(tangent) - 0.29 * closing - Math.min(0.012, closing * 0.08))
    p.speed = r * slide
    p.side = -f * slide
    p.turn *= clamp(1 - closing * 0.09, 0.13, 0.98)
    if (abs(slide) < Math.min(0.35, closing * 0.12)) {
      p.speed = p.side = 0
      // At a blocked bumper, allow steering under power to pivot the car.
      p.turn = 0
    } else if (abs(slide) > 0.35) p.scrape = clamp(abs(slide) / 24, 0, 1)
    this.recordHit(closing, nx, nz, tangent)
  }
  recordHit(amount, nx, nz, tangent, point, hitCar = null) {
    if (amount < 1.2) return
    const contact = impactAt(this.p, this.race, amount, nx, nz, tangent, point)
    // Debounce continuous contact, not unrelated hits or a stronger follow-up.
    if (
      !this.lastHit ||
      this.time - this.lastHit.time > 0.14 ||
      amount > this.lastHit.dv * 1.45 ||
      Math.hypot(this.lastHit.x - contact.x, this.lastHit.z - contact.z) > 1.05
    ) {
      this.lastHit = { ...contact, time: this.time }
      accumulate(this.p.damage, contact)
      this.p.suspension.kick(contact)
    }
    // Police chase ONLY in Free Roam (never F1 circuits, never during races/challenges)
    // and ONLY when the player hits OTHER CARS (never walls!).
    const isChasingCop = !!(hitCar && hitCar.police && hitCar.chasing)
    if (isChasingCop) this.wanted.lastRamTime = this.time
    if (
      hitCar &&
      !isChasingCop &&
      !this.race &&
      !this.challenges?.run &&
      !this.policeDisabled &&
      amount >= 2.0 &&
      this.time - this.wanted.lastHitTime > 0.75 &&
      this.time - this.wanted.lastRamTime > 2.0
    ) {
      this.wanted.lastHitTime = this.time
      this.wanted.hits++
      if (this.wanted.hits > POLICE_CRASH_THRESHOLD) {
        const nextStars = clamp(this.wanted.hits - POLICE_CRASH_THRESHOLD, 1, 5)
        const escalated = nextStars > this.wanted.stars
        this.wanted.stars = Math.max(this.wanted.stars, nextStars)
        this.wanted.timer = POLICE_PURSUIT_SECONDS
        this.wanted.active = true
        this.dispatchNearestPolice(this.wanted.stars)
        if (escalated) this.cue?.('police')
      }
    }
    if (amount <= this.impact) return
    this.impact = amount
    this.contact = contact
    if (amount > 5) {
      this.p.shock = clamp(amount * 0.013, 0.09, 0.5)
      this.p.throttle = 0
      this.p.reverseHold = 0
    }
  }
  // Oriented bounds yield one contact per pair, even when both axles overlap.
  collide(c) {
    const p = this.p,
      dx = p.x - c.x,
      dz = p.z - c.z
    const half = this.race ? 2.66 : 2.24,
      width = this.race ? 0.96 : 0.91
    const pf = [sin(p.yaw), -cos(p.yaw)],
      cf = [sin(c.yaw), -cos(c.yaw)]
    const extent = (x, z, f) => half * abs(x * f[0] + z * f[1]) + width * abs(z * f[0] - x * f[1])
    let depth = Infinity,
      nx,
      nz
    for (const [x, z] of [pf, cf, [-pf[1], pf[0]], [-cf[1], cf[0]]]) {
      const gap = dx * x + dz * z
      const overlap = extent(x, z, pf) + extent(x, z, cf) - abs(gap)
      if (overlap <= 0) return
      if (overlap < depth) {
        depth = overlap
        nx = gap < 0 ? -x : x
        nz = gap < 0 ? -z : z
      }
    }
    const smart = this.isSmartRival(c) || !!c.police
    if (c.police && c.chasing) this.wanted.lastRamTime = this.time
    const f = nx * pf[0] + nz * pf[1],
      r = nz * pf[0] - nx * pf[1],
      other = nx * cf[0] + nz * cf[1],
      otherR = nz * cf[0] - nx * cf[1]
    const cVelN = smart
      ? c.speed * other + (c.side || 0) * otherR
      : c.speed * other + (c.vx || 0) * nx + (c.vz || 0) * nz
    const closing = cVelN - p.speed * f - p.side * r
    const share = this.race ? 0.5 : 1450 / (this.spec.mass + 1450)
    p.x += nx * depth * share
    p.z += nz * depth * share
    c.x -= nx * depth * (1 - share)
    c.z -= nz * depth * (1 - share)
    if (!smart) {
      c.ox = (c.ox || 0) - nx * depth * (1 - share)
      c.oz = (c.oz || 0) - nz * depth * (1 - share)
      c.contact = 0.55
      c.vx ??= 0
      c.vz ??= 0
    } else {
      c.contact = 0.2
    }
    if (closing <= 0) return
    const impulse = share * closing
    p.speed += f * impulse
    p.side += r * impulse
    const lever = clamp((dx * pf[0] + dz * pf[1]) * r - (dz * pf[0] - dx * pf[1]) * f, -1.5, 1.5)
    p.turn = clamp(p.turn * 0.7 - lever * impulse * 0.038, -1.3, 1.3)
    const transferred = (1 - share) * closing
    const previous = c.speed
    if (smart) {
      if (this.isSmartRival(c)) c.carHit = true
      c.speed -= other * transferred
      c.side = (c.side || 0) - otherR * transferred
      c.turn = clamp((c.turn || 0) * 0.7 + lever * transferred * 0.038, -1.5, 1.5)
    } else {
      c.speed = Math.max(0, c.speed - other * transferred)
      c.vx = (c.vx || 0) - nx * transferred + (previous - c.speed) * cf[0]
      c.vz = (c.vz || 0) - nz * transferred + (previous - c.speed) * cf[1]
    }
    // Midpoint of the overlapping intervals on the tangent to the contact plane.
    const tx = -nz,
      tz = nx
    const center = -dx * tx - dz * tz
    const ep = extent(tx, tz, pf),
      ec = extent(tx, tz, cf)
    const along = 0.5 * (Math.max(-ep, center - ec) + Math.min(ep, center + ec))
    const normal = extent(nx, nz, pf)
    const cx = tx * along - nx * normal,
      cz = tz * along - nz * normal
    const point = { x: cz * pf[0] - cx * pf[1], z: -cx * pf[0] - cz * pf[1] }
    const tangent =
      (p.speed * pf[0] - p.side * pf[1] - previous * cf[0]) * tx +
      (p.speed * pf[1] + p.side * pf[0] - previous * cf[1]) * tz
    this.recordHit(impulse, nx, nz, tangent, point, c)
    if (transferred > 1.85 && (c.lastDent === undefined || this.time - c.lastDent > 0.16)) {
      c.lastDent = this.time
      c.damage ??= damageState()
      const ox = cx + dx,
        oz = cz + dz
      accumulate(
        c.damage,
        impactAt(c, this.race, transferred, -nx, -nz, tangent, {
          x: oz * cf[0] - ox * cf[1],
          z: -ox * cf[0] - oz * cf[1],
        }),
      )
    }
  }
  locate() {
    const p = this.p,
      city = this.city
    const surf = city?.surfaceAt(p.x, p.z)
    this.mile = surf?.mile || null
    this.roadBase = surf?.base || null
    this.tunnel = !!surf?.tunnel
    roadPose(p, p, this.race, this.roadBase)
  }
  boundaries() {
    const p = this.p
    if (this.race) {
      const { s, offset, yaw } = this.trackNearest(p.x, p.z),
        len = this.road.length
      const delta = (angle(((s - p.progress) * Math.PI * 2) / len) * len) / (Math.PI * 2)
      p.progress += delta
      this.offroad = abs(offset) > 9.4
      this.wrong = cos(yaw - p.yaw) < -0.25 && p.speed > 4
      const edge = 13.74 - 0.96 * abs(cos(p.yaw - yaw)) - 2.66 * abs(sin(p.yaw - yaw))
      if (abs(offset) > edge) {
        const sign = -Math.sign(offset)
        this.wall(sign * cos(yaw), sign * sin(yaw), abs(offset) - edge)
      }
      if (p.progress >= len * LAPS) this.finished = true
      else if (this.timeLimit != null && this.time >= this.timeLimit) {
        this.timedOut = true
        this.finished = true
        this.cue?.('finish')
      }
    } else {
      for (const end of [-1.33, 0, 1.33])
        this.city.wall(p.x + sin(p.yaw) * end, p.z - cos(p.yaw) * end, (x, z, d) => this.wall(x, z, d))
    }
  }
  others(dt) {
    const p = this.p
    const offset = this.race ? this.trackNearest(p.x, p.z).offset : 0
    const strength = clamp(this.rivalStrength / 100, 0.5, 1.25)
    const comp = clamp(this.rivalComp / 100, 0, 1)
    const rbScale = comp * 2
    const pVx = sin(p.yaw) * p.speed + cos(p.yaw) * p.side
    const pVz = -cos(p.yaw) * p.speed + sin(p.yaw) * p.side

    for (const c of this.cars) {
      if (c.hidden) continue
      const incomingSpeed = c.speed
      c.contact = Math.max(0, (c.contact || 0) - dt)
      const smart = this.isSmartRival(c)
      if (this.race) {
        if (c.ml && c._mlActive !== smart) {
          c._mlActive = smart
          if (smart) {
            const kmh = abs(c.speed) * 3.6
            let g = 1
            while (g < this.spec.caps.length && kmh > this.spec.caps[g - 1] * 0.92) g++
            c.gear = g
            c.side = c.turn = c.steer = c.ox = c.oz = c.vx = c.vz = 0
            c.stuckTimer = c.reverseTimer = c.deadlockTimer = 0
            c.trackOffset = c.line ?? c.lane
            c.suspension?.reset()
          } else {
            c.side = c.turn = c.steer = 0
            c.line = clamp(c.trackOffset ?? c.line ?? c.lane, -6.8, 6.8)
          }
        }
        c.laneHold = Math.max(0, (c.laneHold || 0) - dt)
        const curLine = smart ? (c.trackOffset ?? c.line ?? c.lane) : (c.line ?? c.lane)
        const laneInfo = pickCircuitLane(this, c, curLine, comp, offset)
        if (smart) {
          this.stepSmartRival(c, dt, laneInfo, strength, comp)
        } else {
          const effSkill = clamp(c.skill * strength, 0.45, 1.12)
          const rubber = 1 + clamp((p.progress - c.progress) / 600, -0.06 * rbScale, 0.08 * rbScale)
          let target = 82 * effSkill * rubber
          const cornerFactor = 15 + 3.2 * (comp - 0.5)
          for (let d = 0; d <= 135; d += 15) {
            const k =
              abs(angle(this.road.at(c.progress + d + 10).yaw - this.road.at(c.progress + d - 10).yaw)) / 20
            target = Math.min(
              target,
              Math.sqrt((cornerFactor / (k + 0.0005)) * effSkill * effSkill + (28 + 4 * comp) * d),
            )
          }
          target *= 1 - 0.09 * this.climate.wet
          if (laneInfo.blocked) {
            const bumper = Math.max(0.5, laneInfo.leadGap - 5.4)
            if (bumper < 14) {
              target = Math.min(target, Math.max(0, laneInfo.leadSpeed - Math.max(0, 10 - bumper) * 1.4))
            }
          }
          const laneRate = (5.5 + 3.0 * comp) * dt
          c.line = clamp(curLine + clamp(laneInfo.lane - curLine, -laneRate, laneRate), -6.8, 6.8)
          if (c.contact) target = 0
          const maxAccel = Math.min(10 * strength, (570 * strength) / Math.max(c.speed, 1))
          c.speed = Math.max(0, c.speed + clamp(target - c.speed, -20 * dt, maxAccel * dt))
          c.progress += c.speed * dt
          Object.assign(c, this.road.at(c.progress, c.line))
          if (c.progress >= LAPS * this.road.length && !c.finish) c.finish = this.time
          c.braking = incomingSpeed - c.speed > dt * 1.5 || c.contact > 0
        }
      } else if (c.rival != null) {
        rivalTick(this, c, dt)
        c.braking = incomingSpeed - c.speed > dt * 1.5 || c.contact > 0
      } else {
        // Throttle distant roaming traffic (>250 m from player) to 10 Hz when clear of collisions.
        const distSq = (c.x - p.x) ** 2 + (c.z - p.z) ** 2
        let stepDt = dt
        if (distSq > 250 * 250 && c.contact <= 0 && !c.ox && !c.oz) {
          c.farDt = (c.farDt || 0) + dt
          if (c.farDt < 0.1 - 1e-6) continue
          stepDt = Math.min(c.farDt, 0.1)
          c.farDt = Math.max(0, c.farDt - stepDt)
        } else if (c.farDt) {
          stepDt = Math.min(dt + c.farDt, 0.1)
          c.farDt = 0
        }
        const x = sin(c.yaw),
          z = -cos(c.yaw)
        let minGap = Infinity,
          leadDv = 0
        const check = (other, isPlayer) => {
          const dx = other.x - c.x,
            dz = other.z - c.z
          if (abs(dx) > 48 || abs(dz) > 48) return
          const ahead = dx * x + dz * z
          if (ahead > 0 && abs(dx * z - dz * x) < 2.12) {
            const bumperGap = ahead - TRAFFIC_CAR_LENGTH
            if (bumperGap < minGap) {
              minGap = bumperGap
              const ovx = isPlayer ? pVx : sin(other.yaw) * other.speed
              const ovz = isPlayer ? pVz : -cos(other.yaw) * other.speed
              const leadProj = ovx * x + ovz * z
              leadDv = c.speed - leadProj
            }
          }
        }
        check(p, true)
        if (c.country) {
          for (const other of c.laneTraffic) if (other !== c) check(other, false)
        } else {
          for (const other of this.cars)
            if (other !== c && !other.hidden && !other.country) check(other, false)
        }
        for (let pi = 0; pi < this.policeFleet.length; pi++) {
          const cop = this.policeFleet[pi]
          if (!cop.hidden) check(cop, false)
        }
        if (c.contact > 0) {
          c.speed = Math.max(0, c.speed - 9 * stepDt)
        } else {
          const acc = idmAccel(c.speed, c.cruise, minGap, leadDv)
          c.speed = Math.max(0, c.speed + acc * stepDt)
        }
        c.follow(c, stepDt)
        c.braking = incomingSpeed - c.speed > stepDt * 1.5 || c.contact > 0
      }
      if (!smart && c.ox !== undefined) {
        const recovery = c.contact ? 1 : Math.exp(-dt * 1.5)
        c.ox = clamp((c.ox + c.vx * dt) * recovery, -4, 4)
        c.oz = clamp((c.oz + c.vz * dt) * recovery, -4, 4)
        c.vx *= Math.exp(-dt * 6)
        c.vz *= Math.exp(-dt * 6)
        if (!c.contact && abs(c.ox) < 1e-4 && abs(c.oz) < 1e-4 && abs(c.vx) < 1e-4 && abs(c.vz) < 1e-4) {
          c.ox = c.oz = c.vx = c.vz = 0
        }
        c.x += c.ox
        c.z += c.oz
      }
      const cdx = c.x - p.x,
        cdz = c.z - p.z
      if (cdx * cdx + cdz * cdz < 5.8 * 5.8) this.collide(c)
    }
  }
  get timeRemaining() {
    return this.timeLimit != null ? Math.max(0, this.timeLimit - this.time) : null
  }
  get position() {
    return 1 + this.cars.filter((c) => c.progress > this.p.progress).length
  }
}
