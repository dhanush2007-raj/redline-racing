import { bodyDamage } from './deformation.js'
import * as T from './vendor/three.module.min.js'

export function texture(w, h, paint) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  paint(c.getContext('2d'), w, h)
  const t = new T.CanvasTexture(c)
  t.colorSpace = T.SRGBColorSpace
  return t
}
export function radial() {
  return texture(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64)
    for (const [s, a] of [
      [0, 1],
      [0.1, 0.82],
      [0.35, 0.26],
      [1, 0],
    ])
      g.addColorStop(s, 'rgba(255,255,255,' + a + ')')
    c.fillStyle = g
    c.fillRect(0, 0, 128, 128)
  })
}
export function decal(text, bg, color, w = 512, h = 128) {
  return texture(w, h, (c) => {
    c.fillStyle = bg
    c.fillRect(0, 0, w, h)
    c.fillStyle = color
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.font = 'italic 900 ' + h * 0.79 + 'px Arial'
    c.fillText(text, w / 2, h * 0.54, w * 0.94)
  })
}
export const basic = (color, map) => new T.MeshBasicMaterial({ color, map: map || null })
export function mesh(parent, geo, mat, x = 0, y = 0, z = 0) {
  const m = new T.Mesh(geo, mat)
  m.position.set(x, y, z)
  parent.add(m)
  return m
}
// Rounded rectangular cross sections [longitudinal, half-width, bottom, top, roof-width].
export function shell(parent, mat, sections) {
  const vs = [],
    idx = [],
    n = 16
  for (const [z, w, b, t, roof = 0.89] of sections) {
    for (const side of [-1, 1]) {
      const pts = [
        [0, 1],
        [roof * 0.8, 0.99],
        [roof, 0.945],
        [(roof + 1) / 2, 0.82],
        [0.991, 0.65],
        [1, 0.3],
        [0.96, 0.08],
        [0.83, 0],
      ]
      for (const [x, y] of side < 0 ? pts : pts.reverse()) vs.push(side * x * w, b + y * (t - b), z)
    }
  }
  const m = sections.length
  for (let i = 0; i < m - 1; i++)
    for (let j = 0; j < n; j++) {
      const a = i * n + j,
        b = i * n + ((j + 1) % n)
      idx.push(a, b, a + n, b, b + n, a + n)
    }
  const end = (m - 1) * n
  for (let j = 1; j < n - 1; j++) idx.push(0, j + 1, j, end, end + j, end + j + 1)
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(vs, 3))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  return mesh(parent, geo, mat)
}
export function vehicle(f1, env, glow, night) {
  const group = new T.Group(),
    body = new T.Group()
  group.add(body)
  const paint = (color, reflectivity = 0.27) =>
    new T.MeshPhongMaterial({
      color,
      shininess: 84,
      specular: 0xbcdcff,
      envMap: env,
      reflectivity,
      combine: T.MixOperation,
    })
  const white = paint(0xe6ebf3),
    navy = paint(0x111e46, 0.13),
    glass = paint(0x020719, 0.34),
    carbon = paint(0x080b13, 0.06),
    chrome = paint(0x8996a8, 0.76),
    rubber = new T.MeshLambertMaterial({ color: 0x14151a })
  const red = basic(0xff1626),
    yellow = basic(0xffb413),
    lamp = basic(0xff3228)
  const box = (mat, x, y, z, w, h, d) => mesh(body, new T.BoxGeometry(w, h, d), mat, x, y, z)
  const oval = (mat, x, y, z, w, h, d) => {
    const obj = mesh(body, new T.SphereGeometry(1, 24, 14), mat, x, y, z)
    obj.scale.set(w, h, d)
    return obj
  }
  const ring = (mat, x, y, z, r, t) => mesh(body, new T.TorusGeometry(r, t, 8, 32), mat, x, y, z)
  const label = (text, bg, col, x, y, z, w, h) =>
    mesh(body, new T.PlaneGeometry(w, h), basic(0xffffff, decal(text, bg, col)), x, y, z)
  const beam = (mat, a, b, r) => {
    const u = new T.Vector3(...a),
      v = new T.Vector3(...b),
      d = v.clone().sub(u)
    const bar = mesh(body, new T.CylinderGeometry(r, r, d.length(), 10), mat)
    bar.position.lerpVectors(u, v, 0.5)
    bar.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), d.normalize())
  }
  const shadow = texture(128, 256, (c) => {
    c.filter = 'blur(9px)'
    c.fillStyle = '#000'
    c.fillRect(12, 15, 104, 227)
  })
  const foot = mesh(
    group,
    new T.PlaneGeometry(2.75, f1 ? 6.7 : 5.75),
    new T.MeshBasicMaterial({ map: shadow, transparent: true, opacity: 0.86, depthWrite: false }),
    0,
    0.055,
    0,
  )
  foot.rotation.x = -Math.PI / 2
  let wheels = [],
    lights = []
  function glowAt(x, y, z, size, col) {
    const l = new T.Sprite(
      new T.SpriteMaterial({
        map: glow,
        blending: T.AdditiveBlending,
        depthWrite: false,
        color: col,
        opacity: 0.68,
      }),
    )
    l.position.set(x, y, z)
    l.scale.set(size, size, 1)
    body.add(l)
    lights.push(l)
  }
  for (const side of [-1, 1])
    for (const end of [-1, 1]) {
      const steer = new T.Group(),
        axle = new T.Group()
      group.add(steer)
      steer.add(axle)
      const r = f1 ? 0.36 : 0.336,
        w = f1 && end > 0 ? 0.415 : 0.32
      steer.position.set(side * (f1 ? 0.81 : 0.825), r, end * (f1 ? 1.78 : 1.31))
      const tire = mesh(axle, new T.CylinderGeometry(r, r, w, 40), rubber)
      tire.rotation.z = Math.PI / 2
      const x = side * w * 0.505
      mesh(axle, new T.TorusGeometry(r * 0.75, 0.016, 8, 40), f1 ? red : chrome, x, 0, 0).rotation.y =
        Math.PI / 2
      mesh(axle, new T.CylinderGeometry(0.217, 0.217, 0.012, 32), carbon, x, 0, 0).rotation.z =
        Math.PI / 2
      for (let k = 0; k < 6; k++)
        mesh(
          axle,
          new T.BoxGeometry(0.028, 0.044, 0.447),
          f1 ? carbon : chrome,
          x * 1.06,
          0,
          0,
        ).rotation.x = (k * Math.PI) / 6
      mesh(
        axle,
        new T.CylinderGeometry(0.065, 0.065, 0.04, 16),
        f1 ? yellow : carbon,
        x * 1.12,
        0,
        0,
      ).rotation.z = Math.PI / 2
      wheels.push({ steer, axle, index: (end > 0 ? 2 : 0) + (side > 0 ? 1 : 0), r })
    }
  if (!f1) {
    shell(body, white, [
      [-2.28, 0.72, 0.16, 0.56],
      [-2.17, 0.89, 0.13, 0.655],
      [-1.8, 0.94, 0.14, 0.767],
      [-1.33, 0.955, 0.145, 0.838],
      [-0.87, 0.921, 0.14, 0.846],
      [0, 0.905, 0.138, 0.842],
      [0.77, 0.955, 0.15, 0.876],
      [1.25, 0.972, 0.15, 0.923],
      [1.8, 0.94, 0.155, 0.93],
      [2.12, 0.897, 0.18, 0.915],
      [2.22, 0.81, 0.21, 0.861],
    ])
    shell(body, glass, [
      [-1.04, 0.809, 0.74, 0.804],
      [-0.25, 0.76, 0.76, 1.251, 0.77],
      [0.03, 0.754, 0.76, 1.304, 0.78],
      [0.52, 0.761, 0.78, 1.3, 0.81],
      [0.82, 0.772, 0.79, 1.25, 0.81],
      [1.67, 0.76, 0.84, 0.91],
    ])
    oval(white, 0, 1.274, 0.26, 0.645, 0.071, 0.63)
    for (const s of [-1, 1]) {
      beam(white, [s * 0.777, 0.81, -0.99], [s * 0.6, 1.273, -0.2], 0.038)
      beam(white, [s * 0.59, 1.267, 0.62], [s * 0.764, 0.864, 1.62], 0.068)
      beam(carbon, [s * 0.743, 0.825, 0.46], [s * 0.627, 1.23, 0.44], 0.036)
      oval(white, s * 0.954, 0.924, -0.65, 0.133, 0.065, 0.104)
      oval(glass, s * 0.956, 0.924, -0.585, 0.109, 0.049, 0.049)
      box(carbon, s * 0.902, 0.155, 0, 0.09, 0.087, 1.95)
      oval(white, s * 0.754, 1.077, 1.953, 0.068, 0.291, 0.151).rotation.x = 0.32
      oval(carbon, s * 0.516, 0.679, 2.19, 0.358, 0.131, 0.064)
      for (const [i, r] of [
        [0, 0.083],
        [1, 0.091],
        [2, 0.055],
      ]) {
        const x = s * [0.382, 0.608, 0.787][i],
          z = i === 2 ? 2.228 : 2.25
        oval(basic(0x650519), x, 0.677, z, r * 1.13, r * 1.13, 0.016)
        ring(lamp, x, 0.677, z + 0.017, r * 0.762, 0.015)
        ring(red, x, 0.677, z + 0.016, r * 0.47, 0.008)
        glowAt(x, 0.678, z + 0.046, 0.51, 0xff162e)
      }
      oval(glass, s * 0.58, 0.57, -2.16, 0.282, 0.092, 0.071)
      oval(basic(0xe9ffff), s * 0.62, 0.57, -2.222, 0.119, 0.055, 0.023)
      box(carbon, s * 0.574, 0.316, -2.225, 0.244, 0.147, 0.055)
      box(carbon, s * 0.671, 0.241, 2.15, 0.297, 0.062, 0.084)
    }
    oval(white, 0, 1.337, 2.031, 0.865, 0.041, 0.162)
    box(carbon, 0, 0.234, 2.166, 1.435, 0.142, 0.07)
    box(carbon, 0, 0.35, -2.27, 0.753, 0.234, 0.05)
    box(red, 0, 0.902, 2.118, 0.465, 0.021, 0.016)
    label('R E D L I N E', '#0a101c', '#f4faff', 0, 0.441, 2.236, 0.49, 0.146)
    ring(chrome, 0, 0.704, 2.232, 0.047, 0.008).scale.x = 1.43
    ring(chrome, 0, 0.704, 2.236, 0.036, 0.005).scale.x = 0.53
    ring(chrome, -0.578, 0.221, 2.247, 0.095, 0.013)
    oval(carbon, -0.578, 0.221, 2.232, 0.094, 0.094, 0.012)
    for (const s of [-1, 1]) {
      const spill = mesh(
        group,
        new T.PlaneGeometry(1.55, 4.5),
        new T.MeshBasicMaterial({
          map: glow,
          color: 0xff001b,
          transparent: true,
          opacity: night ? 0.48 : 0.16,
          depthWrite: false,
          blending: T.AdditiveBlending,
        }),
        s * 0.53,
        0.064,
        2.48,
      )
      spill.rotation.x = -Math.PI / 2
    }
  } else {
    box(carbon, 0, 0.164, 0.36, 1.67, 0.108, 3.06)
    shell(body, navy, [
      [-2.67, 0.12, 0.22, 0.33],
      [-1.9, 0.205, 0.285, 0.5],
      [-0.64, 0.383, 0.18, 0.724],
      [0, 0.44, 0.18, 0.739],
      [0.46, 0.44, 0.14, 0.92],
      [1.66, 0.248, 0.19, 0.576],
      [2, 0.18, 0.18, 0.43],
    ])
    oval(yellow, 0, 0.277, -2.54, 0.153, 0.084, 0.267)
    oval(carbon, 0, 0.725, -0.164, 0.33, 0.064, 0.536)
    oval(yellow, 0, 0.779, -0.062, 0.162, 0.172, 0.176)
    oval(carbon, 0, 0.866, 0.447, 0.181, 0.224, 0.23)
    box(red, 0, 0.87, 0.88, 0.075, 0.234, 1.066)
    for (const s of [-1, 1]) {
      oval(navy, s * 0.503, 0.425, 0.317, 0.375, 0.277, 1.12)
      oval(red, s * 0.52, 0.617, 0.275, 0.221, 0.084, 0.733)
      beam(carbon, [s * 0.317, 0.69, 0.16], [s * 0.236, 0.935, -0.23], 0.034)
      beam(carbon, [s * 0.236, 0.935, -0.23], [0, 0.907, -0.57], 0.034)
      for (const z of [-1.78, 1.78])
        for (const h of [0.2, 0.48])
          for (const u of [-0.25, 0.25]) beam(carbon, [s * 0.19, h, z + u], [s * 0.807, 0.34, z], 0.024)
      box(navy, s * 0.9, 0.239, -2.45, 0.052, 0.332, 0.58)
      box(navy, s * 0.562, 0.796, 2.166, 0.049, 0.526, 0.52)
      box(carbon, s * 0.15, 0.597, 2, 0.05, 0.794, 0.093)
    }
    for (let j = 0; j < 3; j++)
      box(j === 2 ? yellow : navy, 0, 0.126 + 0.061 * j, -2.607 + j * 0.128, 1.826, 0.043, 0.233)
    box(navy, 0, 0.934, 2.196, 1.16, 0.232, 0.366)
    label('Red Bull', '#111733', '#ffffff', 0, 0.941, 2.383, 1.112, 0.223)
    box(red, 0, 1.06, 2.299, 1.159, 0.032, 0.197)
    box(carbon, 0, 0.161, 2.105, 1.472, 0.141, 0.313)
    for (let i = -4; i <= 4; i++) box(carbon, i * 0.165, 0.163, 2.203, 0.027, 0.211, 0.263)
    box(lamp, 0, 0.399, 2.247, 0.107, 0.171, 0.056)
    glowAt(0, 0.39, 2.3, 0.621, 0xff0000)
  }
  const deform = bodyDamage(body)
  return {
    group,
    deform,
    update(p) {
      group.position.set(p.x, 0, p.z)
      group.rotation.y = -p.yaw
      deform(p.damage)
      body.rotation.set(p.suspension.pitch, 0, p.suspension.roll)
      body.position.y = p.suspension.heave
      for (const w of wheels) {
        const tire = p.suspension.wheels[w.index]
        w.axle.rotation.x = tire.spin
        w.steer.rotation.y = -tire.steer
        w.steer.position.y = w.r + tire.height
      }
      for (const l of lights) l.material.opacity = p.braking ? 1 : 0.53
      lamp.color.set(p.braking ? 0xff9c68 : 0xff2520)
    },
  }
}
