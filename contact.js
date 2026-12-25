import * as T from './vendor/three.module.min.js'

// Ambient occlusion under the floor, wings and contact patches. Generate the
// penumbra directly so the result doesn't depend on canvas blur support.
function footprint(formula) {
  const w = 128,
    h = 256
  const pixels = new Uint8Array(w * h * 4)
  function shade(x, z, a, b, blur) {
    const d = Math.hypot(Math.max(0, x - a), Math.max(0, Math.abs(z) - b))
    const t = Math.max(0, 1 - d / blur)
    return t * t * (3 - 2 * t)
  }
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const x = Math.abs((i + 0.5) / w - 0.5) * 3.5,
        z = (0.5 - (j + 0.5) / h) * 7.4
      const floor = formula
        ? Math.max(
            0.92 * shade(x, z - 0.23, 0.58, 1.05, 0.6),
            0.78 * shade(x, z, 0.22, 1.96, 0.47),
            0.71 * shade(x, z + 2.58, 0.79, 0.12, 0.37),
            0.5 * shade(x, z - 2.17, 0.44, 0.06, 0.5),
          )
        : Math.max(0.93 * shade(x, z, 0.63, 1.76, 0.6), 0.48 * shade(x, z, 0.61, 1.61, 1.04))
      const axle = formula ? Math.abs(z) - 1.7 : z < 0 ? z + 1.303 : z - 1.242
      const tire = Math.abs(x - 0.79)
      const occlusion = Math.max(
        floor,
        0.99 * shade(tire, axle, 0.13, 0.09, 0.21),
        0.71 * shade(tire, axle, 0.11, 0.19, 0.35),
      )
      const k = (j * w + i) * 4
      pixels[k] = pixels[k + 1] = pixels[k + 2] = 255
      pixels[k + 3] = Math.round(255 * occlusion)
    }
  const map = new T.DataTexture(pixels, w, h)
  map.generateMipmaps = true
  map.minFilter = T.LinearMipmapLinearFilter
  map.magFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

// One draw for every car, including distant traffic and low graphics mode.
export function contactShadows(sim, scene) {
  const shadows = new T.InstancedMesh(
    new T.PlaneGeometry(3.5, 7.4).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({
      color: 0x03040a,
      map: footprint(sim.race),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    }),
    sim.cars.length + (sim.policeFleet?.length || 0) + 1,
  )
  shadows.frustumCulled = false
  shadows.renderOrder = -1
  shadows.instanceMatrix.setUsage(T.DynamicDrawUsage)
  scene.add(shadows)
  const pose = new T.Object3D()
  function add(c) {
    if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.yaw)) return
    pose.position.set(c.x, (c.y || 0) + 0.032, c.z)
    pose.rotation.set(Math.atan(c.grade || 0), -c.yaw, c.bank || 0, 'YXZ')
    pose.updateMatrix()
    shadows.setMatrixAt(shadows.count++, pose.matrix)
  }
  return (p) => {
    shadows.count = 0
    add(p)
    for (const c of sim.cars)
      if (!c.hidden && c.visible && c.surface) add(c.surface)
    for (const cop of sim.policeFleet || [])
      if (!cop.hidden && cop.visible && cop.surface) add(cop.surface)
    shadows.instanceMatrix.needsUpdate = true
  }
}
