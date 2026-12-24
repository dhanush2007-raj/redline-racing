import { drapeRoad } from './roadmesh.js'
import { elevation, groundInstance, roadPose } from './elevation.js'
import * as T from './vendor/three.module.min.js'
import { mesh, basic, texture, decal } from './vehicles.js'
const { sin, cos, PI, abs } = Math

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
  let i = 0,
    j = 0
  for (const [k, [matrix, tint]] of items.entries()) {
    const g = slices[k]
    for (let a = 0; a < g.index.count; a++) index.setX(j++, i + g.index.getX(a))
    for (let a = 0; a < g.attributes.position.count; a++) {
      p.fromBufferAttribute(g.attributes.position, a).applyMatrix4(matrix)
      const { x, z } = city.world(p.x, p.z)
      position.setXYZ(i, x, p.y + elevation(x, z), z)
      color.setXYZ(i, tint.r, tint.g, tint.b)
      uv.setXY(i++, g.attributes.uv.getX(a), g.attributes.uv.getY(a))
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
  function add(color, x, y, z, w, h, d, yaw = 0, rz = 0) {
    temp.position.set(x, y, z)
    temp.rotation.set(0, yaw, rz, 'YXZ')
    temp.scale.set(w, h, d)
    temp.updateMatrix()
    if (parent.isScene) groundInstance(temp.matrix, false, y < 0.25)
    entries.push([temp.matrix.clone(), new T.Color(color)])
  }
  add.flush = () => {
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
function crossing(scene, city, add, lit) {
  const train = new T.Group()
  scene.add(train)
  const parts = instances(train, new T.BoxGeometry(), new T.MeshLambertMaterial())
  const windows = instances(train, new T.BoxGeometry(), basic(0xffffff))
  for (let i = 0; i < 7; i++) {
    const x = i * 15
    parts(0xaebdcc, x, 10, 0, 14.72, 3.2, 3)
    parts(0x10233c, x, 10.3, 0, 14.8, 1.45, 3.06)
    windows(0x38d9de, x, 9.32, 0, 14.76, 0.24, 3.12)
    for (let w = 0; w < 9; w++)
      windows(w % 4 ? 0xffdfad : 0xc1ddff, x - 6.4 + w * 1.6, 10.3, 0, 1.2, 1.02, 3.09)
    parts(0x141820, x, 8.1, 0, 13, 0.72, 2.7)
  }
  parts.flush()
  windows.flush()
  for (const z of [-93, 190]) {
    // Street-level spans between the shop fronts.
    const b = city.world(0, z)
    add(0x333646, b.x, 7.35, z, 29, 0.8, 5)
    for (const y of [7.6, 8.1]) add(0x485367, b.x, y, z, 29, 0.15, 5.36)
    for (const side of [-1, 1]) {
      add(0x52535f, b.x + side * 10.9, 3.5, z, 0.65, 7, 2)
      lit(0x55abc3, b.x, 7.13, z + side * 2.56, 28, 0.13, 0.1)
    }
  }
  return (t) => {
    const pass = (t + 1.9) % 16
    train.position.set(36 - pass * 21, 0, -93)
    train.visible = pass < 7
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
export function district(scene, sim, roadMat, glow, leaves) {
  const city = sim.city,
    { coast, ds } = city
  const add = instances(scene, new T.BoxGeometry(), new T.MeshLambertMaterial())
  const lit = instances(scene, new T.BoxGeometry(), basic(0xffffff))
  const verts = [],
    uv = []
  const sign = instances(
    scene,
    new T.PlaneGeometry(),
    new T.MeshBasicMaterial({ map: decal('❯❯', '#121724', '#ffe646', 256, 128), side: T.DoubleSide }),
  )
  for (let i = 0; i < city.path.length; i++) {
    const point = city.path[i],
      s = point.s
    const yaw = -point.yaw
    for (const side of [-1, 1]) {
      const a = city.at(s, 10 * side)
      // Overlap the grid only at the two junctions.
      const overlap = Math.max(0, Math.min(1, (16 - Math.min(s, city.length - s)) / 6))
      verts.push(a.x, -0.009 * overlap, a.z)
      uv.push(((side + 1) * 5) / (city.X + 10), s / (2 * (city.Z + 10)))
      if (s <= 9 || city.length - s <= 9) continue
      const b = city.at(s, 9.98 * side),
        c = city.at(s, 8.85 * side)
      add(0x484f5c, b.x, 0.43, b.z, 0.3, 0.86, ds + 1.52, yaw)
      add(0x98a6b8, b.x, 0.91, b.z, 0.45, 0.18, ds + 1.6, yaw)
      add(i % 5 ? 0xf7f5df : 0xff832f, c.x, 0.012, c.z, 0.16, 0.027, ds + 1, yaw)
      if (i % 3 === 0) lit(coast ? 0xffdf95 : 0x55caff, b.x, 1.08, b.z, 0.42, 0.16, 0.25, yaw)
      if (i % 12 === 0) {
        add(0x454755, b.x, 4.5, b.z, 0.15, 9, 0.15, yaw)
        const h = city.at(s, 8.74 * side)
        add(0x58718c, h.x, 9, h.z, 2.7, 0.17, 0.26, yaw)
        lit(coast ? 0xffedbb : 0xb7ecff, h.x, 8.9, h.z, 2.6, 0.13, 0.47, yaw)
      }
      const next = city.at(s + 9)
      const bend = sin(next.yaw - point.yaw)
      if (i % 3 === 0 && bend * side < -0.12) {
        sign(0xffffff, b.x, 1.76, b.z, 2.3, 1.14, 1, yaw + (side > 0 ? PI : 0))
      }
      if (!coast && i % 2 === 0) {
        const t = city.at(s, side * (18 + 4 * sin(i)))
        if (abs(city.nearest(t.x, t.z).offset) > 12 && t.x > city.X + 14) {
          const crown = city.at(s, side * (19 + 4 * sin(i)))
          foliage(crown.x, 6 + 2 * sin(i), crown.z, i)
        }
      }
    }
    if (s > 10 && s < city.length - 10) {
      for (const n of [-0.12, 0.12]) {
        const q = city.at(s, n)
        add(0xf8ab32, q.x, 0.01, q.z, 0.09, 0.021, ds + 0.1, yaw)
      }
      if (i % 3 === 0)
        for (const n of [-4.45, 4.45]) {
          const q = city.at(s, n)
          add(0xf7f6eb, q.x, 0.01, q.z, 0.135, 0.021, 3.5, yaw)
        }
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
  const animate = coast ? skylineWheel(scene, city.X + 163, -321, false) : crossing(scene, city, add, lit)
  if (coast) {
    const x = city.X + 163
    add(0x484251, x, 0, -321, 128, 2.8, 36)
    for (let i = -5; i <= 5; i++) {
      add(0x835f5b, x + 11 * i, 3, -308, 9, 5, 7)
      add(i % 2 ? 0xe87262 : 0x2a808a, x + 11 * i, 6, -308, 10, 0.8, 8)
      lit(0xffe4ab, x + 11 * i, 3, -304, 7, 2.5, 0.15)
    }
  } else {
    for (let i = 0; i < 86; i++) {
      const x = city.X + 492 + sin(i * 73) * 65,
        z = -426 + i * 10,
        h = 46 + 103 * (0.5 + 0.5 * cos(i * 19))
      add(0x19243b, x, h / 2, z, 25, h, 23)
      for (let j = 6; j < h; j += 7) lit(j % 2 ? 0xffbd72 : 0x45bfff, x - 12.57, j, z, 0.14, 0.66, 19)
    }
  }
  add.flush()
  lit.flush()
  sign.flush()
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
