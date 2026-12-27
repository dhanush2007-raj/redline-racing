import { region, localRace } from './routes.js'
import { CatmullRomCurve3, Vector3 } from './vendor/three.module.min.js'
const { abs, sin, cos, hypot, PI } = Math
const clamp = (x, l, h) => Math.max(l, Math.min(x, h))
const ease = (x) => 0.5 - 0.5 * cos(PI * clamp(x, 0, 1))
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
    // Central Tokyo road warp: keeps spawn straight on z in [-40, 52], gateways exact at
    // f(+-128)=0 & g(+-384)=0, smooth slopes |f'|,|g'| <= 0.36, curving Sotobori-dori west
    // and tilting Marunouchi/Nihonbashi/Ginza parallel to the Sumida waterfront.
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
            [-384, 0],
            [-286, -21],
            [-168, 0],
            [-128, 0],
            [-82, 9],
            [-40, 0],
            [52, 0],
            [90, -8],
            [128, 0],
            [156, 0],
            [268, 25],
            [384, 0],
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
            [-384, 0],
            [-276, -18],
            [-148, 10],
            [-44, 0],
            [16, 0],
            [166, -30],
            [290, -10],
            [384, 0],
          ],
    )
    // Core city mid-block underpasses on Central Tokyo (strictly >= 36 m clear of intersections,
    // Imperial Palace moat, Shinkansen corridor, and overhead Shuto C1 viaduct).
    this.underpasses = this.coast
      ? []
      : [
          { id: 'chiyoda', name: 'Chiyoda Tunnel', axis: 'z', line: -1 * sx, min: -348, max: -292 },
          { id: 'yaesu', name: 'Yaesu Underpass', axis: 'z', line: 1 * sx, min: -92, max: -36 },
          { id: 'kasumigaseki', name: 'Kasumigaseki Underpass', axis: 'x', line: 1 * sz, min: -220, max: -164 },
          { id: 'showa', name: 'Showa-dori Underpass', axis: 'x', line: 1 * sz, min: 164, max: 220 },
        ]
    this.lines = []
    for (let i = -3; i <= 3; i++)
      for (const vertical of [true, false]) {
        const extent = vertical ? Z : X
        const step = vertical ? sz : sx
        // On Tokyo, split avenue i=-1 and cross street j=-1 around the Imperial Palace moat ring.
        const ranges =
          !this.coast && i === -1
            ? [
                [-extent, -2 * step],
                [0, extent],
              ]
            : [[-extent, extent]]
        for (const [start, end] of ranges) {
          const line = []
          for (let d = start; d <= end; d += 2)
            line.push(vertical ? this.world(i * sx, d) : this.world(d, i * sz))
          this.lines.push(line)
        }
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
          [66, -sz],
          [160, -212],
          [252, -192],
          [274, -112],
          [194, -58],
          [134, 6],
          [194, 56],
          [318, -6],
          [414, 24],
          [424, 126],
          [362, 198],
          [232, 230],
          [116, 156],
          [60, sz],
          [0, sz],
        ]
    const curve = new CatmullRomCurve3(points.map(([x, z]) => new Vector3(X + x, 0, z)))
    curve.arcLengthDivisions = 3000
    this.length = curve.getLength()
    // Tokyo East Bypass elevation: flat s in [0, 210] (Radar Alley & probes), Sumida/Bayshore
    // Flyover rising to +11.5 m, then Tokyo Bay Submerged Tunnel descending to -6.0 m.
    this.bypassFlyoverSpan = this.coast ? null : [210, 745]
    this.bypassTunnelSpan = this.coast ? null : [895, this.length - 195]
    const bypassHeight = (s) => {
      if (this.coast) return 0
      const fly = 11.5 * (ease((s - 210) / 165) - ease((s - 580) / 165))
      const tun = -6.0 * (ease((s - 800) / 135) - ease((s - (this.length - 250)) / 135))
      return fly + tun
    }
    const n = Math.ceil(this.length / 2.8)
    this.ds = this.length / n
    this.path = Array.from({ length: n + 1 }, (_, i) => {
      const { x, z } = curve.getPointAt(i / n),
        t = curve.getTangentAt(i / n)
      const s = i * this.ds
      const y = bypassHeight(s)
      const grade = this.coast ? 0 : (bypassHeight(s + 1) - bypassHeight(s - 1)) / 2
      return { x, z, yaw: Math.atan2(t.x, -t.z), s, y, grade }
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
    // Separate cartographic map overlay features for Central Tokyo (never added to city.lines).
    this.mapFeatures = this.coast ? null : this._buildTokyoMapFeatures()
  }
  _buildTokyoMapFeatures() {
    const { X, Z, sx, sz } = this
    const poly = (pts) => pts.map(([lx, lz]) => this.world(lx, lz))
    const sampleRect = (x0, z0, x1, z1, step = 12) => {
      const out = []
      for (let x = x0; x < x1; x += step) out.push(this.world(x, z0))
      for (let z = z0; z < z1; z += step) out.push(this.world(x1, z))
      for (let x = x1; x > x0; x -= step) out.push(this.world(x, z1))
      for (let z = z1; z > z0; z -= step) out.push(this.world(x0, z))
      return out
    }
    const sampleSeg = (axis, line, a, b, step = 8) => {
      const out = []
      const dir = a <= b ? step : -step
      for (let d = a; dir > 0 ? d <= b : d >= b; d += dir)
        out.push(axis === 'z' ? this.world(line, d) : this.world(d, line))
      out.push(axis === 'z' ? this.world(line, b) : this.world(b, line))
      return out
    }
    // Shuto Expressway C1 Inner Circular Ring elevated viaduct path
    const c1Ring = [
      ...sampleSeg('x', -2 * sz, -2 * sx, 2 * sx),
      ...sampleSeg('z', 2 * sx, -2 * sz, 2 * sz),
      ...sampleSeg('x', 2 * sz, 2 * sx, -2 * sx),
      ...sampleSeg('z', -2 * sx, 2 * sz, -2 * sz),
    ]
    const bayFlyover = this.path.filter((q) => q.s >= 225 && q.s <= 730)
    const bayTunnel = this.path.filter((q) => this.bypassTunnel(q.s))
    const underpassLines = this.underpasses.map((u) => sampleSeg(u.axis, u.line, u.min, u.max, 6))
    // Tokyo Metro iconic subway lines (Marunouchi, Ginza, Hibiya corridors)
    const metroMarunouchi = [
      ...sampleSeg('x', -sz, -X, 0, 16),
      ...sampleSeg('z', 0, -sz, 0, 16),
      ...sampleSeg('x', 0, 0, X, 16),
    ]
    const metroGinza = sampleSeg('z', sx, -Z, Z, 16)
    const jrYamanote = sampleSeg('z', 64, -Z, Z, 12)
    return {
      water: [
        // Imperial Palace Inner Moat (Uchibori)
        sampleRect(-2 * sx + 12, -2 * sz + 12, -12, -12, 16),
        // Sumida River & Tokyo Bay waterfront east/southeast of Central Tokyo (organic shoreline past overview bounds)
        [
          { x: X + 22, z: -Z - 420 },
          { x: X + 980, z: -Z - 420 },
          { x: X + 980, z: Z + 520 },
          { x: -160, z: Z + 520 },
          { x: 60, z: Z + 140 },
          { x: 240, z: Z + 42 },
          { x: X + 24, z: Z + 14 },
          { x: X + 28, z: 0 },
          { x: X + 22, z: -Z + 10 },
        ],
        // Sotobori Outer Moat canal along NW border
        poly([
          [-X - 24, -Z + 20],
          [-X - 58, -Z + 20],
          [-X - 58, -sz - 24],
          [-X - 24, -sz - 24],
        ]),
      ],
      parks: [
        // Imperial Palace Inner Grounds (Kokyo)
        sampleRect(-2 * sx + 38, -2 * sz + 38, -38, -38, 16),
        // Hibiya Park (block -1, 0)
        sampleRect(-sx + 14, 14, -14, sz - 14, 16),
      ],
      flyovers: [c1Ring, bayFlyover],
      tunnels: [bayTunnel, ...underpassLines, metroMarunouchi, metroGinza],
      rail: [jrYamanote],
    }
  }
  isBlockedNode(ix, iz) {
    return !this.coast && ix === -1 && iz === -1
  }
  isPalace(lx, lz, margin = 9.2) {
    return (
      !this.coast &&
      lx > -2 * this.sx + margin &&
      lx < -margin &&
      lz > -2 * this.sz + margin &&
      lz < -margin
    )
  }
  isBuildingAt(lx, lz, margin = 9.2) {
    if (this.isPalace(lx, lz, margin)) return true
    const dx = abs(lx - Math.round(lx / this.sx) * this.sx)
    const dz = abs(lz - Math.round(lz / this.sz) * this.sz)
    return dx > margin && dz > margin
  }
  bypassTunnel(s) {
    if (!this.bypassTunnelSpan) return false
    return s >= this.bypassTunnelSpan[0] && s <= this.bypassTunnelSpan[1]
  }
  coreUnderpass(x, z) {
    if (this.coast || this.outside(x, z) || this.bypass(x, z)) return null
    const p = this.local(x, z)
    for (let i = 0; i < this.underpasses.length; i++) {
      const u = this.underpasses[i]
      if (u.axis === 'z') {
        if (abs(p.x - u.line) < 9.6 && p.z >= u.min && p.z <= u.max) return u
      } else {
        if (abs(p.z - u.line) < 9.6 && p.x >= u.min && p.x <= u.max) return u
      }
    }
    return null
  }
  nearUnderpass(lx, lz, latPad = 14, endPad = 12) {
    if (this.coast) return false
    for (let i = 0; i < this.underpasses.length; i++) {
      const u = this.underpasses[i]
      if (u.axis === 'z') {
        if (abs(lx - u.line) < latPad && lz >= u.min - endPad && lz <= u.max + endPad) return true
      } else {
        if (abs(lz - u.line) < latPad && lx >= u.min - endPad && lx <= u.max + endPad) return true
      }
    }
    return false
  }
  surfaceAt(x, z) {
    if (this.outside(x, z)) {
      const mile = this.region.nearest(x, z)
      return { mile, base: mile, tunnel: this.region.tunnel(mile.s) }
    }
    if (!this.coast && this.bypass(x, z)) {
      const hit = this.nearest(x, z)
      const elevated = abs(hit.y) > 1e-4 || abs(hit.grade) > 1e-5
      return {
        mile: null,
        base: elevated ? hit : null,
        tunnel: this.bypassTunnel(hit.s),
      }
    }
    return {
      mile: null,
      base: null,
      tunnel: !this.coast && !!this.coreUnderpass(x, z),
    }
  }
  districtName(x, z) {
    if (this.coast) return null
    if (this.outside(x, z)) return this.region.name(this.region.nearest(x, z).s)
    if (this.bypass(x, z)) {
      const s = this.nearest(x, z).s
      if (this.bypassTunnel(s)) return 'Tokyo Bay Tunnel'
      if (s >= 225 && s <= 735) return 'Bayshore Flyover · Sumida'
      return 'Sumida Waterfront'
    }
    const under = this.coreUnderpass(x, z)
    if (under) return under.name
    const p = this.local(x, z)
    if (p.x >= -2 * this.sx - 18 && p.x <= 18 && p.z >= -2 * this.sz - 18 && p.z <= 18) {
      if (p.x > -18 && p.z > -18) return 'Hibiya-dori · Imperial Palace'
      return 'Uchibori-dori · Imperial Palace'
    }
    if (p.x < -2 * this.sx) return p.z < 0 ? 'Sotobori-dori · Ichigaya' : 'Hanzomon · Akasaka'
    if (p.z < -2 * this.sz) return p.x < 0 ? 'Kudanshita · Takebashi' : 'Kanda · Nihonbashi'
    if (p.x <= 18 && p.z > 18) return p.z > this.sz ? 'Shiba · Kasumigaseki' : 'Hibiya Park · Kasumigaseki'
    if (p.x <= this.sx + 20) return p.z < 0 ? 'Marunouchi · Tokyo Station' : 'Ginza · Chuo-dori'
    if (p.z < 0) return 'Nihonbashi · Shuto C1'
    return p.z > this.sz ? 'Shinbashi · Shiodome' : 'Tsukiji · Harumi-dori'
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
      y: (a.y || 0) + ((b.y || 0) - (a.y || 0)) * t,
      grade: (a.grade || 0) + ((b.grade || 0) - (a.grade || 0)) * t,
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
    else if (this.isPalace(p.x, p.z)) {
      const dLeft = p.x - (-2 * this.sx + 9.2)
      const dRight = -9.2 - p.x
      const dTop = p.z - (-2 * this.sz + 9.2)
      const dBot = -9.2 - p.z
      const m = Math.min(dLeft, dRight, dTop, dBot)
      if (m === dLeft) hit('x', dLeft, -1)
      else if (m === dRight) hit('x', dRight, 1)
      else if (m === dTop) hit('z', dTop, -1)
      else hit('z', dBot, 1)
    } else if (abs(dx) > 9.2 && abs(dz) > 9.2) {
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
        if (!this.coast && this.bypass(car.x, car.z)) {
          const ref = this.nearest(car.x, car.z)
          car.y = ref.y || 0
          car.grade = (ref.grade || 0) * (cos(yaw - ref.yaw) >= 0 ? 1 : -1)
        } else {
          car.y = 0
          car.grade = 0
        }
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
    if (this.isPalace(x, z, 0)) {
      const dLeft = x + 2 * this.sx,
        dRight = -x,
        dTop = z + 2 * this.sz,
        dBot = -z
      const m = Math.min(dLeft, dRight, dTop, dBot)
      if (m === dLeft) return this.pose(-2 * this.sx, z, cos(p.yaw) > 0 ? 0 : PI)
      if (m === dRight) return this.pose(0, z, cos(p.yaw) > 0 ? 0 : PI)
      if (m === dTop) return this.pose(x, -2 * this.sz, sin(p.yaw) > 0 ? PI / 2 : -PI / 2)
      return this.pose(x, 0, sin(p.yaw) > 0 ? PI / 2 : -PI / 2)
    }
    const xx = clamp(Math.round(x / this.sx), -3, 3) * this.sx,
      zz = clamp(Math.round(z / this.sz), -3, 3) * this.sz
    return abs(x - xx) < abs(z - zz)
      ? this.pose(xx, z, cos(p.yaw) > 0 ? 0 : PI)
      : this.pose(x, zz, sin(p.yaw) > 0 ? PI / 2 : -PI / 2)
  }
}
