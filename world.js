import { elevation, roadPose } from './elevation.js'
import { contactShadows } from './contact.js'
import { bodyDamage } from './deformation.js'
import { roadCar, opponents } from './garage.js'
import { createPoliceFleet } from './police-visual.js'
import { Optics } from './optics.js'
import * as T from './vendor/three.module.min.js'
import { mergeGeometries } from './vendor/BufferGeometryUtils.js'
import { environment } from './scenery.js'
import { vehicle, shell, mesh, texture, basic, radial } from './vehicles.js'
import { angle, random, clamp } from './simulation.js'
const { sin, cos, abs } = Math

function reflections(night, rnd) {
  const face = texture(256, 256, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 256)
    g.addColorStop(0, night ? '#244686' : '#4698ee')
    g.addColorStop(0.465, '#ffffff')
    g.addColorStop(0.5, '#171723')
    g.addColorStop(1, '#161820')
    c.fillStyle = g
    c.fillRect(0, 0, 256, 256)
    for (let i = 0; i < 22; i++) {
      let x = rnd() * 256,
        h = rnd() * 90
      c.fillStyle = night ? '#0b1729' : '#536479'
      c.fillRect(x, 128 - h, 17, h)
      for (let j = 0; j < h - 4; j += 6) {
        c.fillStyle = rnd() > 0.4 ? '#213243' : '#dfeaff'
        c.fillRect(x + 1, 128 - h + j, 13, 3)
      }
      if (night && i % 2) {
        c.fillStyle = i % 3 ? '#66aaff' : '#ff3566'
        c.fillRect(x, 114 - h, 5, h + 15)
      }
    }
  }).image
  const top = texture(32, 32, (c) => {
    c.fillStyle = night ? '#4562a1' : '#8bcaff'
    c.fillRect(0, 0, 32, 32)
  }).image
  const cube = new T.CubeTexture([face, face, top, face, face, face])
  cube.colorSpace = T.SRGBColorSpace
  cube.needsUpdate = true
  return cube
}
function toPart(src, x, y, z, sx = 1, sy = 1, sz = 1, rz = 0) {
  const g = src.index ? src.toNonIndexed() : src.clone()
  g.deleteAttribute('uv')
  if (rz) g.rotateZ(rz)
  g.scale(sx, sy, sz)
  g.translate(x, y, z)
  if (!g.attributes.normal) g.computeVertexNormals()
  return g
}
function shellPart(sections) {
  const tmp = new T.Group()
  const m = shell(tmp, null, sections)
  const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry
  g.deleteAttribute('uv')
  if (g !== m.geometry) m.geometry.dispose()
  if (!g.attributes.normal) g.computeVertexNormals()
  return g
}
async function traffic(sim, scene) {
  const make = await opponents(sim.race).catch(() => null)
  const detailed = []
  const colors = [0xed3442, 0xffb42e, 0x13c6b2, 0x2649ed, 0xe5e9f0, 0x393749, 0x555368]
  const smartHex = 0x1cf2ff
  const smartColor = new T.Color(smartHex)
  const carColors = sim.cars.map((c, i) => new T.Color(colors[i % 7]))
  if (make) {
    sim.cars.forEach((c, i) => {
      const model = make(c.ml && sim.smartRival ? smartHex : colors[i % 7])
      model.deform = bodyDamage(model)
      model.visible = false
      detailed.push(model)
      scene.add(model)
    })
  }
  // Merge low-detail distant car parts into shared InstancedMesh batches (4-5 draw calls total).
  const box = new T.BoxGeometry(),
    tire = new T.CylinderGeometry(0.34, 0.34, 0.305, 12)
  const buckets = { paint: [], black: [], glass: [], red: [], light: [] }
  const b = (k, x, y, z, w, h, d) => buckets[k].push(toPart(box, x, y, z, w, h, d))
  const f = sim.race
  for (const s of [-1, 1]) {
    for (const j of [-1, 1])
      buckets.black.push(toPart(tire, s * 0.824, 0.34, j * (f ? 1.72 : 1.31), 1, 1, 1, Math.PI / 2))
    if (!f) {
      b('light', 0.631 * s, 0.63, -2.116, 0.415, 0.154, 0.028)
      b('red', 0.617 * s, 0.64, 2.112, 0.484, 0.15, 0.022)
    }
  }
  if (f) {
    b('black', 0, 0.17, 0, 1.61, 0.13, 3.7)
    buckets.paint.push(
      shellPart([
        [-2.6, 0.15, 0.21, 0.3],
        [-0.46, 0.34, 0.16, 0.68],
        [0.44, 0.42, 0.16, 0.98],
        [1.95, 0.19, 0.18, 0.46],
      ]),
      shellPart([
        [-0.74, 0.59, 0.18, 0.55],
        [-0.55, 0.824, 0.17, 0.66],
        [0.58, 0.78, 0.17, 0.62],
        [1.47, 0.33, 0.17, 0.37],
      ]),
    )
    b('black', 0, 0.68, 0.167, 0.466, 0.275, 0.65)
    b('paint', 0, 0.789, 0.46, 0.343, 0.596, 0.415)
    b('black', 0, 0.617, 1.98, 0.21, 0.755, 0.133)
    b('paint', 0, 0.91, 2.172, 1.27, 0.245, 0.43)
    b('black', 0, 0.153, -2.359, 1.88, 0.14, 0.49)
    b('red', 0, 0.366, 2.083, 0.123, 0.153, 0.12)
    b('black', 0, 0.78, 2.16, 1.24, 0.062, 0.34)
    b('light', 0, 0.955, 2.393, 0.66, 0.043, 0.012)
    for (const s of [-1, 1]) {
      b('black', s * 0.593, 0.848, 2.151, 0.037, 0.417, 0.46)
      b('black', 0, 0.35, s * 1.72, 1.64, 0.036, 0.31)
    }
  } else {
    buckets.paint.push(
      shellPart([
        [-2.11, 0.832, 0.19, 0.717],
        [-1.56, 0.934, 0.15, 0.842],
        [0.44, 0.94, 0.14, 0.91],
        [1.68, 0.945, 0.17, 0.928],
        [2.11, 0.869, 0.218, 0.866],
      ]),
    )
    buckets.glass.push(
      shellPart([
        [-1.39, 0.83, 0.76, 0.85],
        [-0.54, 0.788, 0.78, 1.356],
        [0.63, 0.798, 0.78, 1.364],
        [1.535, 0.788, 0.78, 0.903],
      ]),
    )
    b('paint', 0, 1.351, 0.08, 1.302, 0.043, 1.26)
    b('black', 0, 0.341, 2.12, 1.74, 0.165, 0.047)
    b('light', 0, 0.536, 2.135, 0.429, 0.116, 0.025)
  }
  box.dispose()
  tire.dispose()
  const materials = {
    paint: new T.MeshPhongMaterial({ color: 0xffffff }),
    black: new T.MeshLambertMaterial({ color: 0x141622 }),
    glass: basic(0x122036),
    red: basic(0xff2323),
    light: basic(0xedffff),
  }
  const distant = []
  let paintMesh = null
  const capacity = Math.max(1, sim.cars.length)
  for (const [key, parts] of Object.entries(buckets)) {
    if (!parts.length) continue
    const geo = mergeGeometries(parts, false)
    for (const part of parts) part.dispose()
    const inst = new T.InstancedMesh(geo, materials[key], capacity)
    inst.frustumCulled = false
    inst.castShadow = true
    inst.count = 0
    inst.instanceMatrix.setUsage(T.DynamicDrawUsage)
    scene.add(inst)
    distant.push(inst)
    if (key === 'paint') {
      paintMesh = inst
      for (let i = 0; i < capacity; i++) paintMesh.setColorAt(i, carColors[i] || smartColor)
      paintMesh.instanceColor.setUsage(T.DynamicDrawUsage)
    }
  }
  const dummy = new T.Object3D(),
    interpCar = { x: 0, y: 0, z: 0, yaw: 0, grade: 0, speed: 0 }
  const highDistSq = (sim.race ? 115 : 58) ** 2,
    maxDistSq = 205 ** 2

  return (p, alpha = 1) => {
    let slot = 0
    for (let i = 0; i < sim.cars.length; i++) {
      const c = sim.cars[i]
      if (c.hidden) {
        c.visible = false
        if (make) detailed[i].visible = false
        continue
      }
      sim.carPoseAt(c, alpha, interpCar)
      const dx = interpCar.x - p.x,
        dz = interpCar.z - p.z,
        distSq = dx * dx + dz * dz
      if (distSq >= maxDistSq) {
        c.visible = false
        if (make) detailed[i].visible = false
        continue
      }
      c.visible = true
      interpCar.grade = c.grade || 0
      interpCar.speed = c.speed || 0
      // The route owns c.y and c.grade. Keep its base values intact between frames.
      const pose = roadPose((c.surface ??= {}), interpCar, sim.race, interpCar)
      const high = make && distSq < highDistSq
      if (make) {
        const model = detailed[i]
        if (high) {
          model.setColor?.(c.ml && sim.smartRival ? smartHex : colors[i % 7])
          model.deform(c.damage)
          model.lamps(p.headlights, !sim.race && c.braking, c.damage)
          model.position.set(interpCar.x, pose.y - 0.022, interpCar.z)
          model.rotation.set(Math.atan(pose.grade), -interpCar.yaw, pose.bank, 'YXZ')
        }
        model.visible = high
      }
      if (!high) {
        dummy.position.set(interpCar.x, pose.y, interpCar.z)
        dummy.rotation.set(Math.atan(pose.grade), -interpCar.yaw, pose.bank, 'YXZ')
        dummy.updateMatrix()
        for (let k = 0; k < distant.length; k++) distant[k].setMatrixAt(slot, dummy.matrix)
        if (paintMesh) paintMesh.setColorAt(slot, c.ml && sim.smartRival ? smartColor : carColors[i])
        slot++
      }
    }
    for (let k = 0; k < distant.length; k++) {
      distant[k].count = slot
      distant[k].instanceMatrix.needsUpdate = true
    }
    if (paintMesh && slot > 0 && paintMesh.instanceColor) paintMesh.instanceColor.needsUpdate = true
  }
}
// Use a fixed pool for short trails of mist behind the nearest moving cars.
// Emissions follow distance travelled, even with a variable render rate.
function trafficSpray(scene, glow, sim) {
  const mist = new T.InstancedMesh(
    new T.PlaneGeometry(),
    new T.MeshBasicMaterial({
      map: glow,
      color: 0xcad8e3,
      transparent: true,
      depthWrite: false,
    }),
    96,
  )
  mist.frustumCulled = false
  mist.instanceMatrix.setUsage(T.DynamicDrawUsage)
  mist.count = 0
  scene.add(mist)
  const drops = Array.from({ length: mist.instanceMatrix.count }, () => ({ age: 1 }))
  const last = new Map(),
    pose = new T.Object3D()
  let slot = 0
  return (camera, dt, reset) => {
    const wet = sim.tunnel ? 0 : sim.climate.wet
    if (reset || wet < 0.12) {
      if (mist.count) for (const d of drops) d.age = 1
      last.clear()
      mist.count = 0
      return
    }
    for (const c of sim.cars) {
      if (c.hidden || !c.visible || !c.surface || c.speed < 8 || (c.surface.x - sim.p.x) ** 2 + (c.surface.z - sim.p.z) ** 2 > 60 ** 2) continue
      const prev = last.get(c)
      if (prev && (prev.x - c.surface.x) ** 2 + (prev.z - c.surface.z) ** 2 < 1.44) continue
      const loc = prev || {}
      loc.x = c.surface.x
      loc.z = c.surface.z
      last.set(c, loc)
      for (const side of [-1, 1]) {
        const d = drops[slot++ % drops.length]
        d.x = c.surface.x - 2.1 * sin(c.surface.yaw) + side * 0.8 * cos(c.surface.yaw)
        d.z = c.surface.z + 2.1 * cos(c.surface.yaw) + side * 0.8 * sin(c.surface.yaw)
        d.y = c.surface.y - 2.1 * c.surface.grade + side * 0.8 * c.surface.bank + 0.16
        d.age = 0
        d.size = Math.min(1.4, c.speed / 30)
      }
    }
    mist.count = 0
    mist.material.opacity = 0.24 * wet
    pose.quaternion.copy(camera.quaternion)
    for (const d of drops) {
      if (d.age >= 1) continue
      const size = d.size * (1 - d.age * d.age)
      pose.scale.set(size * (1.25 + d.age), size * (0.63 + 1.3 * d.age), 1)
      pose.position.set(d.x, d.y + d.age * d.size * 0.62, d.z)
      pose.updateMatrix()
      mist.setMatrixAt(mist.count++, pose.matrix)
      d.age += dt * 3.6
    }
    mist.instanceMatrix.needsUpdate = true
  }
}
function tireEffects(scene, glow, rnd) {
  const marks = new T.InstancedMesh(
    new T.PlaneGeometry(),
    new T.MeshBasicMaterial({ color: 0x080914, transparent: true, opacity: 0.55, depthWrite: false }),
    360,
  )
  marks.count = 0
  marks.frustumCulled = false
  scene.add(marks)
  const puff = Array.from({ length: 30 }, () => {
    const cloud = new T.Sprite(
      new T.SpriteMaterial({
        map: glow,
        transparent: true,
        depthWrite: false,
        opacity: 0,
        color: 0xc9cbd4,
      }),
    )
    cloud.visible = false
    scene.add(cloud)
    return cloud
  })
  let index = 0,
    next = 0,
    last = null
  const stamp = new T.Object3D()
  return (p, dt, wet, reset) => {
    if (reset) last = null
    for (const cloud of puff)
      if (cloud.visible) {
        cloud.position.y += 0.94 * dt
        cloud.scale.multiplyScalar(1 + 2.1 * dt)
        cloud.material.opacity -= dt * 0.61
        cloud.visible = cloud.material.opacity > 0
      }
    const drift = p.slip > 0.13 && abs(p.speed) > 5
    const spray = wet && abs(p.speed) > 10
    if (!drift && !spray) {
      last = null
      return
    }
    const tires = p.suspension.wheels
      .slice(2)
      .map(
        (w) =>
          new T.Vector3(
            p.x - sin(p.yaw) * w.mountZ + w.x * cos(p.yaw),
            (p.y || 0) - w.mountZ * (p.grade || 0) + w.x * (p.bank || 0) + 0.044 + w.road,
            p.z + cos(p.yaw) * w.mountZ + w.x * sin(p.yaw),
          ),
      )
    if (last && tires[0].distanceTo(last[0]) < (drift ? 0.16 : 0.65)) return
    tires.forEach((v, i) => {
      const wheel = p.suspension.wheels[i + 2]
      if (!wheel.load || wheel.off) return
      const cloud = puff[next++ % puff.length]
      cloud.visible = true
      cloud.position.copy(v)
      cloud.position.y += 0.12
      if (spray) {
        cloud.position.x -= sin(p.yaw) * 0.47
        cloud.position.z += cos(p.yaw) * 0.47
      }
      cloud.scale.setScalar((drift ? 0.75 : 1.08) + rnd() * 0.56)
      cloud.material.opacity = drift ? 0.47 : Math.min(0.26, abs(p.speed) * 0.0052)
      if (!drift || !last || wheel.curb) return
      const d = v.distanceTo(last[i])
      if (d > 6) return
      stamp.position.lerpVectors(v, last[i], 0.5)
      stamp.rotation.set(-Math.PI / 2, Math.atan2(v.x - last[i].x, v.z - last[i].z), 0, 'YXZ')
      stamp.scale.set(0.25, d + 0.07, 1)
      stamp.updateMatrix()
      marks.setMatrixAt(index++ % 360, stamp.matrix)
      marks.count = Math.min(360, index)
      marks.instanceMatrix.needsUpdate = true
    })
    last = tires
  }
}
function leaves(sim, scene, rnd) {
  const count = 640
  const leaves = new T.InstancedMesh(new T.OctahedronGeometry(0.09), new T.MeshBasicMaterial(), count)
  leaves.frustumCulled = false
  scene.add(leaves)
  const obj = new T.Object3D()
  const a = Array.from({ length: count }, (_, i) => {
    leaves.setColorAt(
      i,
      new T.Color(
        sim.track.id === 'tokyo'
          ? [0xf87a94, 0xffc3db, 0xe3798f][i % 3]
          : [0xe39031, 0xc47325, 0x928649][i % 3],
      ),
    )
    return { x: 9999, z: 9999, y: 0 }
  })
  return (p, dt) => {
    leaves.visible = !sim.tunnel
    if (!leaves.visible) return
    a.forEach((q, i) => {
      if (Math.abs(q.x - p.x) > 52 || Math.abs(q.z - p.z) > 52) {
        q.x = p.x + rnd() * 98 - 49
        q.z = p.z + rnd() * 98 - 49
        q.y = i % 3 ? 0 : rnd() * 8
        if (i % 3 === 0 && !sim.race && !sim.mile) {
          if (i % 2) q.x = Math.round(q.x / sim.stepX) * sim.stepX + (i % 4 === 1 ? 1 : -1) * 9
          else q.z = Math.round(q.z / sim.stepZ) * sim.stepZ + (i % 4 === 2 ? 1 : -1) * 9
        }
      }
      const dx = q.x - p.x,
        dz = q.z - p.z
      if (q.y === 0 && dx * dx + dz * dz < 8 && abs(p.speed) > 9 && rnd() < 0.11)
        q.y = 0.32 + rnd() * 0.84
      if (q.y > 0) {
        q.x += dt * (1.3 + sin(sim.time * 3 + i))
        q.z += dt * cos(sim.time * 3 + i)
        q.y = Math.max(0, q.y - dt * (0.8 + 0.4 * sin(i)))
        if (!q.y && i % 3 === 0) q.x = 9999
      }
      const ground =
        elevation(q.x, q.z, sim.race) +
        (sim.mile?.y || 0) +
        (sim.mile ? sim.mile.grade * (dx * sin(sim.mile.yaw) - dz * cos(sim.mile.yaw)) : 0)
      obj.position.set(q.x, ground + q.y + 0.056, q.z)
      obj.scale.set(0.53, 0.16, 1)
      obj.rotation.set(q.y * 2, i + q.y, q.y * 4)
      obj.updateMatrix()
      leaves.setMatrixAt(i, obj.matrix)
      if (i === count - 1) leaves.instanceMatrix.needsUpdate = true
    })
  }
}
function collisionParticles(scene) {
  const n = 72,
    points = new T.BufferGeometry()
  const coords = new T.BufferAttribute(new Float32Array(n * 6), 3)
  const colors = new T.BufferAttribute(new Float32Array(n * 6), 3)
  points.setAttribute('position', coords)
  points.setAttribute('color', colors)
  const sparks = new T.LineSegments(
    points,
    new T.LineBasicMaterial({
      vertexColors: true,
      blending: T.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    }),
  )
  sparks.frustumCulled = false
  scene.add(sparks)
  const debris = Array.from({ length: n }, () => ({ life: 0 }))
  const fragments = new T.InstancedMesh(
    new T.TetrahedronGeometry(),
    new T.MeshStandardMaterial({ metalness: 0.46, roughness: 0.4 }),
    36,
  )
  fragments.frustumCulled = false
  fragments.count = 0
  scene.add(fragments)
  const pose = new T.Object3D(),
    chipColor = new T.Color()
  let cursor = 0
  return {
    burst(p, m, { nx, nz, x: localX, z: localZ }) {
      const x = p.x + cos(p.yaw) * localX - sin(p.yaw) * localZ
      const z = p.z + sin(p.yaw) * localX + cos(p.yaw) * localZ
      for (let i = 0; i < Math.min(n, m * 2); i++) {
        const k = (Math.random() - 0.5) * Math.min(21, m * 0.8)
        Object.assign(debris[cursor++ % n], {
          x,
          z,
          floor: (p.y || 0) + 0.06,
          y: (p.y || 0) + 0.23 + 0.25 * Math.random(),
          vx: nx * 2 + k * nz,
          vz: nz * 2 - k * nx,
          vy: Math.random() * 3.6,
          chip: m > 9 && i % 2 === 1,
          size: 0.02 + Math.random() * 0.068,
          life: m > 9 && i % 2 === 1 ? 2.2 + Math.random() * 1.5 : 0.16 + Math.random() * 0.48,
        })
      }
    },
    update(dt) {
      let count = 0,
        chips = 0
      for (const q of debris) {
        if (q.life <= 0) continue
        q.life -= dt
        q.vy -= (q.chip ? 9.81 : 14) * dt
        q.x += q.vx * dt
        q.z += q.vz * dt
        q.y += q.vy * dt
        if (q.y < q.floor) {
          q.y = q.floor
          q.vy *= -0.32
          q.vx *= 0.66
          q.vz *= 0.66
        }
        if (q.chip && chips < 36) {
          const size = q.size * Math.min(1, q.life * 2)
          pose.position.set(q.x, q.y, q.z)
          pose.scale.set(size, 0.16 * size, size * 0.63)
          const tumble = q.y > 0.064 ? q.life * 17 : 0
          pose.rotation.set(tumble, q.size * 51, tumble * 0.53)
          pose.updateMatrix()
          fragments.setMatrixAt(chips, pose.matrix)
          fragments.setColorAt(chips++, chipColor.set(q.size < 0.045 ? 0xabb9cb : 0x1e2229))
          continue
        }
        const luminance = clamp(q.life * 5, 0, 1)
        coords.setXYZ(count, q.x, q.y, q.z)
        colors.setXYZ(count++, luminance * 3, luminance * 0.86, luminance * 0.21)
        coords.setXYZ(count, q.x - q.vx * 0.026, q.y - q.vy * 0.026, q.z - q.vz * 0.026)
        colors.setXYZ(count++, 0, 0, 0)
      }
      fragments.count = chips
      if (chips) fragments.instanceMatrix.needsUpdate = fragments.instanceColor.needsUpdate = true
      sparks.visible = !!count
      points.setDrawRange(0, count)
      coords.needsUpdate = colors.needsUpdate = true
    },
  }
}
export class World {
  constructor(canvas) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
    this.camera = new T.PerspectiveCamera(59, 1, 0.065, 1450)
    this.cameraMode = 0
    this.orbit = 0
    this.interp = {
      wheels: Array.from({ length: 4 }, () => ({ height: 0, spin: 0, steer: 0, compression: 0, damage: 0 })),
    }
    this.viewSus = { heave: 0, pitch: 0, roll: 0, wheels: this.interp.wheels, motion: null }
    this.viewPlayer = { suspension: this.viewSus }
    canvas.addEventListener('pointerdown', (e) => {
      if (this.cameraMode === 2 || this.drag != null) return
      this.drag = e.pointerId
      this.lastX = e.clientX
      canvas.setPointerCapture(e.pointerId)
    })
    canvas.addEventListener('pointermove', (e) => {
      if (this.drag !== e.pointerId) return
      this.orbit = angle(this.orbit + ((e.clientX - this.lastX) * 5.6) / innerWidth)
      this.lastX = e.clientX
    })
    canvas.addEventListener('lostpointercapture', () => (this.drag = null))
  }
  clear() {
    if (this.sim && this._onRepair && this.sim.onRepair === this._onRepair) {
      this.sim.onRepair = this._prevOnRepair || null
    }
    this._onRepair = this._prevOnRepair = null
    if (!this.scene) return
    this.player?.cabin?.dispose()
    this.player?.deform(null)
    this.optics?.dispose()
    const resources = new Set()
    this.scene.traverse((obj) => {
      if (obj.shadow) resources.add(obj.shadow)
      if (obj.isInstancedMesh) resources.add(obj)
      if (obj.geometry) resources.add(obj.geometry)
      if (obj.material) {
        resources.add(obj.material)
        for (const value of Object.values(obj.material)) if (value?.isTexture) resources.add(value)
      }
    })
    resources.forEach((r) => r.dispose())
    this.scene = null
  }
  async build(sim, quality, onProgress) {
    this.clear()
    this.sim = sim
    const prevOnRepair = sim.onRepair
    this._prevOnRepair = prevOnRepair || null
    this._onRepair = () => {
      prevOnRepair?.()
      this.repair()
    }
    sim.onRepair = this._onRepair
    const scene = (this.scene = new T.Scene()),
      glow = radial(),
      rnd = random(21)
    onProgress?.(0.06, 'Building road and scenery…')
    this.wind = environment(scene, sim, glow)
    onProgress?.(0.18, 'Loading vehicle model…')
    try {
      this.player = await roadCar(sim.race, sim.track.night, glow, (r) =>
        onProgress?.(0.18 + r * 0.5, 'Loading vehicle model…'),
      )
    } catch (error) {
      console.warn('Using lightweight vehicle', error)
      this.player = vehicle(sim.race, reflections(sim.track.night, rnd), glow, sim.track.night)
    }
    onProgress?.(0.7, 'Preparing traffic and rivals…')
    this.orbit = this.kick = 0
    this.particles = collisionParticles(scene)
    scene.add(this.player.group)
    this.player.group.traverse((obj) => {
      if (obj.isMesh && !obj.material.transparent) obj.castShadow = obj.receiveShadow = true
    })
    this.spray = trafficSpray(scene, glow, sim)
    this.skids = tireEffects(scene, glow, rnd)
    this.contacts = contactShadows(sim, scene)
    this.cars = await traffic(sim, scene)
    onProgress?.(0.86, 'Configuring physics and optics…')
    this.police = createPoliceFleet(sim, scene, glow)
    this.leaves = leaves(sim, scene, rnd)
    this.optics = new Optics(scene, this.renderer, sim.track.night)
    this.snap = true
    this.quality(quality)
    this.cameraMode = 0
    onProgress?.(1, 'Track ready')
  }
  repair() {
    // Restore any deformed 3D body vertices & sprites back to pristine stock geometry
    // without snapping/resetting chase camera, velocity, or world state.
    if (this.player?.repair) this.player.repair()
    else this.player?.deform?.(null)
    if (this.sim?.p?.damage) this.player?.deform?.(this.sim.p.damage)
    this.kick = 0
    for (let i = 0; i < this.interp.wheels.length; i++) this.interp.wheels[i].damage = 0
  }
  impact(m, contact) {
    if (m > 5) this.particles.burst(this.sim.p, m, contact)
    this.kick = Math.min(1, m / 22)
    this.hitTime = 0
    this.hitAxis = contact
  }
  quality(level) {
    this.level = level
    this.renderer.shadowMap.enabled = level !== 'low' && !this.sim.track.night
    this.renderer.shadowMap.type = T.PCFShadowMap
    this.adaptive = level === 'auto'
    this.limit = level === 'high' ? 3200000 : level === 'low' ? 430000 : 1720000
    this.scale = 1
    this.frames = 0
    this.elapsed = 0
  }
  render(dt, alpha = 1) {
    const { camera, renderer, sim } = this,
      p = sim.p
    const w = innerWidth,
      h = innerHeight
    this.elapsed += dt
    this.frames++
    if (this.adaptive && this.elapsed > 1.6) {
      const fps = this.frames / this.elapsed
      if (fps < 40) this.scale = Math.max(0.5, this.scale - 0.13)
      if (fps > 56) this.scale = Math.min(1, this.scale + 0.055)
      this.frames = this.elapsed = 0
    }
    const ratio = Math.min(devicePixelRatio, Math.sqrt(this.limit / (w * h))) * this.scale
    if (this.w !== w || this.h !== h || this.ratio !== ratio) {
      renderer.setSize(w * ratio, h * ratio, false)
      this.w = w
      this.h = h
      this.ratio = ratio
      camera.aspect = w / h
    }
    const ip = sim.poseAt(alpha, this.interp)
    const vs = this.viewSus,
      rp = this.viewPlayer
    vs.heave = ip.heave
    vs.pitch = ip.pitch
    vs.roll = ip.roll
    vs.motion = p.suspension.motion
    p.headlights = sim.tunnel ? 1 : Math.max(1 - sim.climate.day, sim.climate.rain, sim.climate.fog)
    rp.x = ip.x
    rp.y = ip.y
    rp.z = ip.z
    rp.yaw = ip.yaw
    rp.grade = ip.grade
    rp.bank = ip.bank
    rp.slopeX = ip.slopeX
    rp.slopeZ = ip.slopeZ
    rp.steer = ip.steer
    rp.speed = p.speed
    rp.side = p.side
    rp.ax = p.ax
    rp.ay = p.ay
    rp.turn = p.turn
    rp.slip = p.slip
    rp.braking = p.braking
    rp.damage = p.damage
    rp.headlights = p.headlights

    this.particles.update(dt)
    this.skids(p, dt, !sim.tunnel && sim.climate.wet > 0.18, this.snap)
    this.cars(rp, alpha)
    this.police?.(rp, alpha)
    this.contacts(rp)
    this.leaves(rp, dt)
    this.player.update(rp, dt)
    const altitude = ip.y || 0,
      grade = ip.grade || 0
    this.player.group.position.y = altitude
    this.player.group.rotation.set(Math.atan(grade), -ip.yaw, ip.bank || 0, 'YXZ')
    const s = Math.min(1, abs(p.speed) / 76),
      mode = this.cameraMode
    const chase = mode === 0,
      inside = mode === 3 && !!this.player.cabin,
      hood = mode === 2 || mode === 3
    if (this.snap || hood) this.yaw = ip.yaw
    const snapped = this.snap
    this.snap = false
    const drift = hood ? 0 : Math.atan2(p.side, Math.max(6, p.speed))
    this.yaw += angle(ip.yaw + drift * 0.64 - this.yaw) * (1 - Math.exp(-dt * 8.8))
    if (this.drag == null) this.orbit *= Math.exp(-dt * 5.4)
    const yaw = this.yaw + (hood ? 0 : this.orbit),
      dx = sin(yaw),
      dz = -cos(yaw),
      portrait = w < h
    let dist = (chase ? (sim.race ? 6.68 : 6.19) : 9.27) + (portrait ? 2.23 : 0) + s * 0.85
    const suspension = vs
    const eyeSide = sim.race ? 0 : -0.347,
      eyeZ = sim.race ? -0.162 : 0.355
    const y = hood ? (sim.race ? 1.04 : 1.08) : chase ? (sim.race ? 2.08 : 1.94) : 4.47
    if (hood) dist = sim.race ? -0.97 : -0.88
    if (!sim.race && !hood) {
      for (let d = 0.5; d < dist; d += 0.25) {
        const x = ip.x - dx * d,
          z = ip.z - dz * d
        const { x: u, z: v } = sim.city.local(x, z)
        if (
          !sim.city.outside(x, z) &&
          !sim.city.bypass(x, z) &&
          abs(u - Math.round(u / sim.stepX) * sim.stepX) > 12.6 &&
          abs(v - Math.round(v / sim.stepZ) * sim.stepZ) > 12.6
        ) {
          dist = d - 0.5
          break
        }
      }
    }
    const lift = hood ? suspension.heave - dist * suspension.pitch : suspension.heave * 0.42
    camera.position.set(ip.x - dx * dist, y + lift, ip.z - dz * dist)
    if (this.kick > 0.001) {
      this.hitTime += dt
      this.kick *= Math.exp(-dt * 6.6)
      const swing = -this.kick * Math.sin(this.hitTime * 24) * (hood ? 0.12 : 0.49)
      camera.position.x += swing * this.hitAxis.nx
      camera.position.z += swing * this.hitAxis.nz
      camera.position.y += this.kick * 0.106 * Math.sin(this.hitTime * 50)
    }
    camera.lookAt(
      ip.x + dx * 13,
      hood ? -0.14 + lift + suspension.pitch * 8 : chase ? -0.69 : -0.88,
      ip.z + dz * 13,
    )
    camera.fov = (portrait ? 68 : 54) + s * 10
    camera.rotateZ(
      suspension.roll * (hood ? 0.72 : 0.18) +
        (this.kick || 0) * 0.021 * Math.sin((this.hitTime || 0) * 37),
    )
    if (inside) {
      const side = eyeSide
      const lean = clamp(-p.ay * 0.0016, -0.028, 0.028)
      camera.position.addScaledVector(new T.Vector3(dx, 0, dz), dist - eyeZ)
      camera.position.x += (side + lean) * cos(yaw)
      camera.position.z += (side + lean) * sin(yaw)
      camera.position.y +=
        (sim.race ? 0.823 : 1.057) - y + (dist - eyeZ) * suspension.pitch + side * suspension.roll
      camera.rotation.set(
        -0.119 + suspension.pitch * 0.86 - p.ax * 0.0011,
        -yaw - clamp(this.orbit, -1.12, 1.12) - p.turn * 0.063,
        suspension.roll * 0.87,
        'YXZ',
      )
      camera.fov = (portrait ? 91 : sim.race ? 78 : 72) + s * 4
    }
    // Project the road slope onto the camera axes, including when the car
    // slides across a hill or the player orbits the chase camera.
    const along = ip.slopeX * dx + ip.slopeZ * dz
    const across = ip.slopeX * cos(yaw) + ip.slopeZ * sin(yaw)
    camera.position.y += altitude - (inside ? eyeZ : dist) * along
    if (inside) camera.position.y += eyeSide * across
    camera.rotateX(Math.atan(along))
    camera.rotateZ(Math.atan(across) * (hood ? 1 : 0.3))
    const motion = suspension.motion
    const strength =
      (this.roadMotion ?? 1) *
      Math.min(1, Math.hypot(p.speed, p.side) / 5) *
      (hood ? 1 : chase ? 0.84 : 0.66)
    camera.position.y += motion.lift * strength
    camera.rotateX(motion.pitch * strength)
    camera.rotateZ(motion.roll * strength)
    camera.updateProjectionMatrix()
    this.renderer.shadowMap.enabled = this.level !== 'low' && this.scale > 0.64 && sim.climate.day > 0.08
    this.spray(camera, dt, snapped)
    this.wind(dt, camera)
    this.player.cabin?.draw(renderer, this.scene, this.player.group, sim, inside, this.level, ip)
    this.optics.draw(
      renderer,
      camera,
      this.player.group,
      this.adaptive && this.scale < 0.55 ? 'low' : this.level,
      this.kick,
      abs(p.speed),
      sim.climate,
      sim.tunnel,
      !!sim.mile,
      rp,
    )
    if (inside && camera.aspect < 0.92) this.player.cabin.strip.draw(renderer, camera.aspect)
  }
}
