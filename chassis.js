import { elevation } from './elevation.js'
import { roadHeight } from './surface.js'

// SI units. Car-local X points right and Z points aft. All vertical positions
// are displacements from the static, loaded ride height.
const clamp = (x, a, b) => Math.max(a, Math.min(b, x))
const { sin, cos, abs, max, min } = Math
const G = 9.81
const tuning = [
  {
    unsprung: 42,
    spring: [35500, 32200],
    compression: 2600,
    rebound: 3850,
    bar: [12300, 9400],
    travel: 0.084,
    droop: 0.098,
    tire: 232000,
    tireDamping: 790,
    cg: 0.49,
    rollArm: 0.35,
    pitchRadius: 1.23,
    rollRadius: 0.68,
  },
  {
    unsprung: 23,
    spring: [152000, 176000],
    compression: 4170,
    rebound: 6070,
    bar: [47200, 38500],
    travel: 0.033,
    droop: 0.041,
    tire: 331000,
    tireDamping: 960,
    cg: 0.272,
    rollArm: 0.218,
    pitchRadius: 1.44,
    rollRadius: 0.65,
  },
]
export function streetSeam(distance, step) {
  const d = abs(abs(distance - Math.round(distance / step) * step) - 10.4)
  return max(0, 1 - d / 0.32)
}
export function circuitSurface(offset, s, ds) {
  const d = abs(offset)
  if (d < 8.92) return 0
  if (d < 9.77) {
    const edge = clamp(min(d - 8.92, 9.77 - d) * 6, 0, 1)
    return edge * (0.039 + 0.006 * cos((s * 2 * Math.PI) / ds))
  }
  return -0.034 * min(1, (d - 9.77) * 4) + 0.006 * sin(s * 3.7 + offset)
}
export class Suspension {
  constructor(spec, race) {
    this.race = race
    this.setup = tuning[+race]
    this.mass = spec.mass
    this.sprung = spec.mass - 4 * this.setup.unsprung
    // Body meshes are centered geometrically. Force moments use distances
    // from the mass center, while terrain and impacts use the rig coordinates.
    this.wheels = []
    for (const axle of [0, 1])
      for (const side of [-1, 1]) {
        const front = race ? 0.45 : 0.515,
          fraction = axle ? 1 - front : front
        this.wheels.push({
          axle,
          side,
          x: side * (race ? 0.788 : 0.793),
          z: spec.wheelbase * (axle ? front : front - 1),
          mountZ: race ? (axle ? 1.7 : -1.7) : axle ? 1.242 : -1.303,
          staticLoad: (spec.mass * G * fraction) / 2,
        })
      }
    this.reset()
  }
  reset() {
    this.normalAccel = 0
    this.motion = { lift: 0, pitch: 0, roll: 0 }
    this.heave = this.pitch = this.roll = this.vy = this.pitchRate = this.rollRate = this.roughness = 0
    for (const w of this.wheels)
      Object.assign(w, {
        height: 0,
        baseline: 0,
        bump: 0,
        velocity: 0,
        load: w.staticLoad,
        compression: 0,
        terrain: 0,
        road: 0,
        off: false,
        curb: false,
        damage: 0,
        toe: 0,
        grip: w.staticLoad,
        spin: 0,
        omega: 0,
        steer: 0,
      })
  }
  // Sample at the contact patches. Track offsets come from the centreline normal
  // and tangent at the car, avoiding four full curve searches per step.
  sample(sim) {
    sim.locate()
    const p = sim.p,
      c = cos(p.yaw),
      s = sin(p.yaw)
    // In the local frame of the road the body gets lighter at a crest
    // and heavier in a depression. Account for the wheels' inertia too.
    this.normalAccel = clamp(p.normalAccel || 0, -0.88 * G, 1.2 * G)
    const ref = sim.race ? (sim.trackNearest ? sim.trackNearest(p.x, p.z) : sim.road.nearest(p.x, p.z)) : null
    const a = ref ? p.yaw - ref.yaw : 0
    for (const w of this.wheels) {
      const x = p.x + c * w.x - s * w.mountZ,
        z = p.z + s * w.x + c * w.mountZ
      const rough = roadHeight(x, z, this.race)
      if (ref) {
        const offset = ref.offset + w.x * cos(a) - w.mountZ * sin(a)
        const dist = ref.s - w.x * sin(a) - w.mountZ * cos(a)
        w.curb = abs(offset) > 8.92 && abs(offset) < 9.77
        w.off = abs(offset) >= 9.77
        w.terrain = circuitSurface(offset, dist, sim.road.ds) + rough
      } else if (sim.roadBase) {
        const s = sim.roadBase.s - w.mountZ * cos(p.yaw - sim.roadBase.yaw) - w.x * sin(p.yaw - sim.roadBase.yaw)
        const joints = sim.tunnel ? Math.exp(-Math.pow(Math.sin((s * Math.PI) / 15) * 31, 2)) * 0.006 : 0
        w.terrain = rough * 0.76 + joints
      } else {
        const { x: u, z: v } = sim.city.local(x, z)
        const dx = abs(u - Math.round(u / sim.stepX) * sim.stepX),
          dz = abs(v - Math.round(v / sim.stepZ) * sim.stepZ)
        const seam = max(dx < 9.9 ? streetSeam(v, sim.stepZ) : 0, dz < 9.9 ? streetSeam(u, sim.stepX) : 0)
        w.terrain = rough + 0.011 * seam
      }
      // Only the departure from the tangent belongs in wheel travel.
      // The position and rotation of the entire rig already follow it.
      w.terrain += elevation(x, z, this.race) - p.rise - (x - p.x) * p.waveX - (z - p.z) * p.waveZ
    }
  }
  // A 7 DOF vertical model: sprung heave/pitch/roll and four unsprung masses.
  // Spring and tyre forces below are increments about the preloaded equilibrium.
  integrate(dt, ax, ay, downforce, aeroMoment = 0) {
    const cfg = this.setup,
      body = this.sprung,
      ws = this.wheels
    const sub = Math.ceil(dt * 480),
      h = dt / sub
    let impulse = 0
    for (let j = 0; j < sub; j++) {
      let lift = -downforce - body * this.normalAccel,
        pitch = body * ax * cfg.cg + aeroMoment,
        roll = body * ay * cfg.rollArm
      for (const w of ws) {
        w.compression = w.height - (this.heave - this.pitch * w.z + this.roll * w.x)
        w.rate = w.velocity - (this.vy - this.pitchRate * w.z + this.rollRate * w.x)
      }
      for (let i = 0; i < 4; i++) {
        const w = ws[i],
          d = w.damage
        const k = cfg.spring[w.axle]
        const bump = max(0, w.compression - cfg.travel),
          top = min(0, w.compression + cfg.droop)
        const damping = (w.rate > 0 ? cfg.compression : cfg.rebound) * (1 - 0.55 * d)
        const spring =
          k * (w.compression - 0.017 * d) * (1 - 0.21 * d) +
          damping * w.rate +
          cfg.bar[w.axle] * (w.compression - ws[i ^ 1].compression) +
          k * (bump * 8 + top * 5)
        lift += spring
        pitch -= w.z * spring
        roll += w.x * spring
        // A rolling tyre filters sharp steps over its footprint. It can push but never pull.
        const speed = (w.terrain - w.road) / 0.007
        w.road += h * speed
        const normal = max(
          0,
          w.staticLoad + cfg.tire * (w.road - w.height) + cfg.tireDamping * (speed - w.velocity),
        )
        w.velocity += h * ((normal - w.staticLoad - spring) / cfg.unsprung - this.normalAccel)
        w.height += w.velocity * h
        w.load = normal
        impulse += abs(w.rate) * h
      }
      this.vy += (h * lift) / body
      this.pitchRate += (h * pitch) / (body * cfg.pitchRadius ** 2)
      this.rollRate += (h * roll) / (body * cfg.rollRadius ** 2)
      this.heave += this.vy * h
      this.pitch += this.pitchRate * h
      this.roll += this.rollRate * h
    }
    this.roughness += (min(1, impulse / (4 * dt)) - this.roughness) * min(1, dt * 16)
    // Follow the suspension over a bump, rejecting static ride height and
    // high-frequency tyre chatter. These filters run at the physics rate.
    const slow = 1 - Math.exp(-dt * 10),
      fast = 1 - Math.exp(-dt * 46)
    for (const w of ws) {
      w.baseline += (w.height - w.baseline) * slow
      w.bump += (w.height - w.baseline - w.bump) * fast
      // Tyre load sensitivity reduces the total cornering force during load transfer.
      const load = w.load / w.staticLoad
      w.grip =
        w.load *
        (w.off ? 0.46 : w.curb ? 0.86 : 1) *
        (1 - 0.31 * w.damage) *
        clamp(1 - 0.065 * (load - 1), 0.82, 1.065)
    }
    const [fl, fr, rl, rr] = ws
    const front = (fl.bump + fr.bump) / 2,
      rear = (rl.bump + rr.bump) / 2
    this.motion.lift = clamp((front + rear) * 1.15, -0.024, 0.024)
    this.motion.pitch = clamp((front - rear) * 0.49, -0.006, 0.006)
    this.motion.roll = clamp((fr.bump + rr.bump - fl.bump - rl.bump) * 0.37, -0.008, 0.008)
  }
  kick(hit) {
    const rate = min(this.race ? 1.38 : 1.02, hit.dv * 0.043)
    this.pitchRate = clamp(this.pitchRate - rate * hit.nzLocal, -1.5, 1.5)
    this.rollRate = clamp(this.rollRate + rate * hit.nxLocal, -1.5, 1.5)
    for (const w of this.wheels) {
      const dist = Math.hypot(hit.x - w.x, hit.z - w.mountZ)
      const force = hit.severity * clamp(1 - dist / 1.88, 0, 1) * (hit.face === 'side' ? 1.35 : 1)
      w.damage = clamp(w.damage + (1 - w.damage) * force, 0, 1)
      w.toe = w.side * w.damage * 0.047
    }
  }
}
