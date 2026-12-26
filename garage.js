import { cockpit } from './cockpit.js'
import * as T from './vendor/three.module.min.js'
import { GLTFLoader } from './vendor/GLTFLoader.js'
import { MeshoptDecoder } from './vendor/meshopt_decoder.module.js'
import { decal, mesh, basic } from './vehicles.js'
import { bodyDamage } from './deformation.js'

function pose(node, matrix) {
  node.matrixAutoUpdate = false
  node.matrix.copy(matrix)
}
// Both source meshes group tyres by material. Partition indexed triangles in world space
// so the four hubs can steer and rotate independently without copying vertex attributes.
function splitWheels(src, matrix, wheels, fixed = false) {
  const g = src.geometry,
    a = g.attributes.position,
    idx = g.index
  const buckets = [[], [], [], []],
    point = new T.Vector3()
  const iAt = (i) => (idx ? idx.getX(i) : i)
  for (let i = 0; i < (idx?.count ?? a.count); i += 3) {
    point.fromBufferAttribute(a, iAt(i)).applyMatrix4(matrix)
    buckets[(point.z > 0 ? 2 : 0) + (point.x > 0 ? 1 : 0)].push(iAt(i), iAt(i + 1), iAt(i + 2))
  }
  buckets.forEach((indices, i) => {
    if (!indices.length) return
    const geom = new T.BufferGeometry()
    for (const k in g.attributes) geom.setAttribute(k, g.attributes[k])
    geom.setIndex(indices)
    const { hub, spin } = wheels[i],
      part = mesh(fixed ? hub : spin, geom, src.material)
    pose(
      part,
      new T.Matrix4().makeTranslation(...hub.position.clone().negate().toArray()).multiply(matrix),
    )
  })
}
function halo(group, map, x, y, z, size, color) {
  const sprite = new T.Sprite(
    new T.SpriteMaterial({
      map,
      color,
      transparent: true,
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  )
  sprite.position.set(x, y, z)
  sprite.scale.setScalar(size)
  group.add(sprite)
  return sprite
}

const tailPositions = [
  [0.286, 2.17],
  [0.393, 2.149],
  [0.487, 2.12],
  [0.578, 2.087],
]
export async function roadCar(f1, night, glow, onProgress) {
  const url = f1 ? 'assets/rb22.glb' : 'assets/supra.glb'
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const { scene } = await new Promise((resolve, reject) =>
    loader.load(
      url,
      resolve,
      (ev) => {
        if (!onProgress) return
        if (ev.lengthComputable && ev.total > 0) onProgress(Math.min(1, ev.loaded / ev.total))
        else if (ev.loaded > 0) onProgress(Math.min(0.92, ev.loaded / (f1 ? 2_200_000 : 3_000_000)))
      },
      reject,
    ),
  )
  onProgress?.(1)
  const group = new T.Group(),
    body = new T.Group()
  group.add(body)
  const cabin = cockpit(body, f1)
  const r = f1 ? 0.355 : 0.361,
    lights = [],
    beams = [],
    brakes = [],
    wheels = []
  for (const end of [-1, 1])
    for (const side of [-1, 1]) {
      const hub = new T.Group(),
        spin = new T.Group()
      group.add(hub)
      hub.add(spin)
      hub.position.set(side * (f1 ? 0.788 : 0.793), r - 0.004, f1 ? end * 1.7 : end < 0 ? -1.303 : 1.242)
      wheels.push({ hub, spin, end, side })
    }
  scene.updateMatrixWorld(true)
  const orient = new T.Matrix4().makeRotationY(Math.PI).setPosition(0, f1 ? 0.032 : -0.01, 0)
  const paint = new T.MeshPhysicalMaterial({
    color: 0xe4eaf1,
    metalness: 0.49,
    roughness: 0.21,
    clearcoat: 1,
    clearcoatRoughness: 0.09,
  })
  const glass = new T.MeshPhysicalMaterial({
    color: 0x040912,
    roughness: 0.075,
    metalness: 0.47,
    clearcoat: 1,
    clearcoatRoughness: 0.045,
  })
  paint.userData.coat = true
  glass.userData.coat = true
  const lamps = new T.MeshStandardMaterial({
    emissive: 0xff0701,
    emissiveIntensity: 1.7,
    color: 0x8c0000,
  })
  scene.traverse((o) => {
    if (!o.isMesh) return
    const mat = o.material,
      n = mat.name,
      part = o.parent.name
    const matrix = orient.clone().multiply(o.matrixWorld)
    if (!f1) {
      if (n === 'sdd_leather') {
        mat.color.set(0x272931)
        mat.roughness = 0.63
        mat.metalness = 0.04
      }
      if (n === 'sdd_mk4_symbols') return
      if (n === 'esta80') o.material = paint
      if (n === 'esta80_glass' || n === 'esta80_glass_dark') o.material = glass
      if (n === 'esta80_glass_clear') {
        mat.opacity = 0.17
        mat.depthWrite = false
        mat.roughness = 0.09
        mat.metalness = 0.35
      }
      if (n === '.002') {
        mat.color.set(0xa7aab0)
        mat.metalness = 0.8
        mat.roughness = 0.26
      }
      if (n === 'Scene_-_Root.004') {
        mat.color.set(0x181920)
        mat.roughness = 0.83
        mat.metalness = 0.03
      }
      if (n === 'esta80_running.002') o.material = lamps
      if (
        n === 'esta80_brake' ||
        n === 'esta80_reverse' ||
        (n === 'esta80_blinker_l' && part.includes('taillight'))
      ) {
        mat.color.set(0x45000a)
        mat.emissive.set(0x740005)
        brakes.push(mat)
      }
      if (n === 'esta80_chmsl') {
        mat.color.set(0x600206)
        mat.emissive.set(0xff0700)
        brakes.push(mat)
      }
      if (n === 'esta80_light2' || n === 'esta80_running') {
        mat.color.set(0xe3f2ff)
        mat.emissive.set(0xaffaff)
        mat.emissiveIntensity = night ? 4 : 0.55
      }
      if (/wheel/i.test(part))
        return splitWheels(o, matrix, wheels, /^(tormoz2|\.023|glossBlack)/.test(n))
    } else {
      if (n.includes('redbull_paint')) mat.userData.coat = true
      mat.roughness = /carbon|sidewall/.test(n) ? 0.59 : 0.31
      mat.metalness = /sidewall/.test(n) ? 0.03 : 0.28
      if (mat.transparent) {
        mat.depthWrite = false
        mat.alphaTest = 0.12
        mat.polygonOffset = true
        mat.polygonOffsetFactor = -1
        mat.polygonOffsetUnits = -1
      }
      if (n.includes('rear_light')) {
        mat.emissiveMap = mat.map
        mat.emissive.set(0xff2814)
      }
      if (/sidewall|wheel_hub|discs/.test(n)) return splitWheels(o, matrix, wheels)
    }
    const fitted = mesh(body, o.geometry, o.material)
    pose(fitted, matrix)
    cabin.bind(fitted, part, n, matrix)
  })
  // The cockpit is open in the RB22 source. Seat a helmeted driver inside the halo.
  if (f1) {
    const wing = mesh(
      body,
      new T.BoxGeometry(1.092, 0.14, 0.038, 32, 4, 1),
      basic(0xffffff, decal('O R A C L E', '#12182d', '#f9fcff', 512, 72)),
      0,
      1.025,
      2.445,
    )
    wing.rotation.x = -0.09
    const helmet = mesh(
      body,
      new T.SphereGeometry(0.139, 48, 28),
      new T.MeshPhysicalMaterial({ color: 0xffb20b, clearcoat: 1, roughness: 0.24 }),
      0,
      0.824,
      -0.16,
    )
    helmet.scale.set(0.93, 1.01, 1.14)
    mesh(
      body,
      new T.SphereGeometry(0.141, 40, 14, 0, Math.PI * 2, 1.16, 0.48),
      glass,
      0,
      0.824,
      -0.16,
    ).scale.copy(helmet.scale)
    for (const s of [-1, 1])
      mesh(
        body,
        new T.SphereGeometry(0.143, 40, 10, 0, Math.PI * 2, 1.03 + s * 0.105, 0.084),
        basic(s > 0 ? 0xdc151d : 0x192847),
        0,
        0.824,
        -0.16,
      ).scale.copy(helmet.scale)
    cabin.glass.push(...body.children.filter((o) => o.geometry?.type === 'SphereGeometry'))
    mesh(body, new T.BoxGeometry(0.11, 0.134, 0.018), lamps, 0, 0.408, 2.467)
    lights.push(halo(body, glow, 0, 0.41, 2.51, 0.74, 0xff1702))
  } else {
    const pipe = mesh(
      body,
      new T.CylinderGeometry(0.079, 0.069, 0.16, 48, 1, true),
      new T.MeshStandardMaterial({
        color: 0x9e9ea4,
        metalness: 0.91,
        roughness: 0.28,
        side: T.DoubleSide,
      }),
      -0.56,
      0.338,
      2.172,
    )
    pipe.rotation.x = Math.PI / 2
    mesh(body, new T.CircleGeometry(0.071, 40), basic(0x030408), -0.56, 0.338, 2.254)
    mesh(
      body,
      new T.TorusGeometry(0.075, 0.006, 8, 40),
      new T.MeshStandardMaterial({ color: 0xacaebb, metalness: 0.95, roughness: 0.28 }),
      -0.56,
      0.338,
      2.254,
    )
    const plate = mesh(
      body,
      new T.PlaneGeometry(0.472, 0.137, 16, 5),
      basic(0xffffff, decal('R E D L I N E', '#0b0f17', '#eaf4ff')),
      0,
      0.586,
      2.238,
    )
    plate.rotation.x = -0.085
    for (const side of [-1, 1]) {
      for (const [x, z] of tailPositions) {
        const ring = mesh(
          body,
          new T.TorusGeometry(0.038, 0.006, 9, 40),
          lamps,
          x * side,
          0.844,
          z + 0.012,
        )
        ring.rotation.y = side * 0.25
        lights.push(halo(body, glow, side * x, 0.84, z + 0.033, 0.31, 0xff1804))
      }
      const spill = mesh(
        group,
        new T.PlaneGeometry(1.72, 4.65),
        new T.MeshBasicMaterial({
          map: glow,
          transparent: true,
          depthWrite: false,
          color: 0xff1403,
          blending: T.AdditiveBlending,
        }),
        side * 0.508,
        0.058,
        2.69,
      )
      spill.rotation.x = -Math.PI / 2
      lights.push(spill)
      {
        const beam = new T.SpotLight(0xc5e2ff, 330, 58, 0.37, 0.6, 1.48)
        beam.position.set(side * 0.62, 0.715, -2.1)
        beam.target.position.set(side * 2.25, -0.55, -19)
        beams.push(beam)
        group.add(beam, beam.target)
      }
    }
  }
  const deform = bodyDamage(body)
  return {
    group,
    cabin,
    deform,
    update(p) {
      group.position.set(p.x, 0, p.z)
      group.rotation.y = -p.yaw
      deform(p.damage)
      const suspension = p.suspension
      wheels.forEach(({ hub, spin, side }, i) => {
        const w = suspension.wheels[i]
        spin.rotation.x = w.spin
        hub.position.y = r - 0.004 + w.height
        hub.position.x = side * ((f1 ? 0.788 : 0.793) - 0.084 * w.damage)
        hub.rotation.set(0, -w.steer, side * (w.compression * 0.39 + w.damage * 0.17), 'YXZ')
      })
      body.rotation.set(suspension.pitch, 0, suspension.roll)
      body.position.y = suspension.heave
      for (const beam of beams) {
        const side = beam.position.x > 0 ? p.damage.right : p.damage.left
        beam.intensity = 330 * (p.headlights ?? +night) * Math.max(0, 1 - p.damage.front * (1.15 + side))
      }
      lamps.emissiveIntensity = (1 - p.damage.rear) * (p.braking ? 5 : 1.1)
      lights.forEach(
        (l) =>
          (l.material.opacity =
            (1 - p.damage.rear * 0.9) *
            (p.braking ? 0.98 : 0.52) *
            (0.42 + 0.58 * p.headlights) *
            (l.isSprite ? 1 : 0.05 + 0.2 * p.headlights)),
      )
      brakes.forEach((m) => (m.emissiveIntensity = p.braking ? 3.5 * (1 - p.damage.rear) : 0))
    },
  }
}

// Six reduced, indexed material groups per car, sharing GPU buffers across the grid.
export async function opponents(f1) {
  const data = await (await fetch(f1 ? 'assets/rb22.lod' : 'assets/supra.lod')).arrayBuffer()
  const geometry = []
  let offset = 0
  while (offset < data.byteLength) {
    const [nv, ni] = new Uint32Array(data, offset, 2)
    offset += 8
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(data, offset, nv), 3))
    offset += nv * 4
    g.setIndex(new T.BufferAttribute(new Uint32Array(data, offset, ni), 1))
    offset += ni * 4
    g.computeVertexNormals()
    geometry.push(g)
  }
  const carbon = new T.MeshStandardMaterial({ color: 0x17181d, metalness: 0.23, roughness: 0.58 })
  const glass = new T.MeshStandardMaterial({ color: 0x060a13, metalness: 0.66, roughness: 0.12 })
  const metal = new T.MeshStandardMaterial({ color: 0x89898b, metalness: 0.73, roughness: 0.26 })
  // Add the eight exposed lenses to the low-detail coupe as one shared
  // geometry. Its vertices can dent with the rest of the rear panel.
  const lenses = new T.BufferGeometry()
  if (!f1) {
    const vertices = []
    for (const side of [-1, 1])
      for (const [x, z] of tailPositions) {
        const disk = new T.CircleGeometry(0.04, 10).toNonIndexed()
        disk.rotateY(side * 0.25).translate(side * x, 0.844, z + 0.016)
        vertices.push(...disk.attributes.position.array)
      }
    lenses.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  }
  const red = basic(0xff2317),
    light = basic(0xf7ffff)
  return (color) => {
    const group = new T.Group()
    const paint = new T.MeshStandardMaterial({ color, roughness: 0.26, metalness: 0.44 })
    const tail = red.clone()
    const palette = [paint, carbon, glass, tail, metal, light]
    group.setColor = (hex) => {
      if (group._color === hex) return
      group._color = hex
      paint.color.setHex(hex)
    }
    group._color = color
    group.lamps = (dark, braking, damage) => {
      const intensity = (1 - (damage?.rear || 0)) * (braking ? 4.8 : 0.52 + dark * 1.8)
      tail.color.setRGB(intensity, 0.013 * intensity, 0.006 * intensity)
      light.color.setScalar(0.78 + dark * 2.4)
    }
    geometry.forEach((g, i) => {
      if (g.index.count) {
        const part = mesh(group, g, palette[i])
        part.castShadow = part.receiveShadow = true
      }
    })
    if (f1) {
      mesh(group, new T.BoxGeometry(0.108, 0.134, 0.018), tail, 0, 0.41, 2.467)
      mesh(group, new T.SphereGeometry(0.135, 12, 9), paint, 0, 0.814, -0.16)
      mesh(group, new T.BoxGeometry(1.13, 0.069, 0.04), paint, 0, 1.01, 2.383)
    } else mesh(group, lenses, tail)
    return group
  }
}
