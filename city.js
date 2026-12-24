import { region, localRace } from './routes.js'
import { CatmullRomCurve3, Vector3 } from './vendor/three.module.min.js'
const { abs, sin, cos, hypot, PI } = Math
const clamp = (x, l, h) => Math.max(l, Math.min(x, h))
// A pair of smooth, reversible bends keeps cross streets continuous. The
// inverse provides the same curbs for tire samples and collision response.
function bend(knots) {
  return (d) => {
    let j = 1
    while (j < knots.length && knots[j][0] < d) j++
    if (j === knots.length || d <= knots[0][0]) return 0
    const [a, h] = knots[j - 1],
      [b, k] = knots[j]
    return h + (k - h) * (0.5 - 0.5 * cos((PI * (d - a)) / (b - a)))
  }
}
export class City {
  constructor(sim) {
    const { X, Z, stepX: sx, stepZ: sz } = sim
    this.X = X
    this.Z = Z
    this.sx = sx
    this.sz = sz
    this.coast = sim.track.id === 'coast'
    this.f = bend(
      this.coast
        ? [
            [-530, 0],
            [-420, -40],
            [-290, 33],
            [-216, 0],
            [-161, 0],
            [-97, -31],
            [-23, 0],
            [48, 0],
            [112, 23],
            [163, 0],
            [213, 0],
            [350, -58],
            [510, 0],
          ]
        : [
            [-354, 0],
            [-284, 27],
            [-203, -10],
            [-147, 0],
            [-110, 0],
            [-81, 14],
            [-40, 0],
            [52, 0],
            [90, -9],
            [111, 0],
            [150, 0],
            [228, 33],
            [338, 0],
          ],
    )
    this.g = bend(
      this.coast
        ? [
            [-282, 0],
            [-245, 32],
            [-82, -38],
            [30, 24],
            [164, -21],
            [238, 0],
          ]
        : [
            [-357, 0],
            [-296, -38],
            [-190, 22],
            [-108, -28],
            [-21, 0],
            [21, 0],
            [122, 42],
            [225, -18],
            [304, 0],
          ],
    )
    this.lines = []
    for (let i = -3; i <= 3; i++)
      for (const vertical of [true, false]) {
        const line = [],
          extent = vertical ? Z : X
        for (let d = -extent; d <= extent; d += 2)
          line.push(vertical ? this.world(i * sx, d) : this.world(d, i * sz))
        this.lines.push(line)
      }
    // Both ends of the bypass meet the east boulevard at grade.
    const points = this.coast
      ? [
          [0, -sz],
          [70, -sz],
          [174, -251],
          [310, -262],
          [417, -188],
          [467, -89],
          [601, -18],
          [635, 66],
          [555, 142],
          [415, 116],
          [345, 162],
          [274, 273],
          [160, 269],
          [65, sz],
          [0, sz],
        ]
      : [
          [0, -sz],
          [64, -sz],
          [157, -211],
          [242, -190],
          [263, -112],
          [185, -62],
          [120, 0],
          [176, 48],
          [299, -14],
          [394, 14],
          [406, 116],
          [347, 185],
          [222, 220],
          [110, 148],
          [56, sz],
          [0, sz],
        ]
    const curve = new CatmullRomCurve3(points.map(([x, z]) => new Vector3(X + x, 0, z)))
    curve.arcLengthDivisions = 3000
    this.length = curve.getLength()
    const n = Math.ceil(this.length / 2.8)
    this.ds = this.length / n
    this.path = Array.from({ length: n + 1 }, (_, i) => {
      const { x, z } = curve.getPointAt(i / n),
        t = curve.getTangentAt(i / n)
      return { x, z, yaw: Math.atan2(t.x, -t.z), s: i * this.ds }
    })
    this.pathCells = new Map()
    for (const q of this.path) {
      const key = Math.floor(q.x / 48) * 10000 + Math.floor(q.z / 48)
      let bucket = this.pathCells.get(key)
      if (!bucket) this.pathCells.set(key, (bucket = []))
      bucket.push(q)
    }
    this.lines.push(this.path)
    this.region = region(this)
    this.lines.push(this.region.path)
    this.street = localRace(this)
    // Roads are sampled at most 3 m apart. Check both crossing streets and
    // each connecting route after bending the grid into world coordinates.
    this.roads = new Map()
    for (const line of this.lines)
      for (const p of line) {
        const key = Math.floor(p.x / 32) * 10000 + Math.floor(p.z / 32)
        if (!this.roads.has(key)) this.roads.set(key, [])
        this.roads.get(key).push(p)
      }
  }
  clearForTree(x, z) {
    const key = Math.floor(x / 32) * 10000 + Math.floor(z / 32)
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const cells = this.roads.get(key + 10000 * i + j)
        if (cells?.some((q) => (q.x - x) ** 2 + (q.z - z) ** 2 < 11.2 ** 2)) return false
      }
    return true
  }
  world(x, z) {
    x += this.f(z)
    return { x, z: z + this.g(x) }
  }
  local(x, z) {
    z -= this.g(x)
    return { x: x - this.f(z), z }
  }
  pose(x, z, yaw) {
    const a = this.world(x, z),
      b = this.world(x + sin(yaw) * 0.1, z - cos(yaw) * 0.1)
    const dx = b.x - a.x,
      dz = b.z - a.z
    return { ...a, yaw: Math.atan2(dx, -dz), stretch: hypot(dx, dz) * 10 }
  }
  at(s, offset = 0) {
    const u = clamp(s / this.ds, 0, this.path.length - 1)
    const i = Math.min(this.path.length - 2, Math.floor(u)),
      t = u - i
    const a = this.path[i],
      b = this.path[i + 1]
    const yaw = a.yaw + t * Math.atan2(sin(b.yaw - a.yaw), cos(b.yaw - a.yaw))
    return {
      x: a.x + (b.x - a.x) * t + offset * cos(yaw),
      z: a.z + (b.z - a.z) * t + offset * sin(yaw),
      yaw,
    }
  }
  nearest(x, z) {
    let best = Infinity,
      p
    const ix = Math.floor(x / 48),
      iz = Math.floor(z / 48)
    const scan = (list) => {
      if (!list) return
      for (const a of list) {
        const d = (a.x - x) ** 2 + (a.z - z) ** 2
        if (d < best) {
          p = a
          best = d
        }
      }
    }
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) scan(this.pathCells.get((ix + i) * 10000 + (iz + j)))
    if (!p || best > 48 * 48) scan(this.path)
    const s = p.s + (x - p.x) * sin(p.yaw) - (z - p.z) * cos(p.yaw)
    const a = this.at(s)
    return { ...a, s, offset: (x - a.x) * cos(a.yaw) + (z - a.z) * sin(a.yaw) }
  }
  outside(x, z) {
    return x < -this.X - 9 && (x < -this.X - 86 || abs(abs(z) - this.sz) < (x < -this.X - 12 ? 19 : 9.5))
  }
  bypass(x, z) {
    return x > this.X + 9 && (x > this.X + 64 || abs(abs(z) - this.sz) < (x > this.X + 12 ? 18 : 9.5))
  }
  wall(x, z, resolve) {
    if (this.bypass(x, z) || this.outside(x, z)) {
      const a = (this.outside(x, z) ? this.region : this).nearest(x, z)
      if (abs(a.offset) > 8.9) {
        const sign = -Math.sign(a.offset)
        resolve(sign * cos(a.yaw), sign * sin(a.yaw), abs(a.offset) - 8.9)
      }
      return
    }
    const p = this.local(x, z)
    const dx = p.x - Math.round(p.x / this.sx) * this.sx,
      dz = p.z - Math.round(p.z / this.sz) * this.sz
    const hit = (axis, depth, sign) => {
      // Gradient of the inverse map is the world-space surface normal.
      const a = this.local(x + 0.01, z),
        b = this.local(x, z + 0.01)
      const nx = (a[axis] - p[axis]) * 100,
        nz = (b[axis] - p[axis]) * 100
      const m = hypot(nx, nz)
      resolve((sign * nx) / m, (sign * nz) / m, depth / (abs(m - 1) < 1e-8 ? 1 : m))
    }
    if (abs(p.x) > this.X + 9) hit('x', abs(p.x) - this.X - 9, -Math.sign(p.x))
    else if (abs(p.z) > this.Z + 9) hit('z', abs(p.z) - this.Z - 9, -Math.sign(p.z))
    else if (abs(dx) > 9.2 && abs(dz) > 9.2) {
      if (abs(dx) < abs(dz)) hit('x', abs(dx) - 9.2, -Math.sign(dx))
      else hit('z', abs(dz) - 9.2, -Math.sign(dz))
    }
  }
  addTraffic(cars) {
    // Join the scenic road to the east boulevard with rounded junctions.
    const points = [
      this.at(8),
      ...this.path.slice(6, -6).filter((p, i) => i % 5 === 0),
      this.at(this.length - 9),
      this.world(this.X + 2, this.sz - 3),
    ]
    for (let z = this.sz - 14; z >= -this.sz + 14; z -= 8) points.push(this.world(this.X, z))
    points.push(this.world(this.X + 2, -this.sz + 3))
    const curve = new CatmullRomCurve3(
      points.map((p) => new Vector3(p.x, 0, p.z)),
      true,
    )
    curve.arcLengthDivisions = 2000
    const length = curve.getLength(),
      n = Math.ceil(length / 2)
    const samples = Array.from({ length: n }, (_, i) => curve.getPointAt(i / n))
    for (let i = 0; i < 11; i++) {
      const dir = i % 2 ? 1 : -1,
        cruise = 12 + ((i * 3) % 8)
      const follow = (car, dt) => {
        car.path = (car.path + dir * car.speed * dt + length) % length
        const u = (car.path / length) * n,
          j = Math.floor(u)
        const a = samples[j],
          b = samples[(j + 1) % n]
        const yaw = Math.atan2(b.x - a.x, a.z - b.z) + (dir < 0 ? PI : 0)
        const lane = this.coast ? 4.7 : -4.7
        car.x = a.x + (b.x - a.x) * (u - j) + lane * cos(yaw)
        car.z = a.z + (b.z - a.z) * (u - j) + lane * sin(yaw)
        car.yaw = yaw
      }
      const car = { path: ((i + 0.7) * this.length) / 11, speed: cruise, cruise, follow, bypass: true }
      follow(car, 0)
      cars.push(car)
    }
  }
  recover(p) {
    if (this.bypass(p.x, p.z) || this.outside(p.x, p.z)) {
      const a = (this.outside(p.x, p.z) ? this.region : this).nearest(p.x, p.z)
      return { x: a.x, z: a.z, yaw: a.yaw + (cos(p.yaw - a.yaw) < 0 ? PI : 0) }
    }
    let { x, z } = this.local(p.x, p.z)
    const xx = clamp(Math.round(x / this.sx), -3, 3) * this.sx,
      zz = clamp(Math.round(z / this.sz), -3, 3) * this.sz
    return abs(x - xx) < abs(z - zz)
      ? this.pose(xx, z, cos(p.yaw) > 0 ? 0 : PI)
      : this.pose(x, zz, sin(p.yaw) > 0 ? PI / 2 : -PI / 2)
  }
}
