import * as T from './vendor/three.module.min.js'
import { mesh, texture, basic } from './vehicles.js'

// The instrument faces and needles are independent parts in driver space.
function dial(body, x, y, r, limit, units) {
  const pivot = new T.Group()
  body.add(pivot)
  pivot.position.set(x, y, -0.339)
  pivot.rotation.x = -0.24
  const face = texture(384, 384, (c) => {
    c.translate(192, 192)
    const bg = c.createRadialGradient(0, 0, 5, 0, 0, 192)
    bg.addColorStop(0, '#212736')
    bg.addColorStop(0.92, '#080b10')
    bg.addColorStop(1, '#686871')
    c.fillStyle = bg
    c.fillRect(-192, -192, 384, 384)
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    const n = limit === 8 ? 8 : 10
    for (let i = 0; i <= 5 * n; i++) {
      const a = -2.32 + (i / (5 * n)) * 4.64
      c.fillStyle = limit === 8 && i >= 35 ? '#ff412a' : '#fff7dd'
      c.save()
      c.rotate(a)
      c.fillRect(-2, -174, i % 5 ? 3 : 6, i % 5 ? 11 : 24)
      c.restore()
      if (!(i % 5)) {
        c.font = 'bold 32px Arial'
        c.fillText((i * limit) / (5 * n), 120 * Math.sin(a), -120 * Math.cos(a))
      }
    }
    c.font = 'bold 21px Arial'
    c.fillStyle = '#becad5'
    c.fillText(units, 0, 69)
  })
  mesh(pivot, new T.CircleGeometry(r, 64), basic(0xffffff, face))
  const needle = new T.Group()
  pivot.add(needle)
  mesh(needle, new T.BoxGeometry(0.0025, r * 0.91, 0.0016), basic(0xff3212), 0, r * 0.36, 0.002)
  mesh(pivot, new T.CircleGeometry(0.005, 16), basic(0xb4a18b), 0, 0, 0.004)
  return (value) => (needle.rotation.z = 2.32 - 4.64 * Math.min(1, value / limit))
}

function instruments(body, wheel, f1) {
  const rpm = f1 ? null : dial(body, -0.346, 0.84, 0.059, 8, 'x1000 r/min')
  const speed = f1 ? null : dial(body, -0.224, 0.823, 0.053, 300, 'km/h')
  const lcd = texture(512, 272, () => {})
  const screen = mesh(
    f1 ? wheel : body,
    new T.PlaneGeometry(f1 ? 0.094 : 0.107, f1 ? 0.054 : 0.041),
    basic(0xffffff, lcd),
  )
  if (f1) screen.position.set(0, 0.044, 0.029)
  else {
    screen.position.set(-0.083, 0.82, -0.238)
    screen.rotation.x = -0.24
    screen.rotation.y = -0.29
  }
  const c = lcd.image.getContext('2d')
  let previous
  return (sim) => {
    const p = sim.p,
      g = p.reverse ? 'R' : p.gear,
      k = Math.round(Math.hypot(p.speed, p.side) * 3.6)
    const lights = Math.round((15 * p.rpm) / sim.spec.red)
    rpm?.(p.rpm / 1000)
    speed?.(k)
    const signature = [k, g, Math.round(p.rpm / 40), lights, p.braking, f1 ? sim.position : 0].join()
    if (previous === signature) return
    previous = signature
    c.fillStyle = '#030708'
    c.fillRect(0, 0, 512, 272)
    c.textAlign = 'center'
    if (f1) {
      for (let i = 0; i < 15; i++) {
        c.fillStyle = i >= lights ? '#18212a' : i < 5 ? '#33ff91' : i < 11 ? '#ff382b' : '#429aff'
        c.fillRect(11 + i * 33, 10, 28, 26)
      }
      c.fillStyle = '#142831'
      c.fillRect(170, 52, 170, 208)
      c.fillStyle = lights > 13 ? '#ff5a3d' : '#fff'
      c.font = 'bold 208px Arial'
      c.fillText(g, 256, 229)
      c.font = 'bold 64px Arial'
      c.fillText(k, 84, 144)
      c.font = 'bold 50px Arial'
      c.fillText(Math.round(p.rpm), 427, 144)
      c.font = 'bold 36px Arial'
      c.fillStyle = '#74f2ff'
      c.fillText('KM/H', 84, 83)
      c.fillText('RPM', 427, 83)
      c.fillStyle = p.braking ? '#ff4233' : '#4cfd95'
      c.fillText(p.braking ? 'BRK' : 'RUN', 84, 228)
      c.fillStyle = '#ffda49'
      c.fillText('P' + sim.position, 427, 228)
    } else {
      c.fillStyle = '#ffbb65'
      c.font = 'bold 174px monospace'
      c.fillText(g + ' ' + String(k).padStart(3, '0'), 256, 194, 482)
    }
    lcd.needsUpdate = true
  }
}

// Project a reversed wide rear view onto the original glass. Each side sees
// a different outward-facing sector. All mirrors share one rear render pass.
export function cockpit(body, f1) {
  const wheel = new T.Group(),
    column = new T.Group()
  const anchor = f1 ? new T.Vector3(0, 0.633, -0.681) : new T.Vector3(-0.347, 0.816, -0.128)
  column.position.copy(anchor)
  column.rotation.x = f1 ? 0 : -0.286
  column.add(wheel)
  body.add(column)
  column.updateMatrix()
  const inverse = column.matrix.clone().invert()
  const glass = [],
    mirrors = []
  const target = new T.WebGLRenderTarget(640, 192)
  const rear = new T.PerspectiveCamera(35, 640 / 192, 0.23, 560)
  const mirrorMat = new T.MeshBasicMaterial({ map: target.texture, side: T.DoubleSide, color: 0xeaf5ff })
  function bind(o, part, name, matrix) {
    if (
      f1
        ? /steeringwheel|gp21_LCD|sw_decals|clearled|kers_blue/.test(name) ||
          (name.startsWith('black_s') && o.geometry.attributes.position.count < 100)
        : part === 'esta80_steer'
    ) {
      wheel.add(o)
      o.matrix.premultiply(inverse)
    }
    if (!f1 && /^esta80_glass($|_dark)/.test(name)) glass.push(o)
    if (f1 ? !name.includes('mirror_right') : name !== 'mirror') return
    const pos = o.geometry.attributes.position
    const uv = new T.BufferAttribute(new Float32Array(pos.count * 2), 2)
    const v = new T.Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(matrix)
      const side = Math.abs(v.x) < 0.3 ? 0 : Math.sign(v.x)
      const u = side
        ? (Math.abs(v.x) - (f1 ? 0.488 : 0.833)) / (f1 ? 0.187 : 0.165)
        : (v.x + 0.126) / 0.231
      const y = side ? (v.y - (f1 ? 0.764 : 0.912)) / (f1 ? 0.05 : 0.104) : (v.y - 1.116) / 0.062
      uv.setXY(
        i,
        side ? 0.5 - side * (0.064 + u * (f1 ? 0.427 : 0.284)) : 0.89 - 0.78 * u,
        0.5 + (y - 0.5) * (side && !f1 ? 0.62 : 0.78),
      )
    }
    o.geometry.setAttribute('uv', uv)
    mirrors.push([o, o.material])
  }
  const update = instruments(body, wheel, f1)
  const grip = new T.Group()
  column.add(grip)
  const arms = gloves(body, grip, f1)
  const strip = rearStrip(target)
  if (!f1) {
    const band = mesh(
      wheel,
      new T.TorusGeometry(0.162, 0.016, 12, 8, 0.119),
      new T.MeshStandardMaterial({ color: 0xc73828, roughness: 0.6 }),
    )
    band.rotation.z = Math.PI * 0.5 - 0.059
    band.position.z = -0.004
  }
  let last = -1
  return {
    bind,
    glass,
    strip,
    dispose() {
      target.dispose()
      strip.dispose()
    },
    draw(renderer, scene, player, sim, active, quality, ip) {
      const p = sim.p
      const steer = ip ? ip.steer : p.steer
      const ratio = sim.wheelRatio || (f1 ? 8.18 : 17.42)
      const rawRot = -steer * ratio
      wheel.rotation.z = f1 ? Math.max(-Math.PI, Math.min(Math.PI, rawRot)) : rawRot
      if (f1) {
        column.position.z = active ? -0.605 : anchor.z
        column.position.y = active ? 0.65 : anchor.y
      }
      // The street wheel has several turns of lock. Feed the rim through
      // the gloves after the driver's arms reach their comfortable range.
      // On the F1 butterfly yoke, keep both hands locked onto the fixed grips.
      grip.rotation.z = f1 ? wheel.rotation.z : 1.51 * Math.tanh(wheel.rotation.z / 1.51)
      arms(active)
      for (const o of glass) o.visible = !active
      for (const [o, mat] of mirrors) o.material = active ? mirrorMat : mat
      if (!active) return
      update(sim)
      if (sim.time >= last && sim.time - last < (quality === 'low' ? 0.099 : 0.033)) return
      last = sim.time
      const px = ip ? ip.x : p.x,
        py = ip ? ip.y : p.y || 0,
        pz = ip ? ip.z : p.z,
        pyaw = ip ? ip.yaw : p.yaw,
        pgrade = ip ? ip.grade : p.grade || 0,
        pheave = ip ? ip.heave : p.suspension.heave
      rear.position.set(px, py + (f1 ? 0.86 : 1.11) + pheave, pz)
      rear.rotation.set(-0.058 - pgrade, Math.PI - pyaw, 0, 'YXZ')
      const prev = renderer.getRenderTarget()
      player.visible = false
      const shadows = renderer.shadowMap.autoUpdate
      renderer.shadowMap.autoUpdate = false
      renderer.setRenderTarget(target)
      renderer.render(scene, rear)
      renderer.setRenderTarget(prev)
      renderer.shadowMap.autoUpdate = shadows
      player.visible = true
    },
  }
}
// Grip and thumb follow the rotating rim. The sleeve spans the moving cuff
// and the elbow in the tub, independently of steering rotation.
function gloves(body, wheel, f1) {
  const cloth = new T.MeshStandardMaterial({ color: f1 ? 0x17203b : 0x2e3239, roughness: 0.86 })
  const suede = new T.MeshStandardMaterial({ color: 0x0b0d16, roughness: 0.9 })
  const red = new T.MeshStandardMaterial({ color: 0xd72b1e, roughness: 0.65 })
  const ivory = new T.MeshStandardMaterial({ color: 0xd6d6d3, roughness: 0.71 })
  const socket = new T.Vector3(),
    axis = new T.Vector3(0, 1, 0)
  const pieces = []
  for (const side of [-1, 1]) {
    const hand = new T.Group()
    wheel.add(hand)
    hand.position.set(side * (f1 ? 0.129 : 0.168), 0.003, f1 ? 0.018 : 0.009)
    const pad = (mat, x, y, z, w, h, d, angle = 0) => {
      const o = mesh(hand, new T.SphereGeometry(1, 20, 14), mat, x * side, y, z)
      o.scale.set(w, h, d)
      o.rotation.z = side * angle
      return o
    }
    pad(cloth, 0.009, -0.011, 0.009, 0.038, 0.055, 0.031, -0.15)
    pad(suede, 0.009, 0.004, 0.016, 0.034, 0.036, 0.026)
    for (let i = 0; i < 4; i++) {
      pad(cloth, 0.005, 0.026 - i * 0.019, -0.014, 0.034, 0.012, 0.025, -0.06)
      pad(red, 0.025, 0.03 - i * 0.019, -0.004, 0.011, 0.003, 0.017, -0.06)
    }
    pad(cloth, -0.023, 0.012, 0.022, 0.015, 0.037, 0.016, 0.61)
    pad(suede, -0.037, 0.037, 0.019, 0.013, 0.016, 0.013, 0.62)
    pad(red, -0.011, 0.002, 0.039, 0.005, 0.025, 0.003, 0.57)
    pad(ivory, 0.001, 0.014, 0.042, 0.004, 0.015, 0.002, 0.71)
    const sleeve = mesh(body, new T.CylinderGeometry(0.039, 0.059, 1, 24), cloth)
    const cuff = mesh(body, new T.CylinderGeometry(0.041, 0.043, 0.052, 24), suede)
    const seam = mesh(body, new T.CylinderGeometry(0.043, 0.043, 0.006, 24), red)
    const stripe = mesh(body, new T.CylinderGeometry(0.043, 0.043, 0.002, 24), ivory)
    for (const o of [sleeve, cuff, seam, stripe]) o.userData.driver = true
    const elbow = f1
      ? new T.Vector3(0.236 * side, 0.369, -0.219)
      : new T.Vector3(-0.347 + 0.217 * side, 0.55, 0.22)
    const arm = new T.Vector3()
    pieces.push((active) => {
      for (const o of [hand, sleeve, cuff, seam, stripe]) o.visible = active
      if (!active) return
      socket
        .set(0.014 * side, -0.032, 0.022)
        .applyMatrix4(hand.matrix)
        .applyMatrix4(wheel.matrix)
        .applyMatrix4(wheel.parent.matrix)
      arm.subVectors(socket, elbow)
      sleeve.scale.y = arm.length()
      sleeve.position.lerpVectors(elbow, socket, 0.5)
      sleeve.quaternion.setFromUnitVectors(axis, arm.normalize())
      for (const [o, d] of [
        [cuff, -0.013],
        [seam, -0.033],
        [stripe, -0.027],
      ]) {
        o.quaternion.copy(sleeve.quaternion)
        o.position.copy(socket).addScaledVector(arm, d)
      }
    })
    hand.updateMatrix()
  }
  return (active) => {
    wheel.parent.updateMatrix()
    wheel.updateMatrix()
    pieces.forEach((fn) => fn(active))
  }
}

function rearStrip(target) {
  const scene = new T.Scene(),
    camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 2)
  const plane = (material, z) => {
    material.depthTest = material.depthWrite = false
    const obj = mesh(scene, new T.PlaneGeometry(2, 2), material, 0, 0, z)
    obj.renderOrder = z
    return obj
  }
  const frame = plane(basic(0x171b23), -1.2)
  const mirror = plane(basic(0xffffff, target.texture), -1)
  const uv = mirror.geometry.attributes.uv
  for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i))
  return {
    draw(renderer, aspect) {
      const width = 0.49,
        height = width * aspect * 0.3
      frame.scale.set(width + 0.016, height + 0.016 * aspect, 1)
      mirror.scale.set(width, height, 1)
      frame.position.y = mirror.position.y = 0.64
      const clear = renderer.autoClear
      renderer.autoClear = false
      renderer.render(scene, camera)
      renderer.autoClear = clear
    },
    dispose() {
      for (const o of [mirror, frame]) {
        o.geometry.dispose()
        o.material.dispose()
      }
    },
  }
}
