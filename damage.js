const { abs, sin, cos, min, max } = Math
const clamp = (v, a, b) => max(a, min(b, v))
export function damageState() {
  return { events: [], front: 0, rear: 0, left: 0, right: 0, power: 1, aero: 1, drag: 0, aeroBalance: 0 }
}
// Convert the collision normal and point of application to the same car-local
// coordinates as the meshes. Closing speed sets energy, tangent speed sets scuffing.
export function impactAt(p, race, dv, nx, nz, tangent = 0, point = null) {
  const nxLocal = nx * cos(p.yaw) + nz * sin(p.yaw),
    nzLocal = nz * cos(p.yaw) - nx * sin(p.yaw)
  const front = nzLocal >= 0,
    side = abs(nxLocal) > abs(nzLocal)
  const width = race ? 0.95 : 0.91,
    length = race ? (front ? 2.91 : 2.46) : 2.245
  const x = side ? -Math.sign(nxLocal) * width : clamp(point?.x ?? -nxLocal * 2.45, -width, width)
  const z = side ? clamp(point?.z ?? -nzLocal * 4.8, -length, length) : front ? -length : length
  const severity = clamp(1 - Math.exp(-max(0, dv * dv - 3) / (race ? 295 : 444)), 0, 1)
  return {
    x,
    z,
    nx,
    nz,
    nxLocal,
    nzLocal,
    dv,
    tangent,
    severity,
    face: side ? 'side' : front ? 'front' : 'rear',
    radius: side ? 0.64 + severity * 0.96 : 0.58 + severity * 0.81,
    depth: severity * (side ? 0.318 : race ? 0.795 : 0.681),
    race,
  }
}
export function accumulate(state, hit) {
  if (hit.dv < 1.85) return
  const { x, z, severity: s, face } = hit
  const add = (zone, a) => {
    state[zone] = min(1, state[zone] + a * (1 - state[zone]))
  }
  if (face === 'side') {
    add(x > 0 ? 'right' : 'left', s)
    add(z > 0 ? 'rear' : 'front', s * min(1, abs(z) * 0.34))
  } else {
    add(face, s)
    add(x > 0 ? 'right' : 'left', s * abs(x) * 0.62)
  }
  // Losing front wing load moves the pressure center rearward and vice versa.
  const frontLoss = 0.26 * state.front,
    rearLoss = 0.23 * state.rear
  state.aero = 1 - frontLoss - rearLoss
  state.aeroBalance = 0.55 * frontLoss - 0.45 * rearLoss
  state.power = 1 - 0.32 * (hit.race ? state.rear : state.front)
  state.drag = 0.12 * (state.left + state.right) + 0.24 * state.front + 0.1 * state.rear
  state.events.push(hit)
}
