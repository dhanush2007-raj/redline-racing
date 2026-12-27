import { CatmullRomCurve3, Vector3 } from './vendor/three.module.min.js'
const { sin, cos, atan2, PI, min, max } = Math
const clamp = (x, a = 0, b = 1) => min(b, max(a, x))
const ease = (x) => 0.5 - 0.5 * cos(PI * clamp(x))
// Arc length in the horizontal plane. Elevation and slope share the same
// sample stations as the road mesh, rivals, guard rails and the chase rig.
export class Route {
  constructor(points, height = () => 0) {
    const curve = new CatmullRomCurve3(points.map(({ x, z }) => new Vector3(x, 0, z)))
    curve.arcLengthDivisions = 9000
    this.length = curve.getLength()
    const count = Math.ceil(this.length / 3)
    this.ds = this.length / count
    this.cells = new Map()
    this.path = Array.from({ length: count + 1 }, (_, i) => {
      const { x, z } = curve.getPointAt(i / count),
        d = curve.getTangentAt(i / count)
      const s = i * this.ds,
        y = height(i / count),
        grade = (height((s + 1) / this.length) - height((s - 1) / this.length)) / 2
      const key = this.key(x, z)
      if (!this.cells.has(key)) this.cells.set(key, [])
      const q = { x, z, s, y, grade, yaw: atan2(d.x, -d.z) }
      this.cells.get(key).push(q)
      return q
    })
  }
  key(x, z) {
    return Math.floor(x / 64) * 10000 + Math.floor(z / 64)
  }
  at(s, offset = 0) {
    const u = clamp(s / this.ds, 0, this.path.length - 1),
      i = min(this.path.length - 2, Math.floor(u)),
      t = u - i
    const a = this.path[i],
      b = this.path[i + 1],
      yaw = a.yaw + t * atan2(sin(b.yaw - a.yaw), cos(b.yaw - a.yaw))
    return {
      x: a.x + t * (b.x - a.x) + offset * cos(yaw),
      z: a.z + t * (b.z - a.z) + offset * sin(yaw),
      yaw,
      y: a.y + t * (b.y - a.y),
      grade: a.grade + t * (b.grade - a.grade),
    }
  }
  nearest(x, z) {
    let best = Infinity,
      q
    const ix = Math.floor(x / 64),
      iz = Math.floor(z / 64)
    const scan = (list) => {
      if (!list) return
      for (const b of list) {
        const d = (b.x - x) ** 2 + (b.z - z) ** 2
        if (d < best) {
          best = d
          q = b
        }
      }
    }
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) scan(this.cells.get((ix + i) * 10000 + (iz + j)))
    if (!q || best > 64 * 64) scan(this.path)
    const s = clamp(q.s + (x - q.x) * sin(q.yaw) - (z - q.z) * cos(q.yaw), 0, this.length)
    const p = this.at(s)
    return { ...p, s, offset: (x - p.x) * cos(p.yaw) + (z - p.z) * sin(p.yaw) }
  }
}
export function region(city) {
  const { coast, X, sz } = city
  const waypoints = coast
    ? [
        [0, -sz],
        [110, -sz],
        [355, -sz + 35],
        [680, -sz + 15],
        [1070, -sz - 335],
        [1510, -sz - 475],
        [1820, -sz - 740],
        [2230, -sz - 810],
        [2635, -sz - 925],
        [3040, -sz - 750],
        [3340, -sz - 440],
        [3430, -sz - 110],
        [3300, 85],
        [3080, 115],
        [2900, -160],
        [2680, -240],
        [2570, 28],
        [2900, 280],
        [3220, 530],
        [3135, 825],
        [2810, 785],
        [2510, 511],
        [2300, 490],
        [2170, 680],
        [2280, 1010],
        [2060, 1290],
        [1610, 1260],
        [1480, 871],
        [1240, 700],
        [1070, 753],
        [776, 900],
        [480, sz + 110],
        [125, sz],
        [0, sz],
      ]
    : [
        [0, -sz],
        [110, -sz],
        [400, -sz - 65],
        [870, -sz - 440],
        [1540, -sz - 560],
        [2080, -sz - 900],
        [2580, -sz - 910],
        [3040, -sz - 750],
        [3340, -sz - 440],
        [3430, -sz - 110],
        [3210, 40],
        [2950, -110],
        [2690, -50],
        [2690, 100],
        [3060, 280],
        [3210, 510],
        [3080, 760],
        [2780, 790],
        [2560, 550],
        [2300, 490],
        [2170, 680],
        [2280, 1010],
        [2060, 1290],
        [1610, 1260],
        [1350, 980],
        [960, 855],
        [760, 530],
        [465, sz + 90],
        [125, sz],
        [0, sz],
      ]
  const route = new Route(
    waypoints.map(([d, z]) => ({ x: -X - d * (coast ? 1.15 : 1), z: coast && d > 450 ? z * 1.23 : z })),
    (t) => {
      const summit = (coast ? 129 : 171) * (ease((t - 0.19) / 0.3) - ease((t - 0.54) / 0.3))
      return summit + (8 + 7 * sin(t * PI * 16)) * ease((t - 0.03) / 0.14) * ease((0.98 - t) / 0.12)
    },
  )
  route.tunnels = [
    [0.246, 0.283],
    [0.618, 0.646],
  ]
  route.tunnel = (s) => route.tunnels.some(([a, b]) => s >= a * route.length && s < b * route.length)
  route.name = (s) =>
    route.tunnel(s)
      ? coast
        ? 'Summit tunnel'
        : 'Chiyoda West Tunnel'
      : s < 0.32 * route.length
        ? coast
          ? 'Bay Expressway'
          : 'Shuto Route 4 · Shinjuku'
        : s < 0.68 * route.length
          ? coast
            ? 'Vista Ridge'
            : 'Hakone Pass'
          : coast
            ? 'Citrus Valley'
            : 'Tama Valley'
  return route
}
export function localRace(city) {
  const x = city.coast ? city.X - city.sx : 0
  const points = []
  for (let z = city.Z - 26; z >= -city.Z + 16; z -= 5) points.push(city.world(x, z))
  return new Route(points)
}
export function countryTraffic(sim) {
  const { city } = sim,
    route = city.region
  // Continue through the western boulevard, leaving the carriageway on a tangent.
  const end = route.length - 18
  const points = [route.at(end), route.at(end + 8)]
  for (let z = city.sz - 10; z >= -city.sz + 10; z -= 4) points.push(city.world(-city.X, z))
  points.push(route.at(10), route.at(18))
  const link = new Route(points),
    length = end - 18 + link.length
  const lanes = new Map()
  for (let i = 0; i < 38; i++) {
    const dir = i % 2 ? 1 : -1
    const follow = (c, dt) => {
      c.path = 18 + ((c.path - 18 + dt * c.speed * dir + length) % length)
      Object.assign(c, c.path < end ? route.at(c.path, c.lane) : link.at(c.path - end, c.lane))
      if (dir < 0) {
        c.yaw += PI
        c.grade *= -1
      }
    }
    const cruise = 14 + (i % 10)
    const lane = dir * (city.coast ? 1 : -1) * (i % 3 ? 5.8 : 2.3)
    const c = { follow, path: 18 + ((i + 0.5) * length) / 38, speed: cruise, cruise, country: true, lane }
    if (!lanes.has(lane)) lanes.set(lane, [])
    lanes.get(lane).push(c)
    follow(c, 0)
    sim.cars.push(c)
  }
  for (const cars of lanes.values())
    for (const car of cars) Object.defineProperty(car, 'laneTraffic', { value: cars })
}
export function prepareRivals(sim, run) {
  const route = run.event.route
  run.finish = route.length - 18
  run.gates = Array.from({ length: Math.ceil((run.finish - 15) / 115) })
  run.gates = run.gates.map((_, i) => route.at(15 + ((run.finish - 15) * (i + 1)) / run.gates.length))
  run.rank = 4
  for (const c of sim.cars) c.hidden = !!c.country === !!run.event.mountain
  sim.rivals.forEach((c, i) => {
    c.hidden = false
    c.progress = 22 + i * 7
    c.lane = [-5.55, 5.55, 0][i]
    c.line = c.lane
    c.passOffset = 0
    c.laneHold = 0
    c.speed = c.ox = c.oz = c.vx = c.vz = c.contact = 0
    c.damage = null
    c.lastDent = undefined
    Object.assign(c, route.at(c.progress, c.lane))
    c.prev = { x: c.x, z: c.z, y: c.y || 0, yaw: c.yaw, hidden: false }
  })
}
export function rivalTick(sim, c, dt) {
  const r = sim.challenges.run,
    route = r.event.route
  if (!r.started) return
  const strength = clamp((sim.rivalStrength ?? 100) / 100, 0.5, 1.25)
  const comp = clamp((sim.rivalComp ?? 50) / 100, 0, 1)
  const rbScale = comp * 2
  const pProgress = r.playerProgress ?? route.nearest(sim.p.x, sim.p.z).s
  const rubber = 1 + clamp((pProgress - c.progress) / 900, -0.045 * rbScale, 0.06 * rbScale)
  let target = (48 + c.rival * 4) * strength * rubber
  const cornerScale = (6.25 + c.rival * 0.58) * strength * strength * (0.94 + 0.14 * comp)
  for (let d = 0; d <= 130; d += 13) {
    const angle = route.at(c.progress + d + 9).yaw - route.at(c.progress + d - 9).yaw
    const curve = Math.abs(atan2(sin(angle), cos(angle))) / 18
    target = min(target, Math.sqrt(cornerScale / (curve + 0.0002) + (14 + 2.5 * comp) * d))
  }
  if (!route.tunnel?.(c.progress)) target *= 1 - 0.09 * sim.climate.wet
  // Check both player and rival cars ahead for clean overtaking & braking.
  c.laneHold = max(0, (c.laneHold || 0) - dt)
  let blockedAhead = false,
    leadSpeed = target,
    leadGap = Infinity
  const sx = sin(c.yaw),
    sz = -cos(c.yaw),
    rx = cos(c.yaw),
    rz = sin(c.yaw)
  const inspect = (o) => {
    const dx = o.x - c.x,
      dz = o.z - c.z
    const ahead = dx * sx + dz * sz
    if (ahead <= 1 || ahead >= 29) return
    const lateral = dx * rx + dz * rz
    if (Math.abs(lateral) < 2.9) {
      if (ahead < leadGap) {
        leadGap = ahead
        leadSpeed = o.speed
      }
      if (c.laneHold <= 0) {
        c.passOffset = c.lane === 0 ? (lateral > 0 ? -2.75 : 2.75) : -Math.sign(c.lane) * 2.75
        c.laneHold = 0.65 - 0.25 * comp
      }
      if (ahead < 14 && Math.abs(lateral) < 2.15) blockedAhead = true
    }
  }
  inspect(sim.p)
  for (const o of sim.rivals) if (o !== c && !o.hidden) inspect(o)
  if (leadGap > 32 && c.laneHold <= 0) c.passOffset = 0
  if (blockedAhead) target = min(target, max(0, leadSpeed - max(0, 10 - leadGap) * 0.9))
  if (c.contact) target = 0
  c.speed += clamp(
    target - c.speed,
    -11 * dt,
    min((4 + c.rival * 0.4) * strength, (132 * strength) / max(1, c.speed)) * dt,
  )
  c.progress += c.speed * dt
  const laneSpeed = 4 + 2.2 * comp
  c.line += clamp(clamp(c.lane + (c.passOffset || 0), -6.9, 6.9) - c.line, -dt * laneSpeed, dt * laneSpeed)
  Object.assign(c, route.at(c.progress, c.line))
  if (c.progress > route.length - 2) c.hidden = true
}
