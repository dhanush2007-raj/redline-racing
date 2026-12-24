import { countryTraffic, rivalTick } from './routes.js'
import { Challenges } from './challenges.js'
import { Climate } from './climate.js'
import { City } from './city.js'
import { Suspension } from './chassis.js'
import { damageState, impactAt, accumulate } from './damage.js'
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
export const DEFAULT_SENSITIVITY = 65
export function random(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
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
  const points = Array.from({ length: count }, (_, i) => {
    const { x, z } = curve.getPointAt(i / count),
      d = curve.getTangentAt(i / count)
    return { x, z, yaw: atan2(d.x, -d.z), s: i * ds }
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
    this.cooldown = 0
    this.cars = []
    this.impact = 0
    this.p = {
      suspension: new Suspension(this.spec, this.race),
      damage: damageState(),
      speed: 0,
      side: 0,
      turn: 0,
      steer: 0,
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
        this.cars.push({
          ...this.road.at(progress, lane),
          progress,
          lane,
          speed: 0,
          skill: 0.87 - i * 0.055,
        })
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
        const a = Math.floor(rand() * 6),
          b = Math.floor(rand() * 6),
          dir = i % 2 ? 1 : -1
        const w = 1 + Math.floor(rand() * (6 - a)),
          h = 1 + Math.floor(rand() * (6 - b))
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
    }
  }
  reset() {
    this.challenges?.reset()
    let p = this.p
    if (this.race) Object.assign(p, this.road.at(p.progress))
    else Object.assign(p, this.city.recover(p))
    p.speed = p.turn = p.side = p.steer = p.shift = p.slip = 0
    p.gear = 1
    p.suspension.reset()
    p.damage = damageState()
    this.blocked = 0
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
  }
  gear(delta) {
    const { p, spec } = this,
      n = p.gear + delta
    if (!p.shift && n >= 1 && n <= spec.caps.length && p.speed * 3.6 < spec.caps[n - 1] * 1.03) {
      p.gear = n
      p.shift = this.race ? 0.065 : 0.19
    }
  }
  // Tire forces are expressed as acceleration at the centre of mass.
  tick(dt, input, settings) {
    if (this.finished) return
    this.climate.tick(dt, settings)
    const p = this.p,
      { mass, wheelbase: L, idle, red, caps, power, drag, grip } = this.spec
    const ease = (from, to, k) => from + (to - from) * -Math.expm1(-dt * k)
    if (this.countdown > 0) {
      this.countdown = Math.max(0, this.countdown - dt)
      p.rpm = ease(p.rpm, input.gas ? red * 0.48 : idle, 9)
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
    if (settings.trans === 'auto' && !p.reverse) {
      if (kmh > caps[p.gear - 1] * 0.96) this.gear(1)
      else if (p.gear > 1 && kmh < caps[p.gear - 2] * 0.77) this.gear(-1)
    }
    // Reverse is selected deliberately, never just because an impact pushed us backwards.
    p.reverseHold = input.brake && !input.gas && u < 0.18 && !p.shock ? p.reverseHold + dt : 0
    p.reverse = p.reverseHold > 0.24
    const braking = (input.brake && !p.reverse) || (input.gas && u < -0.3)
    const throttle = ((input.gas && u >= -0.3 && !braking) || p.reverse) && !p.shock
    p.throttle = ease(p.throttle, +!!throttle, throttle ? 13 : 26)
    p.pedal = ease(p.pedal, +!!braking, braking ? 19 : 30)
    p.hand = ease(p.hand, +!!input.hand, input.hand ? 16 : 5.7)
    p.braking = p.pedal > 0.07 || p.hand > 0.15
    const limit = p.reverse ? 43 : caps[p.gear - 1],
      ratio = kmh / limit
    const clutch = p.shift ? 0 : clamp(1 - p.hand * 1.5, 0, 1)
    const rev = Math.max(idle, p.throttle * red * (0.29 + 0.6 * p.hand), Math.min(1, ratio) * red)
    p.rpm = ease(p.rpm, rev, p.shift ? 21 : 13)
    this.locate()
    const cleanDown = this.race ? 0.00215 * speed ** 2 : 0,
      down = cleanDown * p.damage.aero
    p.suspension.sample(this)
    p.suspension.integrate(dt, p.ax, p.ay, mass * down, mass * cleanDown * L * p.damage.aeroBalance)
    const mu =
      grip * (1 - (this.tunnel ? 0 : this.climate.wet * 0.115)) * (this.track.id === 'tokyo' ? 0.94 : 1)
    const g = mu * (9.81 + down)
    const demand = +!!input.right - +!!input.left,
      sensitivity = clamp((settings.sens ?? DEFAULT_SENSITIVITY) / 50, 0.4, 2)
    const beta = Math.atan2(v, Math.max(speed, 4))
    // Filter digital directions, but allow a faster change of lock when catching a slide.
    const maxLock = Math.min(0.64, (this.race ? 0.52 : 0.58) / (1 + speed ** 2 / (this.race ? 158 : 96)))
    const counter = clamp((abs(beta) - 0.055) * 4, 0, 1) * (u > 4 ? 1 : 0)
    const assist = clamp(beta * 0.74, -0.43, 0.43) * counter * (1 - p.hand * 0.76)
    // Keep short taps usable at speed. A reversal crosses centre sooner
    // without jumping directly from full left lock to full right lock.
    const fast = clamp((speed - 22) / 32, 0, 1)
    // Preserve the parking turning circle and ramp in the extra lock as the car pulls away.
    const rolling = clamp((speed - 3) / 7, 0, 1)
    const gain = 1 + (sensitivity - 1) * (0.52 - 0.24 * fast) * rolling
    const steering = clamp(demand * maxLock * gain + assist, -0.64, 0.64)
    const reversing = demand * p.steer < 0
    const response = demand ? 5.45 + 2.65 * sensitivity + (reversing ? 3 : 0) - 0.7 * fast : 12.5
    p.steer = ease(p.steer, steering, response + counter * 6)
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
    for (const w of wheels) {
      const front = !w.axle
      // Ackermann geometry: both front wheels follow their own turning radius.
      const steer = (front ? Math.atan(lock / (1 - (w.x * lock) / L)) : 0) + w.toe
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
    if (abs(p.speed) < 0.025 && !throttle) p.speed = 0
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
    this.travel += hypot(speed, v) * dt
    this.others(dt)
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
  recordHit(amount, nx, nz, tangent, point) {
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
    const f = nx * pf[0] + nz * pf[1],
      r = nz * pf[0] - nx * pf[1],
      other = nx * cf[0] + nz * cf[1]
    const closing = c.speed * other + (c.vx || 0) * nx + (c.vz || 0) * nz - p.speed * f - p.side * r
    const share = this.race ? 0.5 : 1450 / (this.spec.mass + 1450)
    p.x += nx * depth * share
    p.z += nz * depth * share
    c.ox = (c.ox || 0) - nx * depth * (1 - share)
    c.oz = (c.oz || 0) - nz * depth * (1 - share)
    c.x -= nx * depth * (1 - share)
    c.z -= nz * depth * (1 - share)
    c.contact = 0.55
    c.vx ??= 0
    c.vz ??= 0
    if (closing <= 0) return
    const impulse = share * closing
    p.speed += f * impulse
    p.side += r * impulse
    const lever = clamp((dx * pf[0] + dz * pf[1]) * r - (dz * pf[0] - dx * pf[1]) * f, -1.5, 1.5)
    p.turn = clamp(p.turn * 0.7 - lever * impulse * 0.038, -1.3, 1.3)
    const transferred = (1 - share) * closing
    const previous = c.speed
    c.speed = Math.max(0, c.speed - other * transferred)
    c.vx = (c.vx || 0) - nx * transferred + (previous - c.speed) * cf[0]
    c.vz = (c.vz || 0) - nz * transferred + (previous - c.speed) * cf[1]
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
    this.recordHit(impulse, nx, nz, tangent, point)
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
    if (!this.city) return
    const p = this.p,
      r = this.city.region
    this.mile = this.city.outside(p.x, p.z) ? r.nearest(p.x, p.z) : null
    p.y = this.mile?.y || 0
    p.grade = this.mile ? this.mile.grade * cos(p.yaw - this.mile.yaw) : 0
    p.bank = this.mile
      ? -Math.atan((this.mile.grade * sin(p.yaw - this.mile.yaw)) / hypot(1, p.grade))
      : 0
    this.tunnel = !!this.mile && r.tunnel(this.mile.s)
  }
  boundaries() {
    const p = this.p
    if (this.race) {
      const { s, offset, yaw } = this.road.nearest(p.x, p.z),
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
    } else {
      for (const end of [-1.33, 0, 1.33])
        this.city.wall(p.x + sin(p.yaw) * end, p.z - cos(p.yaw) * end, (x, z, d) => this.wall(x, z, d))
    }
  }
  others(dt) {
    const p = this.p
    const offset = this.race ? this.road.nearest(p.x, p.z).offset : 0
    for (const c of this.cars) {
      if (c.hidden) continue
      const incomingSpeed = c.speed
      c.contact = Math.max(0, (c.contact || 0) - dt)
      if (this.race) {
        let target = 82 * c.skill
        for (let d = 0; d <= 135; d += 15) {
          const k =
            abs(angle(this.road.at(c.progress + d + 10).yaw - this.road.at(c.progress + d - 10).yaw)) / 20
          target = Math.min(target, Math.sqrt((15 / (k + 0.0005)) * c.skill * c.skill + 28 * d))
        }
        const gap = p.progress - c.progress
        const avoid = gap > 0 && gap < 30 && hypot(c.x - p.x, c.z - p.z) < 30
        const lane = avoid && abs(offset - c.lane) < 2.8 ? (offset < 0 ? 3.7 : -3.7) : c.lane
        c.line = (c.line ?? c.lane) + clamp(lane - (c.line ?? c.lane), -6 * dt, 6 * dt)
        if (c.contact) target = 0
        c.speed += clamp(target - c.speed, -20 * dt, Math.min(10, 570 / Math.max(c.speed, 1)) * dt)
        c.progress += c.speed * dt
        Object.assign(c, this.road.at(c.progress, c.line + 0.67 * sin(c.progress * 0.022)))
        if (c.progress >= LAPS * this.road.length && !c.finish) c.finish = this.time
      } else if (c.rival != null) rivalTick(this, c, dt)
      else {
        const x = sin(c.yaw),
          z = -cos(c.yaw)
        let target = c.cruise
        const check = (other) => {
          const dx = other.x - c.x,
            dz = other.z - c.z
          if (abs(dx) > 28 || abs(dz) > 28) return
          const ahead = dx * x + dz * z
          if (ahead > 0 && abs(dx * z - dz * x) < 2.12)
            target = Math.min(target, Math.max(0, (ahead - 5) * 0.93))
        }
        check(p)
        if (c.country) {
          for (const other of c.laneTraffic) if (other !== c) check(other)
        } else
          for (const other of this.cars) if (other !== c && !other.hidden && !other.country) check(other)
        if (c.contact) target = 0
        c.speed += clamp(target - c.speed, -9 * dt, 3 * dt)
        c.follow(c, dt)
      }
      c.braking = incomingSpeed - c.speed > dt * 1.5 || c.contact > 0
      if (c.ox !== undefined) {
        const recovery = c.contact ? 1 : Math.exp(-dt * 1.5)
        c.ox = clamp((c.ox + c.vx * dt) * recovery, -4, 4)
        c.oz = clamp((c.oz + c.vz * dt) * recovery, -4, 4)
        c.vx *= Math.exp(-dt * 6)
        c.vz *= Math.exp(-dt * 6)
        c.x += c.ox
        c.z += c.oz
      }
      if (hypot(c.x - p.x, c.z - p.z) < 5.8) this.collide(c)
    }
  }
  get position() {
    return 1 + this.cars.filter((c) => c.progress > this.p.progress).length
  }
}
