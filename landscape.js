import { drapeRoad } from './roadmesh.js'
import { elevation, groundInstance } from './elevation.js'
import * as T from './vendor/three.module.min.js'
import { texture, mesh, decal, basic } from './vehicles.js'
import { random } from './simulation.js'
const { PI, sin, cos } = Math
// A continuous ribbon shares the same cross sections as the collision rail.
function ribbon(parent, points, profile, material, sx = 1, sz = 1) {
  const vertices = [],
    indices = [],
    uv = []
  const width = profile.length
  for (const p of points) {
    for (let i = 0; i < width; i++) {
      let [x, y] = profile[i]
      if (typeof y === 'function') y = y(p)
      const k = vertices.length / 3
      const wx = p.x + x * cos(p.yaw),
        wz = p.z + x * sin(p.yaw)
      vertices.push(wx, p.y + y + (material.userData.asphalt ? 0 : elevation(wx, wz)), wz)
      uv.push((i / (width - 1)) * sx, p.s * sz)
      if (k >= width && i) indices.push(k - width - 1, k - width, k - 1, k - 1, k - width, k)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  if (material.userData.asphalt) drapeRoad(g)
  else {
    g.setIndex(indices)
    g.computeVertexNormals()
  }
  mesh(parent, g, material).receiveShadow = true
}
function batch(group, g, mat, cast = false) {
  const transforms = [],
    o = new T.Object3D()
  function add(q, offset, w, h, d, color, tilt = 0) {
    o.position.set(q.x, q.y + offset, q.z)
    o.scale.set(w, h, d)
    o.rotation.set(Math.atan(q.grade || 0), -q.yaw, tilt, 'YXZ')
    o.updateMatrix()
    groundInstance(o.matrix, false, offset < 0.25)
    transforms.push([o.matrix.clone(), new T.Color(color)])
  }
  add.finish = () => {
    if (!transforms.length) return
    const m = new T.InstancedMesh(g, mat, transforms.length)
    transforms.forEach(([t, c], i) => {
      m.setMatrixAt(i, t)
      m.setColorAt(i, c)
    })
    m.castShadow = cast
    m.receiveShadow = !!mat.isMeshLambertMaterial
    group.add(m)
  }
  return add
}
export function landscape(scene, sim, asphalt, glow) {
  const { city } = sim,
    r = city.region,
    rand = random(817),
    chunks = []
  const box = new T.BoxGeometry(),
    solid = new T.MeshLambertMaterial(),
    bright = basic(0xffffff)
  const steel = new T.MeshLambertMaterial({ color: 0x747c82, side: T.DoubleSide })
  const loader = new T.TextureLoader()
  const loadTokyoTex = (file, rx = 1, ry = 1) => {
    const t = loader.load('assets/' + file + '.webp')
    t.colorSpace = T.SRGBColorSpace
    t.wrapS = t.wrapT = T.RepeatWrapping
    t.repeat.set(rx, ry)
    t.anisotropy = 4
    return t
  }
  const lining = city.coast
    ? texture(512, 512, (c) => {
        c.fillStyle = '#464850'
        c.fillRect(0, 0, 512, 512)
        for (let i = 0; i < 12500; i++) {
          c.fillStyle = rand() < 0.5 ? '#0002' : '#fff1'
          c.fillRect(rand() * 512, rand() * 512, 2, 3)
        }
        for (let i = 0; i < 512; i += 64) {
          c.fillStyle = '#11141b'
          c.fillRect(i, 0, 3, 512)
        }
        c.fillStyle = '#181b23'
        c.fillRect(0, 0, 512, 5)
      })
    : loadTokyoTex('tokyo-tile', 4, 2)
  lining.wrapT = T.RepeatWrapping
  const tunnel = new T.MeshLambertMaterial({
    map: lining,
    color: city.coast ? 0xffffff : 0xc8ccd2,
    side: T.DoubleSide,
  })
  const concreteMat = !city.coast
    ? new T.MeshLambertMaterial({ map: loadTokyoTex('tokyo-concrete', 2, 1), color: 0xbac0c8 })
    : null
  const grassMap = texture(512, 512, (c) => {
    c.fillStyle = '#858349'
    c.fillRect(0, 0, 512, 512)
    for (let i = 0; i < 90000; i++) {
      c.fillStyle = rand() < 0.5 ? '#25361166' : '#d6c77066'
      c.fillRect(rand() * 512, rand() * 512, rand() * 3, rand() * 6)
    }
  })
  grassMap.wrapT = grassMap.wrapS = T.RepeatWrapping
  const field = new T.MeshLambertMaterial({ map: grassMap, side: T.DoubleSide })
  const rock = new T.MeshLambertMaterial({ map: asphalt.map, color: 0xc8c0ae, side: T.DoubleSide })
  const pine = new T.TextureLoader().load('assets/trees.webp')
  pine.colorSpace = T.SRGBColorSpace
  pine.offset.x = 0.681
  pine.repeat.x = 0.318
  const trees = new T.MeshBasicMaterial({ map: pine, alphaTest: 0.52, side: T.DoubleSide })
  const wind = { value: 0 }
  trees.onBeforeCompile = (shader) => {
    shader.uniforms.tWind = wind
    shader.vertexShader =
      'uniform float tWind;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
   #include <begin_vertex>
   vec3 loc=instanceMatrix[3].xyz;
   transformed.x+=.013*uv.y*uv.y*sin(tWind*2.+loc.x*.38+loc.z*.23);
   `,
      )
  }
  const billboard = new T.PlaneGeometry(1, 1, 1, 4)
  const flare = new T.MeshBasicMaterial({
    map: glow,
    blending: T.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
  })
  const blades = [],
    bladeGeo = new T.CylinderGeometry(0.17, 1.1, 18, 6),
    rotorHub = new T.SphereGeometry(1.6, 10, 8)
  const column = new T.CylinderGeometry(0.88, 1.92, 56, 12),
    white = new T.MeshStandardMaterial({ color: 0xefece1 })
  const cropMap = texture(256, 256, (c) => {
    c.fillStyle = city.coast ? '#526425' : '#94913b'
    c.fillRect(0, 0, 256, 256)
    for (let i = 0; i < 256; i += 16) {
      c.fillStyle = '#312d1b94'
      c.fillRect(i, 0, 5, 256)
      c.fillStyle = '#ffdb575d'
      c.fillRect(i + 6, 0, 4, 256)
    }
    for (let i = 0; i < 4200; i++) {
      c.fillStyle = rand() > 0.5 ? '#393a1244' : '#e2dd882e'
      c.fillRect(rand() * 256, rand() * 256, 3, 3)
    }
  })
  cropMap.wrapS = cropMap.wrapT = T.RepeatWrapping
  cropMap.anisotropy = 4
  const crops = new T.MeshLambertMaterial({ map: cropMap, side: T.DoubleSide })
  const palm = pine.clone()
  palm.offset.x = 0.375
  palm.repeat.x = 0.3
  const palms = new T.MeshBasicMaterial({ map: palm, side: T.DoubleSide, alphaTest: 0.5 })
  const tint = new T.Color(0xffffff)
  const arch = [
    [-10, 0],
    [-10, 4],
  ]
  for (let j = 0; j <= 12; j++) {
    const a = (PI * j) / 12
    arch.push([-10 * cos(a), 4 + 5 * sin(a)])
  }
  arch.push([10, 0])
  // Cut a matching arch from both ends of the hillside and line the opening.
  const endWall = new T.Shape()
  endWall.moveTo(-44, -2)
  for (const [x, y] of arch) endWall.lineTo(x, y)
  for (const [x, y] of [
    [44, -2],
    [14, 12],
    [0, 16],
    [-14, 12],
    [-44, -2],
  ])
    endWall.lineTo(x, y)
  const wallGeo = new T.ShapeGeometry(endWall)
  const facing = new T.MeshLambertMaterial({ color: 0x777875, side: T.DoubleSide })
  const trim = new T.MeshLambertMaterial({ color: 0xbdb7ac })
  for (const [entry, exit] of r.tunnels) {
    for (const [t, dir] of [
      [entry, 1],
      [exit, -1],
    ]) {
      const q = r.path[Math.ceil((t * r.length) / r.ds) - (dir < 0 ? 1 : 0)]
      const face = mesh(scene, wallGeo, facing, q.x, q.y + elevation(q.x, q.z), q.z)
      face.rotation.y = -q.yaw
      for (let i = 1; i < arch.length; i++) {
        const [x, y] = arch[i - 1],
          [a, b] = arch[i],
          len = Math.hypot(a - x, b - y)
        if (!len) continue
        const tile = mesh(face, box, trim, (a + x) / 2, (y + b) / 2, 0.34 * dir)
        tile.scale.set(len + 0.05, 0.52, 0.92)
        tile.rotation.z = Math.atan2(b - y, a - x)
      }
    }
  }
  const panels = city.coast
    ? ['EXPRESSWAY', 'SUMMIT  TUNNEL', 'MOUNTAIN  PASS', 'VALLEY  FARMS', 'CITY  CENTRE']
    : ['SHUTO  ROUTE 4 · 新宿', 'CHIYODA  TUNNEL · 千代田', 'HAKONE  PASS · 箱根', 'TAMA  VALLEY · 多摩', 'CENTRAL  TOKYO · C1']
  const chunk = 112
  const range = (p) =>
    Math.max(0, Math.min(1, (p.s / r.length - 0.22) * 30, (0.69 - p.s / r.length) * 30))
  // Vary the silhouette and the cut face independently. Sample by distance
  // along the road so both ends of adjoining terrain sections match.
  const ridge = (p, phase) =>
    sin(0.049 * p.s + phase) + 0.48 * sin(0.14 * p.s - phase) + 0.23 * cos(0.39 * p.s + 2 * phase)
  const ledge = (p) => -1.8 + (15.3 + 4.5 * sin(p.s * 0.013 + 1) + 2.9 * ridge(p, 1)) * range(p)
  for (let start = 0; start < r.path.length - 1; start += chunk) {
    const group = new T.Group(),
      pts = r.path.slice(start, start + chunk + 1)
    chunks.push({ group, point: pts[pts.length >> 1] })
    scene.add(group)
    const coastal = city.coast && (pts[0].s / r.length < 0.215 || pts[0].s / r.length > 0.73)
    const add = batch(group, box, solid, true),
      paint = batch(group, box, solid),
      light = batch(group, box, bright),
      plant = batch(group, billboard, coastal ? palms : trees, true),
      shine = batch(group, billboard, flare),
      pier = concreteMat ? batch(group, box, concreteMat, true) : null
    const tree = (p, ...params) => {
      if (city.clearForTree(p.x, p.z)) plant(p, ...params)
    }
    if (pts[0].s / r.length > 0.68 && pts[0].s / r.length < 0.935) {
      for (const side of [-1, 1]) {
        const q = r.at(pts[0].s + 155, side * 68)
        mesh(group, column, white, q.x, q.y + 16, q.z)
        const head = new T.Group()
        head.position.set(q.x, q.y + 44, q.z)
        head.rotation.y = -q.yaw + 0.42 * side
        group.add(head)
        const rotor = new T.Group()
        head.add(rotor)
        rotor.position.z = 2.1
        mesh(rotor, rotorHub, white)
        for (let j = 0; j < 3; j++) {
          const a = (j * 2 * PI) / 3
          const blade = mesh(rotor, bladeGeo, white, -sin(a) * 9, cos(a) * 9, 0)
          blade.rotation.z = a
          blade.scale.z = 0.39
        }
        blades.push(rotor)
      }
    }
    const joint = (p) => -0.008 * Math.max(0, Math.min(1, (16 - Math.min(p.s, r.length - p.s)) / 6))
    ribbon(
      group,
      pts,
      [
        [-10, joint],
        [10, joint],
      ],
      asphalt,
      10 / (city.X + 10),
      1 / (2 * (city.Z + 10)),
    )
    const tunnelPts = pts.filter((p) => r.tunnel(p.s))
    if (tunnelPts.length > 1) ribbon(group, tunnelPts, arch, tunnel, 1, 0.125)
    for (const side of [-1, 1]) {
      const sidePts = pts.filter((q) => q.s > 9 && q.s < r.length - 9)
      ribbon(
        group,
        sidePts,
        [
          [side * 9.85, 0],
          [side * 9.85, 0.58],
          [side * 10, 0.66],
        ],
        steel,
      )
      const hill = (p) => sin(p.s * 0.013 + side) * 0.5 + 0.5
      const mountain = pts[0].s / r.length > 0.24 && pts[0].s / r.length < 0.67
      const rise = mountain && side === 1
      const ramp = (p) => (side === 1 ? range(p) : 0)
      ribbon(
        group,
        pts,
        [
          [side * 9.8, -0.035],
          [side * 16, -0.18],
          [side * 29, side === 1 ? ledge : -1.8],
          [side * 50, (p) => -5 + (29 + hill(p) * 16 + 6.2 * ridge(p, 2.8)) * ramp(p)],
          [side * 87, (p) => -13 + (50 + hill(p) * 34 + 9 * ridge(p, 4.5)) * ramp(p)],
        ],
        rise ? rock : field,
        rise ? 30 / (city.X + 10) : 8,
        rise ? 0.5 / (city.Z + 10) : 0.096,
      )
      if (pts[0].s / r.length > 0.7)
        ribbon(
          group,
          pts,
          [
            [side * 87, -13],
            [side * 114, (p) => 3 + hill(p) * 12],
            [side * 144, (p) => -p.y - 10],
          ],
          field,
          7,
          0.062,
        )
      if (pts[0].s / r.length > 0.7)
        ribbon(
          group,
          pts,
          [
            [side * 16, -0.13],
            [side * 29, -1.75],
            [side * 50, -4.95],
            [side * 87, -12.95],
          ],
          crops,
          5,
          0.08,
        )
      if (tunnelPts.length > 1)
        ribbon(
          group,
          tunnelPts,
          [
            [side * 44, -2],
            [side * 14, 12],
            [0, 16],
          ],
          rock,
          18 / (city.X + 10),
          0.5 / (city.Z + 10),
        )
    }
    for (const q of pts.slice(0, -1)) {
      const s = q.s,
        t = s / r.length,
        i = Math.round(s / r.ds),
        inside = r.tunnel(s)
      if (s < 11 || s > r.length - 11) continue
      for (const side of [-1, 1]) {
        const at = (x) => r.at(s, side * x)
        paint(at(0.115), 0.016, 0.105, 0.014, 3.12, 0xffb23e)
        paint(at(9), 0.016, 0.155, 0.015, 3.23, 0xf3f0e6)
        if (i % 3 === 0) paint(at(4.45), 0.018, 0.15, 0.015, 3.6, 0xfff9e3)
        if (i % 5 === 0) light(at(9.8), 0.7, 0.21, 0.14, 0.24, side < 0 ? 0xff4924 : 0xffefbf)
        if (inside) {
          light(at(9.89), 1.36, 0.15, 0.14, 3.15, 0xe4933c)
          if (i % 3 === 0) {
            light(at(6.7), 7.49, 0.38, 0.16, 5, 0xfff1c7)
            shine(at(6.7), 7.28, 4, 3, 1, 0xffb064)
            add(at(9.8), 2.2, 0.48, 4.4, 0.32, 0x21232d)
          }
          continue
        }
        if (i % 12 === 0 && t < 0.32) {
          add(at(10.3), 4.55, 0.15, 9.1, 0.15, 0x39434b)
          add(at(9), 9, 2.8, 0.13, 0.16, 0x566274)
          light(at(8.1), 8.86, 1.32, 0.17, 0.5, 0xffecc7)
          shine(at(8.1), 8.75, 7, 6, 1, 0xffca82)
        }
        // Shuto Route 4 urban expressway approach: sound walls & viaduct piers on Tokyo city entries
        if (!city.coast && (t < 0.18 || t > 0.88)) {
          if (i % 2 === 0) add(at(10.18), 1.48, 0.22, 1.65, 6.2, 0x798490)
          if (pier && i % 9 === 0 && q.y > 2.5) {
            const h = Math.min(24, q.y + 4)
            pier(at(6.5), -h * 0.5 - 0.5, 1.9, h, 2.2, 0xd4d8de)
          }
        }
        const curve = sin(r.at(s + 16).yaw - q.yaw)
        if (i % 4 === 0 && curve * side < -0.075) {
          add(at(9.88), 1.7, 1.8, 1.45, 0.14, 0x141619)
          for (const v of [-1, 1])
            light(at(9.87), 1.7 + 0.245 * v, 0.85, 0.18, 0.21, 0xffbc21, -side * v * 0.68)
        }
        if (rand() < (t > 0.71 ? 0.09 : coastal ? 0.28 : 0.6)) {
          const d = 12 + rand() * 7,
            h = (coastal ? 10 : 6) + rand() * 11
          const p = at(d)
          for (let k = 0; k < 2; k++)
            tree(
              { ...p, yaw: q.yaw + (k * PI) / 2 },
              h * 0.46,
              h * 0.83,
              h,
              1,
              rand() > 0.5 ? 0xc8ddbb : 0xa4b99c,
            )
        }
        if (side === 1 && range(q) > 0.4 && sin(i * 17.17) > 0.06) {
          const h = 9 + 4 * sin(i * 8.9)
          tree({ ...at(29), yaw: q.yaw + side * 1.4 }, ledge(q) + h * 0.42, h * 0.86, h, 1, 0x97b185)
        }
        if (t > 0.715 && t < 0.97) {
          const h = 13 + 7 * sin(i * 19 + side)
          tree({ ...at(106 + sin(i * 7) * 4), yaw: q.yaw + side * 1.3 }, h * 0.42 + 2, h, h, 1, 0x8caa6c)
          if (i % 2 === 0) tree({ ...at(42), yaw: q.yaw + side * 1.4 }, 0.67, 8.4, 9, 1, 0x84a46d)
        }
        if (t > 0.71 && i % 3 === 0) {
          add(at(11.15), 0.58, 0.15, 1.18, 0.15, 0x594630)
          for (const y of [0.44, 0.86]) add(at(11.15), y, 0.095, 0.1, 9.35, 0x96784e)
        }
      }
      if (t > 0.71 && i % 38 === 0) {
        const barn = r.at(s, 28)
        add(barn, 1.1, 11, 6, 18, i % 4 ? 0x914635 : 0xe5c79b)
        for (const side of [-1, 1]) add(r.at(s, 28 + side * 3), 5, 7, 0.35, 19, 0x493d3b, -side * 0.42)
        add(r.at(s, 22.46), 0.8, 0.12, 3, 3.5, 0x302722)
        light(r.at(s + 5, 22.42), 2.1, 0.18, 1.1, 1.9, 0xffde86)
      }
    }
    add.finish()
    paint.finish()
    light.finish()
    plant.finish()
    shine.finish()
    pier?.finish()
  }
  for (const [index, t] of [0.016, 0.242, 0.345, 0.728, 0.948].entries()) {
    const q = r.at(t * r.length)
    q.y += elevation(q.x, q.z)
    const board = mesh(
      scene,
      new T.BoxGeometry(14, 2.2, 0.23),
      basic(0xffffff, decal('↑  ' + panels[index], '#084e48', '#f3fff5', 1024, 160)),
      q.x,
      q.y + 7,
      q.z,
    )
    board.rotation.y = -q.yaw
    for (const side of [-1, 1]) {
      const b = r.at(t * r.length, side * 9.7)
      mesh(scene, new T.CylinderGeometry(0.12, 0.18, 8, 8), steel, b.x, q.y + 4, b.z)
    }
    mesh(scene, new T.BoxGeometry(19.7, 0.26, 0.27), steel, q.x, q.y + 8.1, q.z).rotation.y = -q.yaw
  }
  const ground = mesh(scene, new T.PlaneGeometry(5400, 5100), field, -city.X - 2700, -4, 0)
  ground.rotation.x = -PI / 2
  const uv = ground.geometry.attributes.uv
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 300, uv.getY(i) * 300)
  return () => {
    wind.value = sim.climate.time
    for (const [i, rotor] of blades.entries()) rotor.rotation.z = sim.time * (0.74 + 0.04 * (i % 3)) + i
    flare.opacity = sim.tunnel ? 0.18 : 0.26 * (1 - sim.climate.day)
    trees.color
      .set(0x424f68)
      .lerp(tint, sim.climate.day)
      .multiplyScalar(1 - 0.44 * sim.climate.cloud)
    palms.color.copy(trees.color)
    const density = scene.fog?.density || 0.0015
    const reach = Math.max(340, Math.min(820, 1.85 / density + 190))
    const reachSq = reach * reach
    for (const { point, group } of chunks) {
      const dx = sim.p.x - point.x,
        dz = sim.p.z - point.z
      group.visible = dx * dx + dz * dz < reachSq
    }
  }
}
