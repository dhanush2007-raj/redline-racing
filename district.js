import { drapeRoad } from './roadmesh.js'
import { elevation, groundInstance, roadPose } from './elevation.js'
import * as T from './vendor/three.module.min.js'
import { mesh, basic, texture, decal } from './vehicles.js'
const { sin, cos, PI, abs, atan, hypot } = Math

// Bake the bend into the corners of the city blocks and lane markings.
// Long strips need intermediate vertices for the curb to match the solver.
export function boulevard(scene, city, items, mat) {
  const templates = new Map(),
    scale = new T.Vector3(),
    p = new T.Vector3()
  let count = 0,
    indices = 0
  const slices = items.map(([matrix]) => {
    scale.setFromMatrixScale(matrix)
    const n = (x) => (matrix.elements[13] < 0.18 ? Math.ceil(x / 2.5) : x < 24 ? 1 : Math.ceil(x / 5))
    const x = n(scale.x),
      z = n(scale.z),
      key = x * 100 + z
    if (!templates.has(key)) templates.set(key, new T.BoxGeometry(1, 1, 1, x, 1, z))
    const g = templates.get(key)
    count += g.attributes.position.count
    indices += g.index.count
    return g
  })
  const out = new T.BufferGeometry()
  const position = new T.BufferAttribute(new Float32Array(count * 3), 3)
  const color = new T.BufferAttribute(new Float32Array(count * 3), 3)
  const uv = new T.BufferAttribute(new Float32Array(count * 2), 2)
  const index = new T.BufferAttribute(new Uint32Array(indices), 1)
  const tile = mat.userData?.tileSize || 0
  let i = 0,
    j = 0
  for (const [k, [matrix, tint]] of items.entries()) {
    const g = slices[k]
    if (tile) scale.setFromMatrixScale(matrix)
    const norm = tile ? g.attributes.normal : null
    for (let a = 0; a < g.index.count; a++) index.setX(j++, i + g.index.getX(a))
    for (let a = 0; a < g.attributes.position.count; a++) {
      const lx = g.attributes.position.getX(a),
        ly = g.attributes.position.getY(a),
        lz = g.attributes.position.getZ(a)
      p.set(lx, ly, lz).applyMatrix4(matrix)
      const { x, z } = city.world(p.x, p.z)
      position.setXYZ(i, x, p.y + elevation(x, z), z)
      color.setXYZ(i, tint.r, tint.g, tint.b)
      if (tile) {
        const nx = abs(norm.getX(a)),
          ny = abs(norm.getY(a))
        if (ny > 0.5) uv.setXY(i++, ((lx + 0.5) * scale.x) / tile, ((lz + 0.5) * scale.z) / tile)
        else if (nx > 0.5) uv.setXY(i++, ((lz + 0.5) * scale.z) / tile, ((ly + 0.5) * scale.y) / tile)
        else uv.setXY(i++, ((lx + 0.5) * scale.x) / tile, ((ly + 0.5) * scale.y) / tile)
      } else {
        uv.setXY(i++, g.attributes.uv.getX(a), g.attributes.uv.getY(a))
      }
    }
  }
  out.setIndex(index)
  out.setAttribute('position', position)
  out.setAttribute('color', color)
  out.setAttribute('uv', uv)
  out.computeVertexNormals()
  mat.vertexColors = true
  const obj = mesh(scene, out, mat)
  obj.receiveShadow = obj.castShadow = !!mat.isMeshLambertMaterial
}

function instances(parent, geometry, material) {
  const entries = [],
    temp = new T.Object3D()
  function add(color, x, y, z, w, h, d, yaw = 0, rz = 0, rx = 0, tilt = null) {
    temp.position.set(x, y, z)
    temp.rotation.set(rx, yaw, rz, 'YXZ')
    temp.scale.set(w, h, d)
    temp.updateMatrix()
    if (parent.isScene) groundInstance(temp.matrix, false, tilt ?? y < 0.25)
    entries.push([temp.matrix.clone(), new T.Color(color)])
  }
  add.flush = () => {
    if (!entries.length) return null
    const group = new T.InstancedMesh(geometry, material, entries.length)
    entries.forEach(([m, c], i) => {
      group.setMatrixAt(i, m)
      group.setColorAt(i, c)
    })
    group.receiveShadow = !!material.isMeshLambertMaterial
    parent.add(group)
    return group
  }
  return add
}

function loadTokyoTex(file, rx = 1, ry = 1) {
  const t = new T.TextureLoader().load('assets/' + file + '.webp')
  t.colorSpace = T.SRGBColorSpace
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.repeat.set(rx, ry)
  t.anisotropy = 4
  return t
}

// JR Yamanote commuter line + Tokaido Shinkansen brick-arch rail corridor & Chuo crossing.
function tokyoRailAndC1(scene, city, add, lit, concreteAdd, brickAdd) {
  const { sx, sz } = city
  // 1. Animated green-striped JR Yamanote Line train crossing overhead at Hibiya/Kanda (z = -93).
  const yamanote = new T.Group()
  scene.add(yamanote)
  const yParts = instances(yamanote, new T.BoxGeometry(), new T.MeshLambertMaterial())
  const yWin = instances(yamanote, new T.BoxGeometry(), basic(0xffffff))
  for (let i = 0; i < 7; i++) {
    const x = i * 15
    yParts(0xc8d2dc, x, 10, 0, 14.72, 3.2, 3)
    yParts(0x182534, x, 10.3, 0, 14.8, 1.45, 3.06)
    yWin(0x80c342, x, 9.32, 0, 14.76, 0.32, 3.12) // Iconic JR Yamanote lime-green stripe
    for (let w = 0; w < 9; w++)
      yWin(w % 4 ? 0xffe4b8 : 0xd0e4ff, x - 6.4 + w * 1.6, 10.3, 0, 1.2, 1.02, 3.09)
    yParts(0x1b2028, x, 8.1, 0, 13, 0.72, 2.7)
  }
  yParts.flush()
  yWin.flush()

  // 2. Articulated white & blue Tokaido Shinkansen N700S gliding N-S along the Marunouchi/Yurakucho brick viaduct (lx = 64).
  const shCars = []
  const shBodyMat = new T.MeshLambertMaterial({ color: 0xf2f5fa })
  const shBogieMat = new T.MeshLambertMaterial({ color: 0x28313d })
  const shStripeMat = basic(0x1c5bbf)
  const shWinMat = basic(0xfff1d2)
  const shHeadMat = basic(0xfff9e6)
  for (let i = 0; i < 8; i++) {
    const car = new T.Group()
    scene.add(car)
    mesh(car, new T.BoxGeometry(3.2, 3.1, 17.6), shBodyMat, 0, 9.8, 0)
    mesh(car, new T.BoxGeometry(3.28, 0.34, 17.65), shStripeMat, 0, 9.35, 0)
    mesh(car, new T.BoxGeometry(3.28, 0.14, 17.65), shStripeMat, 0, 8.95, 0)
    mesh(car, new T.BoxGeometry(3.25, 0.68, 15.2), shWinMat, 0, 10.15, 0)
    mesh(car, new T.BoxGeometry(2.7, 0.65, 16.4), shBogieMat, 0, 8.0, 0)
    if (i === 0) {
      mesh(car, new T.BoxGeometry(2.6, 2.1, 5.5), shBodyMat, 0, 9.3, -10.5)
      mesh(car, new T.BoxGeometry(1.8, 0.35, 0.2), shHeadMat, 0, 9.0, -13.3)
    } else if (i === 7) {
      mesh(car, new T.BoxGeometry(2.6, 2.1, 5.5), shBodyMat, 0, 9.3, 10.5)
      mesh(car, new T.BoxGeometry(1.8, 0.35, 0.2), basic(0xff3838), 0, 9.0, 13.3)
    }
    shCars.push(car)
  }

  // Overhead steel rail bridges across avenue i = 0 at Kanda/Ochanomizu (z = -292, north of Palace) & Shinbashi (z = 190, south of Palace).
  const kandaPose = city.pose(0, -292, 0)
  for (const z of [-292, 190]) {
    const bp = city.pose(0, z, 0)
    const rotY = -bp.yaw
    add(0x3a3f4d, bp.x, 7.35, bp.z, 27, 0.85, 5.2, rotY, 0, 0, false)
    for (const y of [7.68, 8.15]) add(0x525c70, bp.x, y, bp.z, 27, 0.16, 5.5, rotY, 0, 0, false)
    for (const side of [-1, 1]) {
      const rx = cos(bp.yaw) * side * 11.4,
        rz = sin(bp.yaw) * side * 11.4
      brickAdd(0xd6c4ba, bp.x + rx, 3.6, bp.z + rz, 2.0, 7.2, 5.2, rotY, 0, 0, false)
      lit(0x9be26a, bp.x - sin(bp.yaw) * side * 2.66, 7.12, bp.z + cos(bp.yaw) * side * 2.66, 24, 0.12, 0.1, rotY, 0, 0, false)
    }
  }

  // Continuous JR Yamanote & Shinkansen red-brick arch viaduct running N-S at lx = 64 across all city blocks and E-W avenues.
  for (let z0 = -384; z0 < 384; z0 += 16) {
    const z1 = Math.min(384, z0 + 16)
    const pA = city.world(64, z0),
      pB = city.world(64, z1)
    const mx = 0.5 * (pA.x + pB.x),
      mz = 0.5 * (pA.z + pB.z)
    const span = hypot(pB.x - pA.x, pB.z - pA.z)
    const rotY = Math.atan2(pB.x - pA.x, pB.z - pA.z)
    const zMid = 0.5 * (z0 + z1)
    const nearCross = abs(zMid - Math.round(zMid / sz) * sz) < 12.2
    add(0x36404f, mx, 7.45, mz, 6.2, 0.9, span + 0.8, rotY, 0, 0, false)
    add(0x4c5868, mx, 8.1, mz, 6.5, 0.25, span + 0.8, rotY, 0, 0, false)
    if (!nearCross) {
      // Classic Tokyo red-brick viaduct piers supporting the rail deck inside each block
      brickAdd(0xd2bcb2, mx, 3.65, mz, 6.4, 7.3, 3.2, rotY, 0, 0, false)
    }
  }
  for (const j of [-2, -1, 0, 1, 2]) {
    const pA = city.world(64, j * sz - 12.4),
      pB = city.world(64, j * sz + 12.4)
    const rotY = Math.atan2(pB.x - pA.x, pB.z - pA.z)
    brickAdd(0xd2bcb2, pA.x, 3.7, pA.z, 6.6, 7.4, 2.8, rotY, 0, 0, false)
    brickAdd(0xd2bcb2, pB.x, 3.7, pB.z, 6.6, 7.4, 2.8, rotY, 0, 0, false)
  }

  // 3. Overhead Shuto Expressway C1 Inner Circular Concrete Viaduct (y = +9.6 m, piers strictly outside +-10.8 m).
  const c1Segs = []
  const addC1Run = (axis, fixed, from, to) => {
    const step = 16
    const dir = from <= to ? 1 : -1
    const count = Math.ceil(abs(to - from) / step)
    for (let k = 0; k < count; k++) {
      const d0 = from + dir * k * step
      const d1 = k === count - 1 ? to : from + dir * (k + 1) * step
      const a = axis === 'x' ? city.world(d0, fixed) : city.world(fixed, d0)
      const b = axis === 'x' ? city.world(d1, fixed) : city.world(fixed, d1)
      const dx = b.x - a.x,
        dz = b.z - a.z
      const dist = hypot(dx, dz)
      if (dist < 0.1) continue
      const mx = (a.x + b.x) * 0.5,
        mz = (a.z + b.z) * 0.5
      const len = dist + 0.65
      const rotY = Math.atan2(dx, dz)
      const nx = dz / dist,
        nz = -dx / dist
      // Elevated expressway box girder deck at y = 9.6 m (leaves 8.9 m clear height above city streets!)
      concreteAdd(0xd8dce2, mx, 9.6, mz, 13.4, 1.35, len, rotY, 0, 0, false)
      // Side acoustic noise barriers
      for (const side of [-1, 1]) {
        const bx = mx + side * 6.5 * nx,
          bz = mz + side * 6.5 * nz
        add(0x525c6b, bx, 10.9, bz, 0.28, 1.35, len, rotY, 0, 0, false)
      }
      // Support piers placed strictly on sidewalks outside +-10.8 m (never inside road width +-9.2 m), avoiding intersections
      const dMid = 0.5 * (d0 + d1)
      const nearInter = Math.abs(dMid - Math.round(dMid / 128) * 128) < 24
      if (!nearInter && k % 2 === 0) {
        const px = mx + 11.4 * nx,
          pz = mz + 11.4 * nz
        const qx = mx - 11.4 * nx,
          qz = mz - 11.4 * nz
        concreteAdd(0xc8cdd6, px, 3.8, pz, 1.5, 10.6, 1.5, rotY, 0, 0, false)
        concreteAdd(0xc8cdd6, qx, 3.8, qz, 1.5, 10.6, 1.5, rotY, 0, 0, false)
        // Overhead portal crossbeam linking side piers underneath the viaduct deck
        concreteAdd(0xd0d4dc, mx, 8.85, mz, 24.0, 0.95, 1.3, rotY, 0, 0, false)
      }
      // Subtle expressway lamp masts along the viaduct edge
      if (k % 3 === 0) {
        const lx = mx + 6.3 * nx,
          lz = mz + 6.3 * nz
        add(0x464e5e, lx, 13.4, lz, 0.14, 4.6, 0.14, rotY, 0, 0, false)
        lit(0xffeaaf, lx, 15.6, lz, 1.1, 0.16, 0.42, rotY, 0, 0, false)
      }
      c1Segs.push({ a, b, rotY, nx, nz })
    }
  }
  addC1Run('x', -2 * sz, -2 * sx, 2 * sx) // North C1: Takebashi -> Kanda -> Edobashi
  addC1Run('z', 2 * sx, -2 * sz, 2 * sz) // East C1: Edobashi -> Kyobashi -> Ginza -> Shiodome
  addC1Run('x', 2 * sz, 2 * sx, -2 * sx) // South C1: Shiodome -> Hamazakibashi -> Kasumigaseki
  addC1Run('z', -2 * sx, 2 * sz, -2 * sz) // West C1: Kasumigaseki -> Miyakezaka -> Takebashi

  // Green Shuto C1 bilingual route shields mounted on the overhead viaduct sides at key avenues
  const c1ShieldMat = basic(0xffffff, decal('C1  首都高  INNER LOOP', '#0c5c40', '#f6fff8', 512, 112))
  c1ShieldMat.side = T.DoubleSide
  for (const [lx, lz, rotY] of [
    [0, -2 * sz, 0],
    [0, 2 * sz, PI],
    [2 * sx, 0, -PI / 2],
    [-2 * sx, 0, PI / 2],
  ]) {
    const q = city.world(lx, lz)
    const sign = mesh(scene, new T.PlaneGeometry(8.2, 1.8), c1ShieldMat, q.x, 9.75 + elevation(q.x, q.z), q.z)
    sign.rotation.y = rotY
    sign.position.x += Math.sin(rotY) * 6.9
    sign.position.z += Math.cos(rotY) * 6.9
  }

  // Animated overhead Shuto C1 traffic light markers gliding on the elevated deck (16 cars, 1 InstancedMesh).
  const c1Cars = new T.InstancedMesh(new T.BoxGeometry(1.7, 0.48, 3.6), basic(0xffffff), 16)
  c1Cars.frustumCulled = false
  for (let i = 0; i < 16; i++) c1Cars.setColorAt(i, new T.Color(i % 2 ? 0xffe4b4 : 0xff3b3b))
  scene.add(c1Cars)
  const c1Obj = new T.Object3D()

  return (t) => {
    // Yamanote / Chuo commuter train crossing Kanda/Ochanomizu north of Imperial Palace
    const pass = (t + 1.9) % 16
    const offset = 36 - pass * 21
    yamanote.position.set(
      kandaPose.x + cos(kandaPose.yaw) * offset,
      elevation(kandaPose.x, kandaPose.z),
      kandaPose.z + sin(kandaPose.yaw) * offset,
    )
    yamanote.rotation.y = -kandaPose.yaw
    yamanote.visible = pass < 7

    // Articulated Shinkansen bullet train curving smoothly along the Marunouchi/Yurakucho brick viaduct (lx = 64)
    const shPass = (t * 0.72 + 4.0) % 24
    const shHeadZ = 420 - shPass * 52
    for (let i = 0; i < shCars.length; i++) {
      const cz = shHeadZ + i * 18
      const car = shCars[i]
      car.visible = cz > -378 && cz < 378
      if (!car.visible) continue
      const a = city.world(64, cz - 2),
        b = city.world(64, cz + 2),
        mid = city.world(64, cz)
      car.position.set(mid.x, elevation(mid.x, mid.z), mid.z)
      car.rotation.y = Math.atan2(b.x - a.x, b.z - a.z)
    }

    // Overhead C1 expressway traffic ribbons
    if (c1Segs.length) {
      for (let i = 0; i < 16; i++) {
        const dir = i % 2 ? 1 : -1
        const prog = (((i / 16) + dir * t * 0.022) % 1 + 1) % 1
        const f = prog * c1Segs.length
        const idx = Math.floor(f) % c1Segs.length
        const u = f - Math.floor(f)
        const seg = c1Segs[idx]
        const x = seg.a.x + (seg.b.x - seg.a.x) * u
        const z = seg.a.z + (seg.b.z - seg.a.z) * u
        const rotY = seg.rotY + (dir < 0 ? PI : 0)
        const lane = dir * 3.1
        const cx = x + lane * seg.nx,
          cz = z + lane * seg.nz
        c1Obj.position.set(cx, 10.65 + elevation(cx, cz), cz)
        c1Obj.rotation.set(0, rotY, 0)
        c1Obj.updateMatrix()
        c1Cars.setMatrixAt(i, c1Obj.matrix)
      }
      c1Cars.instanceMatrix.needsUpdate = true
    }
  }
}

function skylineWheel(scene, x, z, night) {
  const pivot = new T.Group()
  pivot.position.set(x, 47, z)
  scene.add(pivot)
  const rods = instances(pivot, new T.BoxGeometry(), basic(0xffffff))
  for (let i = 0; i < 48; i++) {
    const a = (i * PI) / 24
    rods(0xffe8ca, 39 * cos(a), 39 * sin(a), 0, 0.48, 5.2, 0.48, 0, a)
    rods(i % 2 ? 0xc5f1fa : 0xff605c, 20 * cos(a), 20 * sin(a), 0, 39, 0.15, 0.15, 0, a)
    if (i % 2 === 0) rods(i % 4 ? 0xff4343 : 0xffc633, 39 * cos(a), 39 * sin(a), 0, 3.5, 2.5, 3.2)
  }
  rods.flush()
  for (const s of [-1, 1]) {
    const foot = mesh(
      scene,
      new T.BoxGeometry(2.4, 51, 3),
      new T.MeshLambertMaterial({ color: night ? 0xbbeeff : 0xe8ded4 }),
      x + s * 8,
      23,
      z - 2,
    )
    foot.rotation.z = s * 0.34
  }
  return (t) => (pivot.rotation.z = t * 0.048)
}

function buildTokyoBayTunnel(scene, city, tileMat, concreteMat) {
  const pts = city.path.filter((p) => city.bypassTunnel(p.s))
  if (pts.length < 2) return
  const buildTube = (profile, mat, uvScaleX, uvScaleZ) => {
    const width = profile.length
    const verts = [],
      indices = [],
      uvs = []
    for (const p of pts) {
      for (let i = 0; i < width; i++) {
        const [ox, oy] = profile[i]
        const k = verts.length / 3
        const wx = p.x + ox * cos(p.yaw),
          wz = p.z + ox * sin(p.yaw)
        verts.push(wx, (p.y || 0) + oy + elevation(wx, wz), wz)
        uvs.push((i / (width - 1)) * uvScaleX, p.s * uvScaleZ)
        if (k >= width && i) indices.push(k - width - 1, k - width, k - 1, k - 1, k - width, k)
      }
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
    g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
    g.setIndex(indices)
    g.computeVertexNormals()
    mesh(scene, g, mat).receiveShadow = true
  }
  // Inner ceramic-tiled vault (BackSide faces inward toward drivers)
  const arch = [
    [-10.2, -0.4],
    [-10.2, 4.2],
  ]
  for (let j = 0; j <= 10; j++) {
    const a = (PI * j) / 10
    arch.push([-10.2 * cos(a), 4.2 + 4.8 * sin(a)])
  }
  arch.push([10.2, -0.4])
  tileMat.side = T.BackSide
  buildTube(arch, tileMat, 5, 0.22)

  // Outer precast concrete immersed-tube casing (FrontSide faces outward over Tokyo Bay)
  const outerArch = [
    [-11.15, -1.6],
    [-11.15, 4.4],
  ]
  for (let j = 0; j <= 10; j++) {
    const a = (PI * j) / 10
    outerArch.push([-11.15 * cos(a), 4.4 + 5.45 * sin(a)])
  }
  outerArch.push([11.15, -1.6])
  const outerConcrete = concreteMat.clone()
  outerConcrete.color = new T.Color(0x8c949e)
  outerConcrete.side = T.FrontSide
  buildTube(outerArch, outerConcrete, 3, 0.14)

  // Sculpted 3D precast concrete portal collars & bilingual green tunnel name headers at both ends
  const portalMat = concreteMat.clone()
  portalMat.color = new T.Color(0xb2b8c2)
  portalMat.side = T.FrontSide
  const signMat = basic(0xffffff, decal('TOKYO BAY TUNNEL · 東京湾トンネル', '#0a563d', '#f4fff7', 1024, 144))
  for (const [p, outDir] of [
    [pts[0], -1],
    [pts[pts.length - 1], 1],
  ]) {
    const collar = new T.Group()
    collar.position.set(p.x, (p.y || 0) + elevation(p.x, p.z), p.z)
    collar.rotation.set(atan(p.grade || 0), -p.yaw, 0, 'YXZ')
    scene.add(collar)
    // Left & right thick concrete portal wing piers seating cleanly into the seawalls
    for (const side of [-1, 1]) {
      mesh(collar, new T.BoxGeometry(2.3, 11.4, 2.8), portalMat, side * 11.2, 4.9, 0)
    }
    // Thick overhead concrete portal lintel & coping beam framing the arch crown
    mesh(collar, new T.BoxGeometry(24.7, 2.4, 2.8), portalMat, 0, 9.8, 0)
    mesh(collar, new T.BoxGeometry(25.3, 0.45, 3.1), new T.MeshLambertMaterial({ color: 0x626b78 }), 0, 11.1, 0)
    // Bilingual green tunnel portal sign mounted proud on the approaching exterior face
    const plaque = mesh(collar, new T.PlaneGeometry(12.2, 1.7), signMat, 0, 9.8, -outDir * 1.48)
    if (outDir > 0) plaque.rotation.y = PI
  }
}

export function district(scene, sim, roadMat, glow, leaves) {
  const city = sim.city,
    { coast, ds } = city
  const add = instances(scene, new T.BoxGeometry(), new T.MeshLambertMaterial())
  const lit = instances(scene, new T.BoxGeometry(), basic(0xffffff))
  const concreteMat = !coast
    ? new T.MeshLambertMaterial({ map: loadTokyoTex('tokyo-concrete', 2, 1), side: T.DoubleSide })
    : null
  const tileMat = !coast
    ? new T.MeshLambertMaterial({ map: loadTokyoTex('tokyo-tile', 4, 2), color: 0xd0d4da, side: T.DoubleSide })
    : null
  const brickMat = !coast
    ? new T.MeshLambertMaterial({ map: loadTokyoTex('tokyo-brick', 3, 2) })
    : null
  const concreteAdd = !coast ? instances(scene, new T.BoxGeometry(), concreteMat) : null
  const brickAdd = !coast ? instances(scene, new T.BoxGeometry(), brickMat) : null
  const verts = [],
    uv = []
  const sign = instances(
    scene,
    new T.PlaneGeometry(),
    new T.MeshBasicMaterial({ map: decal('❯❯', '#121724', '#ffe646', 256, 128), side: T.DoubleSide }),
  )
  for (let i = 0; i < city.path.length; i++) {
    const point = city.path[i],
      s = point.s,
      py = point.y || 0,
      rx = atan(point.grade || 0)
    const yaw = -point.yaw
    const inTunnel = !coast && city.bypassTunnel(s)
    const onFlyover = !coast && py > 1.4
    for (const side of [-1, 1]) {
      const a = city.at(s, 10 * side)
      // Overlap the grid only at the two junctions.
      const overlap = Math.max(0, Math.min(1, (16 - Math.min(s, city.length - s)) / 6))
      verts.push(a.x, py - 0.009 * overlap, a.z)
      uv.push(((side + 1) * 5) / (city.X + 10), s / (2 * (city.Z + 10)))
      if (s <= 9 || city.length - s <= 9) continue
      const b = city.at(s, 9.98 * side),
        c = city.at(s, 8.85 * side)
      add(0x484f5c, b.x, py + 0.43, b.z, 0.3, 0.86, ds + 1.52, yaw, 0, rx, false)
      add(0x98a6b8, b.x, py + 0.91, b.z, 0.45, 0.18, ds + 1.6, yaw, 0, rx, false)
      add(i % 5 ? 0xf7f5df : 0xff832f, c.x, py + 0.014, c.z, 0.16, 0.027, ds + 1, yaw, 0, rx, true)
      if (i % 3 === 0)
        lit(
          coast ? 0xffdf95 : inTunnel ? 0xffa03b : 0xffd27d,
          b.x,
          py + 1.08,
          b.z,
          0.42,
          0.16,
          0.25,
          yaw,
          0,
          rx,
          false,
        )
      // Tunnel LED ceiling tubes & amber side safety beacons inside Tokyo Bay Submerged Tunnel
      if (inTunnel) {
        lit(0xe89238, b.x, py + 1.42, b.z, 0.14, 0.14, ds + 0.4, yaw, 0, rx, false)
        if (i % 3 === 0) {
          const ceilPos = city.at(s, 5.2 * side)
          lit(0xfff1cf, ceilPos.x, py + 7.55, ceilPos.z, 0.36, 0.14, 4.4, yaw, 0, rx, false)
        }
      } else if (i % 12 === 0) {
        add(0x454755, b.x, py + 4.5, b.z, 0.15, 9, 0.15, yaw, 0, 0, false)
        const h = city.at(s, 8.74 * side)
        add(0x58718c, h.x, py + 9, h.z, 2.7, 0.17, 0.26, yaw, 0, 0, false)
        lit(coast ? 0xffedbb : 0xffe4b8, h.x, py + 8.9, h.z, 2.6, 0.13, 0.47, yaw, 0, 0, false)
      }
      // Flyover acoustic noise walls & concrete bridge deck edge beams
      if (onFlyover) {
        add(0x5d6778, b.x, py + 1.48, b.z, 0.22, 1.05, ds + 1.3, yaw, 0, rx, false)
      }
      // Concrete seawall retaining embankments flanking the submerged Tokyo Bay Tunnel approach troughs
      if (!coast && !onFlyover && !inTunnel && py < -0.15 && concreteAdd) {
        const wallH = Math.max(2.0, -py + 1.4)
        const rb = city.at(s, 10.6 * side)
        concreteAdd(0xbec4ce, rb.x, py + wallH * 0.5 - 0.4, rb.z, 1.1, wallH, ds + 1.2, yaw, 0, rx, false)
      }
      const next = city.at(s + 9)
      const bend = sin(next.yaw - point.yaw)
      if (!inTunnel && i % 3 === 0 && bend * side < -0.12) {
        sign(0xffffff, b.x, py + 1.76, b.z, 2.3, 1.14, 1, yaw + (side > 0 ? PI : 0), 0, 0, false)
      }
    }
    // Concrete viaduct/causeway underside slab (seated safely 0.40 m below road with tilt=true so it NEVER clips through undulating asphalt)
    const overWaterDeck = !coast && !inTunnel && py > -0.25 && point.x > city.X + 14
    if (overWaterDeck && concreteAdd) {
      concreteAdd(0xcbd0d8, point.x, py - 1.05, point.z, 20.6, 1.3, ds + 1.4, yaw, 0, rx, true)
      if (i % 8 === 0 && point.x > city.X + 18) {
        const pierH = Math.max(2.6, py + 3.2)
        concreteAdd(0xbac0ca, point.x, py - 1.5 - pierH * 0.5, point.z, 3.2, pierH, 2.6, yaw, 0, 0, false)
        concreteAdd(0xc8ced6, point.x, py - 1.75, point.z, 15.6, 1.0, 2.4, yaw, 0, 0, false)
      }
      // Iconic Kachidoki / Rainbow Bridge steel towers & crossbeams framing the Sumida main channel span
      if (onFlyover && (i === 138 || i === 198)) {
        for (const side of [-1, 1]) {
          const tp = city.at(s, side * 11.4)
          add(0xdce2ea, tp.x, py + 14.5, tp.z, 1.8, 36, 2.4, yaw, 0, 0, false)
          lit(0xff4242, tp.x, py + 32.8, tp.z, 0.7, 0.7, 0.7, yaw, 0, 0, false)
        }
        add(0xdce2ea, point.x, py + 28.5, point.z, 24.4, 1.6, 2.0, yaw, 0, 0, false)
        add(0xd0d8e2, point.x, py + 18.5, point.z, 24.4, 1.1, 1.6, yaw, 0, 0, false)
      }
    }
    if (s > 10 && s < city.length - 10) {
      for (const n of [-0.12, 0.12]) {
        const q = city.at(s, n)
        add(0xf8ab32, q.x, py + 0.015, q.z, 0.09, 0.021, ds + 0.1, yaw, 0, rx, true)
      }
      if (i % 3 === 0)
        for (const n of [-4.45, 4.45]) {
          const q = city.at(s, n)
          add(0xf7f6eb, q.x, py + 0.015, q.z, 0.135, 0.021, 3.5, yaw, 0, rx, true)
        }
    }
  }
  if (!coast && tileMat && concreteMat) {
    buildTokyoBayTunnel(scene, city, tileMat, concreteMat)
    // Green bilingual Shuto Bayshore overhead highway gantries (back-to-back single-sided decals so text is never mirrored)
    const gantryBackMat = new T.MeshLambertMaterial({ color: 0x24303a })
    for (const [sGantry, label] of [
      [185, '↑  BAYSHORE FLYOVER · 湾岸線'],
      [815, '↑  TOKYO BAY TUNNEL · 東京湾'],
      [city.length - 125, '↑  SHINBASHI · C1 銀座'],
    ]) {
      const q = city.at(sGantry)
      const qy = (q.y || 0) + elevation(q.x, q.z)
      const gGrp = new T.Group()
      gGrp.position.set(q.x, qy + 7.2, q.z)
      gGrp.rotation.y = -q.yaw
      scene.add(gGrp)
      mesh(gGrp, new T.BoxGeometry(14.5, 2.2, 0.22), gantryBackMat, 0, 0, 0)
      const faceMat = basic(0xffffff, decal(label, '#0a563d', '#f4fff7', 1024, 160))
      mesh(gGrp, new T.PlaneGeometry(14.4, 2.1), faceMat, 0, 0, 0.13)
      const rear = mesh(gGrp, new T.PlaneGeometry(14.4, 2.1), faceMat, 0, 0, -0.13)
      rear.rotation.y = PI
      for (const side of [-1, 1]) {
        const p = city.at(sGantry, side * 10.1)
        add(0x6d7785, p.x, (q.y || 0) + 4.1, p.z, 0.34, 8.2, 0.34, -q.yaw, 0, 0, false)
      }
      add(0x6d7785, q.x, (q.y || 0) + 8.3, q.z, 20.6, 0.32, 0.34, -q.yaw, 0, 0, false)
    }
  }
  function foliage(x, y, z, i) {
    if (!city.clearForTree(x, z)) return
    if (!foliage.trees) foliage.trees = instances(scene, new T.PlaneGeometry(1, 1, 1, 5), leaves)
    foliage.trees(i % 5 ? 0xaa92bd : 0xffb3cc, x, y, z, 1.2 * y, 2 * y, 1)
  }
  foliage.trees?.flush()
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  drapeRoad(g)
  roadMat.side = T.DoubleSide
  mesh(scene, g, roadMat).receiveShadow = true
  const animate = coast
    ? skylineWheel(scene, city.X + 163, -321, false)
    : tokyoRailAndC1(scene, city, add, lit, concreteAdd, brickAdd)
  if (coast) {
    const x = city.X + 163
    add(0x484251, x, 0, -321, 128, 2.8, 36)
    for (let i = -5; i <= 5; i++) {
      add(0x835f5b, x + 11 * i, 3, -308, 9, 5, 7)
      add(i % 2 ? 0xe87262 : 0x2a808a, x + 11 * i, 6, -308, 10, 0.8, 8)
      lit(0xffe4ab, x + 11 * i, 3, -304, 7, 2.5, 0.15)
    }
  } else {
    // Sumida / Odaiba waterfront skyline beyond the Tokyo Bay channel
    for (let i = 0; i < 64; i++) {
      const x = city.X + 548 + sin(i * 73) * 58,
        z = -410 + i * 13.5,
        h = 44 + 106 * (0.5 + 0.5 * cos(i * 19))
      add(0x1f2a3e, x, h / 2 - 1.5, z, 24, h, 22, 0, 0, 0, false)
      for (let j = 8; j < h; j += 8) lit(j % 2 ? 0xffc684 : 0xaad4ff, x - 12.1, j - 1.5, z, 0.14, 0.66, 18, 0, 0, 0, false)
    }
    // Iconic Tokyo Skytree landmark rising northeast across the Sumida River
    const stX = city.X + 585,
      stZ = -265
    add(0xdbe3ee, stX, 55, stZ, 16, 110, 16, 0, 0, 0, false)
    add(0xe6edf5, stX, 145, stZ, 10.5, 85, 10.5, 0, 0, 0, false)
    add(0xd4dee9, stX, 142, stZ, 22, 9, 22, 0, 0, 0, false) // Tembo Deck
    lit(0xa4d4ff, stX, 142, stZ, 22.4, 2.2, 22.4, 0, 0, 0, false)
    add(0xeaf0f6, stX, 220, stZ, 5.2, 72, 5.2, 0, 0, 0, false)
    lit(0xff384c, stX, 258, stZ, 1.4, 8, 1.4, 0, 0, 0, false)

    // Iconic red-and-white Tokyo Tower landmark rising in Shiba south-west of Kasumigaseki
    const ttX = -210,
      ttZ = city.Z + 128
    for (const [y0, w0, h0, col] of [
      [18, 28, 36, 0xd83226],
      [50, 19, 28, 0xf2f2ee],
      [76, 13, 24, 0xd83226],
      [98, 16, 8, 0xf2f2ee], // Main Observatory Deck
      [120, 7.5, 36, 0xd83226],
      [148, 4.5, 22, 0xf2f2ee],
      [168, 2.2, 20, 0xd83226],
    ]) {
      add(col, ttX, y0, ttZ, w0, h0, w0, 0, 0, 0, false)
    }
    lit(0xffb452, ttX, 98, ttZ, 16.5, 2.6, 16.5, 0, 0, 0, false)
    lit(0xff8e3c, ttX, 50, ttZ, 19.4, 1.2, 19.4, 0, 0, 0, false)
    lit(0xff2c2c, ttX, 180, ttZ, 1.2, 4.5, 1.2, 0, 0, 0, false)
  }
  add.flush()
  lit.flush()
  sign.flush()
  concreteAdd?.flush()
  brickAdd?.flush()
  const markers = eventMarkers(scene, sim, glow)
  return (t) => {
    animate(t)
    markers()
  }
}

// Freestanding illuminated pylons leave the driver's sight line open.
function eventMarkers(scene, sim, glow) {
  const gate = new T.Group()
  scene.add(gate)
  const metal = new T.MeshStandardMaterial({ color: 0x19252f, roughness: 0.34, metalness: 0.52 })
  const light = basic(0xc0ff23)
  for (const side of [-1, 1]) {
    mesh(gate, new T.BoxGeometry(0.32, 4.5, 0.32), metal, side * 9.24, 2.25, 0)
    mesh(gate, new T.BoxGeometry(0.34, 3.8, 0.34), light, side * 9.24, 2.53, 0)
    const halo = new T.Sprite(
      new T.SpriteMaterial({
        map: glow,
        transparent: true,
        opacity: 0.48,
        blending: T.AdditiveBlending,
        depthWrite: false,
        color: 0xd5ff82,
      }),
    )
    halo.position.set(side * 9.24, 4.48, 0)
    halo.scale.set(3.6, 3.6, 1)
    gate.add(halo)
    const flag = mesh(
      gate,
      new T.PlaneGeometry(1.27, 3.25),
      basic(0xffffff, decal('❯', '#0e1a23', '#beff33', 128, 320)),
      side * 8.64,
      2.86,
      0,
    )
    flag.material.side = T.DoubleSide
    if (side > 0) flag.rotation.y = PI
  }
  const banners = ['SPEED TRAP', 'CHECKPOINT', 'FINISH'].map((name) => {
    const ribbon = mesh(
      gate,
      new T.PlaneGeometry(7.8, 1.04),
      basic(0xffffff, decal(name, '#08101c', name === 'SPEED TRAP' ? '#ffbd48' : '#c0ff23', 768, 104)),
      0,
      5.22,
      0,
    )
    ribbon.material.side = T.DoubleSide
    return ribbon
  })
  const guide = texture(64, 64, (c) => {
    c.fillStyle = '#ffffff'
    c.beginPath()
    c.moveTo(0, 31)
    c.lineTo(32, 3)
    c.lineTo(64, 31)
    c.lineTo(64, 57)
    c.lineTo(32, 29)
    c.lineTo(0, 57)
    c.fill()
  })
  const path = new T.InstancedMesh(
    new T.PlaneGeometry(1.5, 2.4),
    new T.MeshBasicMaterial({ map: guide, transparent: true, depthWrite: false, opacity: 0.68 }),
    24,
  )
  const point = new T.Object3D(),
    cool = new T.Color(0x74f8ff),
    hot = new T.Color(0xff3b19),
    warm = new T.Color(0xffc438)
  path.frustumCulled = false
  scene.add(path)
  return () => {
    const { gate: g, run } = sim.challenges
    gate.visible = !!g
    path.visible = !!(g && run)
    if (!g) return
    gate.position.set(g.x, (g.y || 0) + elevation(g.x, g.z), g.z)
    const route = run?.event.route || sim.city
    gate.rotation.y = -g.yaw
    const kind = run?.gates
      ? run.index === run.gates.length - 1
        ? 2
        : 1
      : run?.event.id === 'sprint'
        ? run.index === 11
          ? 2
          : 1
        : 0
    light.color.set(kind ? 0xc0ff23 : 0xffbe36)
    banners.forEach((o, i) => (o.visible = i === kind))
    if (!path.visible) return
    const a = route.nearest(sim.p.x, sim.p.z)
    const last =
      run.finish || (run.event.id === 'trap' ? (sim.city.coast ? 185 : 152) : sim.city.length - 25)
    path.count = 0
    for (let s = Math.ceil((a.s + 4) / 6) * 6; s < Math.min(last, a.s + 144); s += 6) {
      const q = route.at(s)
      roadPose(q, q, false, q)
      point.position.set(q.x, q.y + 0.046, q.z)
      point.rotation.set(Math.atan(q.grade), -q.yaw, q.bank, 'YXZ')
      point.rotateX(-PI / 2)
      point.updateMatrix()
      const bend = abs(sin(route.at(s + 12).yaw - route.at(s - 8).yaw)) / 20
      const load = (sim.p.speed ** 2 * bend) / (8.1 * (1 - 0.115 * sim.climate.wet))
      path.setColorAt(path.count, load > 1 ? hot : load > 0.72 ? warm : cool)
      path.setMatrixAt(path.count++, point.matrix)
    }
    if (path.instanceColor) path.instanceColor.needsUpdate = true
    path.instanceMatrix.needsUpdate = true
  }
}
