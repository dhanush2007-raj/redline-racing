import * as T from './vendor/three.module.min.js'

const { abs, sin, max, min } = Math
const unit = (x) => max(0, min(x, 1))
const smooth = (t) => t * t * (3 - 2 * t)

// A shared, continuous displacement field keeps panel seams, trim and lights
// together. Evaluate in metres on the original body, independent of GLB transforms.
export function crush(out, x, y, z, hit) {
  const side = hit.face === 'side'
  const lateral = side ? z - hit.z : x - hit.x
  const inward = side ? abs(hit.x) - Math.sign(hit.x) * x : abs(hit.z) - Math.sign(hit.z) * z
  const reach = side ? 0.74 : hit.race ? 1.46 : 1.31
  if (inward >= reach || abs(lateral) > hit.radius * 2.1) return 0
  const t = unit(inward / reach)
  const across = lateral / hit.radius
  const cage = hit.race ? 1 : 1 - 0.95 * smooth(unit((y - 0.83) / 0.49))
  const weight = (1 - smooth(t)) * Math.exp(-1.42 * across * across) * cage
  if (weight < 0.001) return 0
  const amount = hit.depth * weight
  const ridge = sin(17 * inward + 2.5 * lateral + 1.2 * sin(6 * lateral))
  const buckle = 1 - abs(ridge)
  const crease = 0.038 * sin(37 * y + 6 * lateral + ridge) + 0.023 * sin(31 * lateral + 13 * y + ridge)
  const shear = Math.tanh(hit.tangent / 19) * 0.18
  const push = amount * (1 + crease - 0.08 * buckle)
  out.x = hit.nxLocal * push + amount * (hit.nzLocal * shear + 0.065 * sin(7 * x + ridge))
  out.z = hit.nzLocal * push - amount * hit.nxLocal * shear
  // Sheet metal folds upwards at the hinge. A formula wing twists at the
  // impacted end. Low bumper edges are constrained by the ground.
  const fold = side
    ? 0.14 * ridge
    : hit.race
      ? 0.14 + 0.47 * x * x + 0.18 * ridge
      : (0.086 + 0.345 * buckle + 0.37 * sin(t * Math.PI)) * smooth(unit((y - 0.38) / 0.37)) - 0.08
  out.y = amount * (fold + crease * 1.22)
  return weight * Math.sqrt(hit.severity)
}

function deform(mesh, hit) {
  const original = mesh.geometry
  const pos = original.attributes.position
  if (mesh.matrixAutoUpdate) mesh.updateMatrix()
  const model = mesh.matrix,
    inverse = model.clone().invert()
  const v = new T.Vector3(),
    next = new T.Vector3(),
    delta = new T.Vector3()
  // Preserve the shared geometry for unhit opponents and for instant repairs.
  // Quantized GLBs need a float position buffer to store dents outside the
  // original accessor range. Keep winding and object transforms intact.
  const rest = mesh.userData.pristine || original
  const base = rest.attributes.position
  const scar = original.attributes.damageCoord
  let g = original
  let dirty = false
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(base, i).applyMatrix4(model)
    const wear = crush(delta, v.x, v.y, v.z, hit)
    if (!wear) continue
    if (!mesh.userData.pristine) {
      g = new T.BufferGeometry()
      g.setIndex(rest.index)
      for (const [key, attr] of Object.entries(rest.attributes)) {
        if (!['position', 'normal', 'tangent', 'damageCoord'].includes(key)) g.setAttribute(key, attr)
      }
      const attr = new T.BufferAttribute(new Float32Array(pos.count * 3), 3)
      for (let j = 0; j < pos.count; j++) attr.setXYZ(j, pos.getX(j), pos.getY(j), pos.getZ(j))
      g.setAttribute('position', attr)
      g.setAttribute('damageCoord', new T.BufferAttribute(new Float32Array(pos.count * 4), 4))
      mesh.userData.pristine = rest
      mesh.geometry = g
    }
    next.fromBufferAttribute(pos, i).applyMatrix4(model).sub(v)
    // Diminishing plastic travel for repeated blows to the same panel.
    next.x += delta.x * unit(1 - abs(next.x) / 0.39)
    next.y += delta.y * unit(1 - abs(next.y) / 0.48)
    next.z += delta.z * unit(1 - abs(next.z) / 0.85)
    next.add(v)
    next.y = max(min(v.y, 0.055), next.y)
    next.applyMatrix4(inverse)
    g.attributes.position.setXYZ(i, next.x, next.y, next.z)
    const old = scar?.getW(i) || 0
    g.attributes.damageCoord.setXYZW(i, v.x, v.y, v.z, old + (1 - old) * wear)
    dirty = true
  }
  if (!dirty) return
  g.computeVertexNormals()
  // Retain artist-authored normals on untouched sections of large meshes.
  const normals = g.attributes.normal
  if (rest.attributes.normal)
    for (let i = 0; i < pos.count; i++) {
      if (!g.attributes.damageCoord.getW(i)) {
        v.fromBufferAttribute(rest.attributes.normal, i)
        normals.setXYZ(i, v.x, v.y, v.z)
      }
    }
  g.attributes.position.needsUpdate = g.attributes.damageCoord.needsUpdate = true
  g.computeBoundingSphere()
}

export function bodyDamage(body) {
  let current,
    count = 0
  return (state) => {
    if (current !== state) {
      if (count)
        for (const child of body.children) {
          if (child.userData.pristine) {
            child.geometry.dispose()
            child.geometry = child.userData.pristine
            delete child.userData.pristine
          }
          if (child.isSprite && child.userData.rest) {
            child.position.copy(child.userData.rest)
            child.visible = true
          }
        }
      current = state
      count = 0
    }
    while (count < (state?.events.length || 0)) {
      const hit = state.events[count++]
      for (const child of body.children) {
        if (child.isMesh && !child.userData.driver) deform(child, hit)
        if (child.isSprite) {
          const rest = (child.userData.rest ??= child.position.clone())
          const delta = new T.Vector3()
          const wear = crush(delta, rest.x, rest.y, rest.z, hit)
          if (wear) child.position.add(delta)
          if (wear > 0.32) child.visible = false
        }
      }
    }
  }
}
