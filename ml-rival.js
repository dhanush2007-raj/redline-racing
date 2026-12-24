import { SMART_RIVAL_MODEL } from './smart-rival-weights.js'

const { abs, sin, cos, tanh, exp, sqrt, atan2, min, max } = Math
const clamp = (v, a, b) => max(a, min(b, v))
const wrapAngle = (v) => ((((v + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI
const sigmoid = (x) => 1 / (1 + exp(-clamp(x, -20, 20)))

export const RIVAL_INPUT_DIM = 14
export const RIVAL_HIDDEN_DIM = 32
export const RIVAL_OUTPUT_DIM = 3

let activeModel = SMART_RIVAL_MODEL

export function setSmartRivalModel(model) {
  activeModel = model
}

export function getSmartRivalModel() {
  return activeModel
}

export function curvatureAt(road, s, d) {
  return wrapAngle(road.at(s + d + 10).yaw - road.at(s + d - 10).yaw) / 20
}

// Extract 14 bounded state/track/environment features without heap allocation.
export function extractRivalFeatures(out, sim, car, ref, targetOffset, paceScale, trafficBrake) {
  const road = sim.road
  const s = ref.s
  const headingErr = wrapAngle(ref.yaw - car.yaw)
  out[0] = clamp(car.speed / 85, -0.5, 1.6)
  out[1] = clamp((car.side || 0) / 20, -1.5, 1.5)
  out[2] = clamp((car.turn || 0) / 2.7, -1.5, 1.5)
  out[3] = clamp(ref.offset / 10, -1.5, 1.5)
  out[4] = clamp(headingErr, -1.5, 1.5)
  out[5] = clamp((targetOffset - ref.offset) / 8, -1.5, 1.5)
  out[6] = clamp(curvatureAt(road, s, 10) * 25, -1.5, 1.5)
  out[7] = clamp(curvatureAt(road, s, 30) * 25, -1.5, 1.5)
  out[8] = clamp(curvatureAt(road, s, 60) * 25, -1.5, 1.5)
  out[9] = clamp(curvatureAt(road, s, 100) * 25, -1.5, 1.5)
  out[10] = clamp(curvatureAt(road, s, 145) * 25, -1.5, 1.5)
  out[11] = clamp(sim.climate?.wet || 0, 0, 1)
  out[12] = clamp(paceScale, 0.5, 1.3)
  out[13] = clamp(trafficBrake, 0, 1)
  return out
}

// Pre-allocated scratch buffers so 120 Hz inference produces zero GC churn.
const normBuf = new Float32Array(RIVAL_INPUT_DIM)
const h1Buf = new Float32Array(RIVAL_HIDDEN_DIM)
const h2Buf = new Float32Array(RIVAL_HIDDEN_DIM)

// 14 -> 32 (tanh) -> 32 (tanh) -> 3 ([tanh steer, sigmoid gas, sigmoid brake])
export function inferSmartRival(features, model = activeModel) {
  if (!model) return null
  const { mean, std, w1, b1, w2, b2, w3, b3 } = model
  const inDim = RIVAL_INPUT_DIM
  const hid = RIVAL_HIDDEN_DIM
  for (let i = 0; i < inDim; i++) {
    normBuf[i] = (features[i] - mean[i]) / (std[i] || 1)
  }
  for (let j = 0; j < hid; j++) {
    let sum = b1[j]
    const row = j * inDim
    for (let i = 0; i < inDim; i++) sum += w1[row + i] * normBuf[i]
    h1Buf[j] = tanh(sum)
  }
  for (let j = 0; j < hid; j++) {
    let sum = b2[j]
    const row = j * hid
    for (let i = 0; i < hid; i++) sum += w2[row + i] * h1Buf[i]
    h2Buf[j] = tanh(sum)
  }
  let s0 = b3[0],
    s1 = b3[1],
    s2 = b3[2]
  for (let i = 0; i < hid; i++) {
    const h = h2Buf[i]
    s0 += w3[i] * h
    s1 += w3[hid + i] * h
    s2 += w3[2 * hid + i] * h
  }
  return {
    steer: clamp(tanh(s0), -1, 1),
    gas: clamp(sigmoid(s1), 0, 1),
    brake: clamp(sigmoid(s2), 0, 1),
  }
}

// High-skill physics teacher used to generate Behavior Cloning + DAgger labels
// (and as a safe fallback only if no trained weights are loaded).
export function expertRivalPolicy(sim, car, ref, targetOffset, paceScale = 1, trafficBrake = 0) {
  const road = sim.road
  const speed = Math.max(0, car.speed)
  const look = 8 + speed * 0.44
  const clampedTarget = clamp(targetOffset, -7.2, 7.2)
  const goal = road.at(ref.s + look, clampedTarget)
  const aimYaw = atan2(goal.x - car.x, car.z - goal.z)
  const headingErr = wrapAngle(aimYaw - car.yaw)
  const crossErr = clampedTarget - ref.offset
  const driftSlip = atan2(car.side || 0, Math.max(speed, 5))

  // Compute physical steering demand normalized to [-1, 1] matching the Smart Rival rack envelope.
  const maxLock = Math.min(0.64, 0.52 / (1 + (speed * speed) / 260))
  const desiredWheel =
    headingErr * (1.26 + 0.008 * speed) +
    clamp(crossErr * 0.02, -0.14, 0.14) -
    driftSlip * 0.72 -
    (car.turn || 0) * 0.085
  const steer = clamp(desiredWheel / Math.max(0.015, maxLock), -1, 1)

  // Curvature-aware speed profile matched to real F1 tire + steering-rack cornering envelope.
  const wet = sim.climate?.wet || 0
  const wetScale = 1 - 0.115 * wet
  const wetCorner = 1 - 0.21 * wet
  const gripBoost = clamp(0.92 + 0.14 * paceScale, 0.95, 1.14)
  const latBudget = 13.4 * wetCorner * gripBoost * clamp(paceScale, 0.55, 1.16)
  const brakeSlope = 23 * wetScale * wetScale * gripBoost
  let targetSpeed = 80 * paceScale
  for (let d = 0; d <= 145; d += 10) {
    const k = abs(curvatureAt(road, ref.s, d))
    targetSpeed = min(targetSpeed, sqrt(latBudget / (k + 0.0005) + brakeSlope * max(0, d - 6)))
  }
  // Slow smoothly if wide or sliding to recover cleanly onto the racing line without tank-slapping.
  if (abs(ref.offset) > 8.2) targetSpeed = min(targetSpeed, 34 * paceScale)
  if (abs(driftSlip) > 0.16) targetSpeed *= 0.82
  // Respect traffic blocking directly ahead in same lane.
  if (trafficBrake > 0) targetSpeed *= clamp(1 - trafficBrake * 0.72, 0.22, 1)

  const err = targetSpeed - car.speed
  let gas = 0,
    brake = 0
  if (err >= 0) {
    gas = clamp(0.28 + err / 6, 0, 1)
    // Trail off throttle smoothly under heavy lateral slip
    if (abs(driftSlip) > 0.18) gas *= 0.65
  } else {
    brake = clamp((-err - 0.6) / 8.5, 0, 1)
    if (brake < 0.08) gas = clamp(0.25 + err * 0.2, 0, 0.25)
  }
  if (trafficBrake > 0.65) {
    gas = 0
    brake = max(brake, trafficBrake)
  }
  return { steer, gas, brake }
}
