// Long vertical curves in world metres. All intersecting streets use the
// same continuous surface, including the transitions from the grid to outer roads.
// Amplitude and spatial frequencies (radians/metre) avoid a regular rhythm.
const waves = [
  [0.295, 0.006, 0.049, 0.42],
  [0.25, 0.043, -0.013, 1.82],
  [0.078, -0.065, 0.067, 2.17],
  [0.033, 0.097, 0.082, 3.79],
]
const { sin, cos } = Math

export function elevation(x, z, race = false, sample = null, vx = 0, vz = 0) {
  let height = 0,
    dx = 0,
    dz = 0,
    accel = 0
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i],
      a = w[0] * (race ? 0.34 : 1),
      kx = w[1],
      kz = w[2]
    const phase = kx * x + kz * z + w[3],
      h = a * sin(phase)
    height += h
    if (sample) {
      const slope = a * cos(phase)
      dx += slope * kx
      dz += slope * kz
      // Second directional derivative along the velocity, in m/s².
      accel -= h * (vx * kx + vz * kz) ** 2
    }
  }
  if (sample) {
    sample.slopeX = dx
    sample.slopeZ = dz
    sample.normalAccel = accel
  }
  return height
}

// Compose the fine elevation profile with the mountain road's base grade.
export function roadPose(out, pose, race, base) {
  const { x, z, yaw, speed = 0, side = 0 } = pose
  const s = sin(yaw),
    c = cos(yaw)
  const grade = base?.grade || 0
  out.x = x
  out.z = z
  out.yaw = yaw
  out.rise = elevation(x, z, race, out, speed * s + side * c, side * s - speed * c)
  out.y = (base?.y || 0) + out.rise
  out.waveX = out.slopeX
  out.waveZ = out.slopeZ
  if (grade) {
    out.slopeX += grade * sin(base.yaw)
    out.slopeZ -= grade * cos(base.yaw)
  }
  out.grade = out.slopeX * s - out.slopeZ * c
  out.bank = Math.atan((out.slopeX * c + out.slopeZ * s) / Math.hypot(1, out.grade))
  return out
}

// Set static props on the road. Shear only low strips (paint, curbs, etc.)
// to the tangent so upright poles and trees stay vertical.
const surface = {}
export function groundInstance(matrix, race = false, tilt = false) {
  const e = matrix.elements
  e[13] += elevation(e[12], e[14], race, tilt ? surface : null)
  if (tilt) for (let i = 0; i <= 8; i += 4) e[i + 1] += surface.slopeX * e[i] + surface.slopeZ * e[i + 2]
}
