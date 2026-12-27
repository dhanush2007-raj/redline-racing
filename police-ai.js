import { POLICE_AI_MODEL } from './police-ai-weights.js'

const { sin, cos, abs, hypot, atan2, atan, tanh, exp, sqrt, min, max, round, floor, ceil } = Math
const clamp = (v, a, b) => max(a, min(b, v))
const wrap = (v, n) => ((v % n) + n) % n
const wrapAngle = (v) => wrap(v + Math.PI, Math.PI * 2) - Math.PI
const sigmoid = (x) => 1 / (1 + exp(-clamp(x, -20, 20)))

export const POLICE_INPUT_DIM = 20
export const POLICE_HIDDEN_DIM = 48
export const POLICE_OUTPUT_DIM = 3
export const POLICE_CRASH_THRESHOLD = 2 // > 2 crashes (i.e. 3rd crash) triggers pursuit
export const POLICE_PURSUIT_SECONDS = 70
export const POLICE_SEARCH_SECONDS = 22

// Pre-allocated role assignment buffers for up to 5 chasing cruisers (zero GC churn at 120 Hz).
const MAX_POLICE = 5
const roleCostMat = new Float32Array(MAX_POLICE * MAX_POLICE)
const roleCurAssign = new Int8Array(MAX_POLICE)
const roleBestAssign = new Int8Array(MAX_POLICE)
const roleWorkPerm = new Int8Array(MAX_POLICE)
const roleUsed = new Uint8Array(MAX_POLICE)
const ROLE_RETENTION_BONUS = 11.5
const ROLE_HOLD_BONUS = 8.0
const ROLE_SWITCH_MARGIN = 15.0
const ROLE_HOLD_SECONDS = 0.75

const POLICE_WHEELBASE = 2.76
const SAMPLE_COUNT = 15
const SAMPLE_DS = 7.5
const DIAG_COS = cos(0.488692) // cos(28 deg)
const DIAG_SIN = sin(0.488692) // sin(28 deg)

let activePoliceModel = POLICE_AI_MODEL

export function setPoliceModel(model) {
  activePoliceModel = model
}

export function getPoliceModel() {
  return activePoliceModel
}

// Pre-allocated 7x7 city-grid Dijkstra buffers (49 nodes, zero GC churn at 120 Hz).
const GRID_N = 7
const GRID_SIZE = GRID_N * GRID_N
const dijDist = new Float32Array(GRID_SIZE)
const dijParent = new Int8Array(GRID_SIZE)
const dijVisited = new Uint8Array(GRID_SIZE)
const pathNodeX = new Int8Array(GRID_SIZE)
const pathNodeZ = new Int8Array(GRID_SIZE)

// Pre-allocated world-space trajectory sample buffers (zero GC churn at 120 Hz).
const sampX = new Float64Array(SAMPLE_COUNT)
const sampZ = new Float64Array(SAMPLE_COUNT)
const sampYaw = new Float64Array(SAMPLE_COUNT)

// Pre-allocated sensor scratch structs.
const wallScratch = {
  leftClear: 10,
  rightClear: 10,
  frontClear: 45,
  frontLeftClear: 36,
  frontRightClear: 36,
}
const obsScratch = {
  obsDist: 36,
  obsLat: 0,
  obsClosing: 0,
  inLaneGap: 36,
  inLaneLeadSpeed: 40,
  leftBlocked: false,
  rightBlocked: false,
  trafficPenalty: 0,
}

function nodeId(ix, iz) {
  return (ix + 3) * GRID_N + (iz + 3)
}

// Exact Dijkstra over 49 grid intersections weighted by block lengths (sx vs sz).
// Populates pathNodeX[0..len-1], pathNodeZ[0..len-1] from start -> goal and returns path length.
function solveGridPath(startIx, startIz, goalIx, goalIz, sx, sz, city = null) {
  let sIx = clamp(round(startIx), -3, 3)
  let sIz = clamp(round(startIz), -3, 3)
  let gIx = clamp(round(goalIx), -3, 3)
  let gIz = clamp(round(goalIz), -3, 3)
  if (city?.isBlockedNode?.(sIx, sIz)) sIx = 0
  if (city?.isBlockedNode?.(gIx, gIz)) gIx = 0
  const start = nodeId(sIx, sIz)
  const goal = nodeId(gIx, gIz)
  if (start === goal) {
    pathNodeX[0] = gIx
    pathNodeZ[0] = gIz
    return 1
  }

  dijDist.fill(1e9)
  dijParent.fill(-1)
  dijVisited.fill(0)
  dijDist[start] = 0

  for (let iter = 0; iter < GRID_SIZE; iter++) {
    let u = -1,
      best = 1e9
    for (let i = 0; i < GRID_SIZE; i++) {
      if (!dijVisited[i] && dijDist[i] < best) {
        best = dijDist[i]
        u = i
      }
    }
    if (u === -1 || u === goal) break
    dijVisited[u] = 1
    const ux = floor(u / GRID_N) - 3
    const uz = (u % GRID_N) - 3
    for (let k = 0; k < 4; k++) {
      const vx = ux + (k === 0 ? 1 : k === 1 ? -1 : 0)
      const vz = uz + (k === 2 ? 1 : k === 3 ? -1 : 0)
      if (vx < -3 || vx > 3 || vz < -3 || vz > 3) continue
      if (city?.isBlockedNode?.(vx, vz)) continue
      const v = nodeId(vx, vz)
      if (dijVisited[v]) continue
      const nd = best + (k < 2 ? sx : sz)
      if (nd < dijDist[v]) {
        dijDist[v] = nd
        dijParent[v] = u
      }
    }
  }

  let count = 0
  let cur = goal
  while (cur !== -1 && count < GRID_SIZE) {
    pathNodeX[count] = floor(cur / GRID_N) - 3
    pathNodeZ[count] = (cur % GRID_N) - 3
    count++
    if (cur === start) break
    cur = dijParent[cur]
  }
  // Reverse in place so index 0 is start and count-1 is goal.
  for (let i = 0, j = count - 1; i < j; i++, j--) {
    const tx = pathNodeX[i],
      tz = pathNodeZ[i]
    pathNodeX[i] = pathNodeX[j]
    pathNodeZ[i] = pathNodeZ[j]
    pathNodeX[j] = tx
    pathNodeZ[j] = tz
  }
  return count
}

// Find next grid intersection (ix, iz) on shortest path from start to goal on the 7x7 city grid.
export function nextCityIntersection(startIx, startIz, goalIx, goalIz, sx, sz, city = null) {
  const len = solveGridPath(startIx, startIz, goalIx, goalIz, sx, sz, city)
  if (len <= 1) return { ix: pathNodeX[0], iz: pathNodeZ[0], nextIx: pathNodeX[0], nextIz: pathNodeZ[0] }
  const i1 = min(1, len - 1)
  const i2 = min(2, len - 1)
  return { ix: pathNodeX[i1], iz: pathNodeZ[i1], nextIx: pathNodeX[i2], nextIz: pathNodeZ[i2] }
}

// Zero-allocation boolean wall check matching city.wall() geometry (respecting open bypass/mountain gateways).
function isWallAt(city, x, z, margin = 0.25) {
  if (city.outside(x, z)) {
    return abs(city.region.nearest(x, z).offset) > 8.9 - margin
  }
  if (city.bypass(x, z)) {
    return abs(city.nearest(x, z).offset) > 8.9 - margin
  }
  const loc = city.local(x, z)
  const lx = loc.x,
    gz = loc.z
  if (abs(gz) > city.Z + 9.0 - margin) return true
  if (abs(lx) > city.X + 9.0 - margin) {
    // Allow open gateway corridors at (x = +/-X, z = +/-sz).
    if (abs(abs(gz) - city.sz) < 8.8) return false
    return true
  }
  if (city.isPalace?.(lx, gz, 9.2 - margin)) return true
  const dx = abs(lx - round(lx / city.sx) * city.sx)
  const dz = abs(gz - round(gz / city.sz) * city.sz)
  return dx > 9.2 - margin && dz > 9.2 - margin
}

// Check clear visual line-of-sight from a police cruiser to a world point (tx, tz) against city walls & tunnels.
export function hasPoliceLineOfSight(sim, cop, tx, tz) {
  if (!sim || sim.race || !sim.city || !cop || cop.hidden) return false
  const city = sim.city
  const dx = tx - cop.x,
    dz = tz - cop.z
  const dist = hypot(dx, dz)
  const wet = clamp(sim.climate?.wet || 0, 0, 1)
  const maxSight = 155 * (1 - 0.12 * wet)
  if (dist > maxSight) return false

  // Tunnel occlusion: if one end is inside any tunnel/underpass and the other is outside (>28 m apart), sight is blocked.
  const cOut = city.outside(cop.x, cop.z)
  const tOut = city.outside(tx, tz)
  if (dist > 28) {
    const cTun = city.surfaceAt(cop.x, cop.z).tunnel
    const tTun = city.surfaceAt(tx, tz).tunnel
    if (cTun !== tTun) return false
  }
  if (dist <= 6) return true

  // On open mountain/bypass curves within visual road-arc distance on the same spline, avoid false occlusion on gentle sweeps
  // (still blocked by tunnel occlusion above, distance > maxSight, or tight hairpins > 130 m).
  const bothOut = cOut && tOut
  const bothByp = !cOut && !tOut && city.bypass(cop.x, cop.z) && city.bypass(tx, tz)
  if ((bothOut || bothByp) && dist < 130) {
    const spl = bothOut ? city.region : city
    const ds = abs(spl.nearest(tx, tz).s - spl.nearest(cop.x, cop.z).s)
    if (ds < 135) return true
  }

  // Straight-line wall raycast checking solid city building blocks & canyon/outer walls.
  const step = 3.2
  const ux = dx / dist,
    uz = dz / dist
  for (let d = step; d < dist - 1.8; d += step) {
    if (isWallAt(city, cop.x + ux * d, cop.z + uz * d, -0.35)) return false
  }
  return true
}

// Compute distinct nearby search intersections around a last-seen world coordinate for lost-sight search phase.
function getSearchWaypoints(city, lastX, lastZ, lastYaw, roleIdx) {
  const cLoc = city.local(lastX, lastZ)
  const baseIx = clamp(round(cLoc.x / city.sx), -3, 3)
  const baseIz = clamp(round(cLoc.z / city.sz), -3, 3)
  const fx = sin(lastYaw),
    fz = -cos(lastYaw)
  const w1 = city.local(lastX + fx * 0.5, lastZ + fz * 0.5)
  const lFx = w1.x - cLoc.x,
    lFz = w1.z - cLoc.z
  // Cardinal direction the player was last seen heading
  let dIx = 0,
    dIz = 0
  if (abs(lFx) >= abs(lFz)) dIx = lFx >= 0 ? 1 : -1
  else dIz = lFz >= 0 ? 1 : -1
  const rIx = -dIz,
    rIz = dIx

  // Priority ordered candidate offsets: ahead along last heading, left/right cross streets, diagonal flank, behind.
  const patterns = [
    [
      [dIx, dIz],
      [dIx + rIx, dIz + rIz],
      [rIx, rIz],
      [0, 0],
    ],
    [
      [2 * dIx, 2 * dIz],
      [dIx - rIx, dIz - rIz],
      [-rIx, -rIz],
      [dIx, dIz],
    ],
    [
      [rIx, rIz],
      [dIx + rIx, dIz + rIz],
      [-dIx, -dIz],
      [0, 0],
    ],
    [
      [-rIx, -rIz],
      [dIx - rIx, dIz - rIz],
      [-dIx, -dIz],
      [0, 0],
    ],
    [
      [-dIx, -dIz],
      [-dIx + rIx, -dIz + rIz],
      [-dIx - rIx, -dIz - rIz],
      [dIx, dIz],
    ],
  ]
  const pat = patterns[roleIdx % patterns.length]
  const out = []
  for (let i = 0; i < pat.length; i++) {
    const ix = clamp(baseIx + pat[i][0], -3, 3)
    const iz = clamp(baseIz + pat[i][1], -3, 3)
    if (city.isBlockedNode?.(ix, iz)) continue
    if (!out.some((q) => q[0] === ix && q[1] === iz)) out.push([ix, iz])
  }
  // Ensure at least 2 distinct unblocked nodes even at map corners or beside the Imperial Palace.
  if (out.length < 2) {
    const altIx = baseIx > 0 ? baseIx - 1 : baseIx + 1
    if (!city.isBlockedNode?.(altIx, baseIz) && !out.some((q) => q[0] === altIx && q[1] === baseIz)) {
      out.push([altIx, baseIz])
    } else {
      const altIz = baseIz > 0 ? baseIz - 1 : baseIz + 1
      out.push([baseIx, altIz])
    }
  }
  if (out.length < 2) out.push([0, 0])
  return out
}

// Road-aware, hysteresis-stabilized role assignment across active chasing cruisers (0=rear tail-blocker,
// 1=front blocker chosen by who can get ahead along the roads, 2=left flank, 3=right flank, 4=rear-quarter/escape wedge).
export function assignPoliceRoles(sim, chasingList, dt) {
  const n = min(chasingList.length, MAX_POLICE)
  if (n === 0) return 0

  for (let i = 0; i < n; i++) {
    chasingList[i].roleHold = max(0, (chasingList[i].roleHold || 0) - dt)
  }

  // While sight is lost, keep existing unique search roles stable to avoid thrashing search routes.
  if (sim.wanted?.sightLost) {
    roleUsed.fill(0)
    let valid = true
    for (let i = 0; i < n; i++) {
      const r = chasingList[i].roleIdx
      if (r == null || r < 0 || r >= n || roleUsed[r]) {
        valid = false
        break
      }
      roleUsed[r] = 1
    }
    if (!valid) {
      for (let i = 0; i < n; i++) chasingList[i].roleIdx = i
    }
    return 0
  }

  if (n === 1) {
    const prev = chasingList[0].roleIdx
    chasingList[0].roleIdx = 0
    return prev !== 0 ? 1 : 0
  }

  const p = sim.p
  const city = sim.city
  const pFx = sin(p.yaw),
    pFz = -cos(p.yaw)
  const pRx = cos(p.yaw),
    pRz = sin(p.yaw)
  const pSpeed = abs(p.speed || 0)
  const pOut = city ? city.outside(p.x, p.z) : false
  const pByp = city && !pOut ? city.bypass(p.x, p.z) : false
  const pSpl = pOut ? city.region : pByp ? city : null
  const pRef = pSpl ? pSpl.nearest(p.x, p.z) : null
  const pAlign = pRef ? (cos(pRef.yaw - p.yaw) >= 0 ? 1 : -1) : 1
  const pLoc = city && !pSpl ? city.local(p.x, p.z) : null
  let pOnVert = true,
    pDir = -1,
    pIx = 0,
    pIz = 0,
    aheadIx = 0,
    aheadIz = 0,
    pDistToAhead = 0

  if (pLoc) {
    pIx = clamp(round(pLoc.x / city.sx), -3, 3)
    pIz = clamp(round(pLoc.z / city.sz), -3, 3)
    pOnVert = abs(pLoc.x - pIx * city.sx) <= abs(pLoc.z - pIz * city.sz)
    const pW1 = city.local(p.x + pFx * 0.5, p.z + pFz * 0.5)
    const pLFx = pW1.x - pLoc.x,
      pLFz = pW1.z - pLoc.z
    if (pOnVert) {
      pDir = pLFz >= 0 ? 1 : -1
      aheadIx = pIx
      aheadIz = clamp(pDir > 0 ? ceil(pLoc.z / city.sz) : floor(pLoc.z / city.sz), -3, 3)
      if (abs(aheadIz * city.sz - pLoc.z) < 12) aheadIz = clamp(aheadIz + pDir, -3, 3)
      pDistToAhead = abs(aheadIz * city.sz - pLoc.z)
    } else {
      pDir = pLFx >= 0 ? 1 : -1
      aheadIz = pIz
      aheadIx = clamp(pDir > 0 ? ceil(pLoc.x / city.sx) : floor(pLoc.x / city.sx), -3, 3)
      if (abs(aheadIx * city.sx - pLoc.x) < 12) aheadIx = clamp(aheadIx + pDir, -3, 3)
      pDistToAhead = abs(aheadIx * city.sx - pLoc.x)
    }
  }

  // Build exact road-aware cost matrix for every (cruiser i, role r).
  for (let i = 0; i < n; i++) {
    const c = chasingList[i]
    const dx = c.x - p.x,
      dz = c.z - p.z
    const euclid = hypot(dx, dz)
    const along = dx * pFx + dz * pFz
    const lat = dx * pRx + dz * pRz
    const cSpeed = abs(c.speed || 0)
    const headingMatch = cos(c.yaw - p.yaw)

    let roadDist = euclid
    let roadAlong = along
    let roadLat = lat
    let roadAheadBonus = 0

    if (pSpl && pRef) {
      const cSameSpl = pOut ? city.outside(c.x, c.z) : city.bypass(c.x, c.z)
      if (cSameSpl) {
        const cRef = pSpl.nearest(c.x, c.z)
        roadAlong = (cRef.s - pRef.s) * pAlign
        roadDist = abs(roadAlong)
        roadLat = (cRef.offset - pRef.offset) * pAlign
        if (roadAlong > 1.5 && roadAlong < 85) {
          // Already ahead on the same highway/mountain road!
          roadAheadBonus = 52 - abs(roadAlong - 16) * 0.45 - (headingMatch < -0.2 ? 12 : 0)
        } else if (roadAlong > -35 && cSpeed > pSpeed + 2.5) {
          // Close behind and faster -> strong candidate to pull past and front-block
          roadAheadBonus = clamp((cSpeed - pSpeed) * 2.4, 0, 18)
        }
      } else {
        roadDist = euclid + 25
      }
    } else if (pLoc && city) {
      const cOut = city.outside(c.x, c.z),
        cByp = city.bypass(c.x, c.z)
      if (!cOut && !cByp) {
        const cLoc = city.local(c.x, c.z)
        const palaceColSplit =
          city.isBlockedNode?.(pIx, -1) &&
          min(cLoc.z, pLoc.z) < -9.2 &&
          max(cLoc.z, pLoc.z) > -2 * city.sz + 9.2
        const palaceRowSplit =
          city.isBlockedNode?.(-1, pIz) &&
          min(cLoc.x, pLoc.x) < -9.2 &&
          max(cLoc.x, pLoc.x) > -2 * city.sx + 9.2
        const sameCol =
          pOnVert && !palaceColSplit && abs(cLoc.x - pIx * city.sx) < 10.5 && abs(pLoc.x - pIx * city.sx) < 10.5
        const sameRow =
          !pOnVert && !palaceRowSplit && abs(cLoc.z - pIz * city.sz) < 10.5 && abs(pLoc.z - pIz * city.sz) < 10.5
        if (sameCol || sameRow) {
          roadAlong = sameCol ? (cLoc.z - pLoc.z) * pDir : (cLoc.x - pLoc.x) * pDir
          roadDist = abs(roadAlong) + abs(lat) * 0.25
          if (roadAlong > 1.5 && roadAlong < 85) {
            // Already ahead of player on the exact same street!
            roadAheadBonus = 55 - abs(roadAlong - 14) * 0.48 - (headingMatch < -0.2 ? 10 : 0)
          } else if (roadAlong > -32 && cSpeed > pSpeed + 2.5) {
            roadAheadBonus = clamp((cSpeed - pSpeed) * 2.4, 0, 18)
          }
        } else {
          // Different street: check if cruiser can genuinely beat/meet player at the next intersection ahead along the roads!
          const manhattan = abs(cLoc.x - pLoc.x) + abs(cLoc.z - pLoc.z)
          roadDist = manhattan
          const dCToAhead = abs(cLoc.x - aheadIx * city.sx) + abs(cLoc.z - aheadIz * city.sz)
          if (dCToAhead <= pDistToAhead + 32 && dCToAhead < 130) {
            roadAheadBonus = clamp(42 - max(0, dCToAhead - pDistToAhead) * 0.7, 10, 42)
          }
        }
      } else {
        roadDist = euclid + 30
      }
    }

    // Clamp lateral flank bias to local road frame (never let Euclidean curve offset >38 m back scramble close roles!).
    const flankLat = roadDist < 40 ? clamp(roadLat, -9, 9) : 0
    // Monotonic roadDist slopes ensure closer cruisers get active close-in roles (0 -> 1 -> 2/3 -> 4),
    // while roadAheadBonus strictly awards Front Blocker (Role 1) to whoever can get ahead along the roads!
    const base = i * MAX_POLICE
    // Role 0: Rear Tail-Blocker (closest unit trailing/closing on player's rear bumper)
    roleCostMat[base + 0] = roadDist * 1.50 + max(0, roadAlong - 2) * 0.95 + abs(flankLat) * 0.35
    // Role 1: Front Blocker (whoever can get ahead of player along the roads, else 2nd-closest fast pursuer)
    roleCostMat[base + 1] = roadDist * 1.36 - roadAheadBonus
    // Role 2: Left Flank Pin (prefer close unit already on player's LEFT side)
    roleCostMat[base + 2] = roadDist * 1.18 + max(0, flankLat + 1.5) * 2.2
    // Role 3: Right Flank Pin (prefer close unit already on player's RIGHT side)
    roleCostMat[base + 3] = roadDist * 1.18 + max(0, 1.5 - flankLat) * 2.2
    // Role 4: 5th Escape-Sealer (takes farthest cruiser to seal turns ahead or rear-quarter box)
    roleCostMat[base + 4] = roadDist * 0.85
  }

  // Check if current role assignment is a valid bijection over 0..n-1.
  roleUsed.fill(0)
  let hasValidCur = true
  let curRawCost = 0
  for (let i = 0; i < n; i++) {
    const r = chasingList[i].roleIdx
    if (r == null || r < 0 || r >= n || roleUsed[r]) {
      hasValidCur = false
      break
    }
    roleUsed[r] = 1
    roleCurAssign[i] = r
    curRawCost += roleCostMat[i * MAX_POLICE + r]
  }

  // Exact min-cost permutation search over n! (<= 120) assignments with per-cruiser hysteresis retention bonus.
  let bestHystCost = 1e18
  let bestRawCost = 1e18
  roleUsed.fill(0)

  const dfs = (i, hystAcc, rawAcc) => {
    if (hystAcc >= bestHystCost) return
    if (i === n) {
      bestHystCost = hystAcc
      bestRawCost = rawAcc
      for (let k = 0; k < n; k++) roleBestAssign[k] = roleWorkPerm[k]
      return
    }
    const base = i * MAX_POLICE
    const curR = hasValidCur ? roleCurAssign[i] : -1
    const holdBonus = chasingList[i].roleHold > 0 ? ROLE_HOLD_BONUS : 0
    for (let r = 0; r < n; r++) {
      if (roleUsed[r]) continue
      roleUsed[r] = 1
      roleWorkPerm[i] = r
      const raw = roleCostMat[base + r]
      const hyst = raw - (r === curR ? ROLE_RETENTION_BONUS + holdBonus : 0)
      dfs(i + 1, hystAcc + hyst, rawAcc + raw)
      roleUsed[r] = 0
    }
  }
  dfs(0, 0, 0)

  // Apply global switch-margin gate so roles only change when clearly better!
  if (hasValidCur) {
    let diffCount = 0
    for (let i = 0; i < n; i++) if (roleBestAssign[i] !== roleCurAssign[i]) diffCount++
    if (diffCount === 0 || curRawCost - bestRawCost < ROLE_SWITCH_MARGIN * max(1, diffCount * 0.5)) {
      return 0
    }
  }

  let switches = 0
  for (let i = 0; i < n; i++) {
    const nextR = roleBestAssign[i]
    if (chasingList[i].roleIdx !== nextR) {
      chasingList[i].roleIdx = nextR
      chasingList[i].roleHold = ROLE_HOLD_SECONDS
      switches++
    }
  }
  return switches
}

// Fast zero-allocation wall raycast with 2-step binary refinement.
function castWallRay(city, x0, z0, dx, dz, maxDist, step) {
  for (let d = step; d <= maxDist + 1e-4; d += step) {
    const dist = min(d, maxDist)
    if (isWallAt(city, x0 + dx * dist, z0 + dz * dist, 0.25)) {
      let lo = max(0, d - step),
        hi = dist
      let mid = 0.5 * (lo + hi)
      if (isWallAt(city, x0 + dx * mid, z0 + dz * mid, 0.25)) hi = mid
      else lo = mid
      mid = 0.5 * (lo + hi)
      if (isWallAt(city, x0 + dx * mid, z0 + dz * mid, 0.25)) hi = mid
      else lo = mid
      return 0.5 * (lo + hi)
    }
  }
  return maxDist
}

// Zero-allocation 5-ray wall sensor (left -90, right +90, front 0, front-left -28, front-right +28).
export function probeWallRays(out, sim, cop) {
  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw)
  const rx = cos(cop.yaw),
    rz = sin(cop.yaw)
  if (sim.race) {
    const ref = sim.road.nearest(cop.x, cop.z)
    const dir = cos(ref.yaw - cop.yaw) >= 0 ? 1 : -1
    const edge = 12.2
    const signed = ref.offset * dir
    out.leftClear = clamp(edge + signed, 0, 10)
    out.rightClear = clamp(edge - signed, 0, 10)
    out.frontClear = 45
    out.frontLeftClear = 36
    out.frontRightClear = 36
    return out
  }
  const city = sim.city
  const onSpline = city.outside(cop.x, cop.z) || city.bypass(cop.x, cop.z)
  const fwdStep = onSpline ? 4.5 : 3.0
  const bx = cop.x + fx * 1.4,
    bz = cop.z + fz * 1.4
  out.leftClear = castWallRay(city, cop.x, cop.z, -rx, -rz, 10, 1.6)
  out.rightClear = castWallRay(city, cop.x, cop.z, rx, rz, 10, 1.6)
  out.frontClear = castWallRay(city, bx, bz, fx, fz, 45, fwdStep)
  const flx = fx * DIAG_COS - rx * DIAG_SIN,
    flz = fz * DIAG_COS - rz * DIAG_SIN
  const frx = fx * DIAG_COS + rx * DIAG_SIN,
    frz = fz * DIAG_COS + rz * DIAG_SIN
  out.frontLeftClear = castWallRay(city, bx, bz, flx, flz, 36, fwdStep)
  out.frontRightClear = castWallRay(city, bx, bz, frx, frz, 36, fwdStep)
  return out
}

// Backward-compatible side wall clearance probe in meters [0..10].
export function probeSideWalls(sim, cop) {
  probeWallRays(wallScratch, sim, cop)
  return { leftClear: wallScratch.leftClear, rightClear: wallScratch.rightClear }
}

// Zero-allocation obstacle & traffic scanner ahead and alongside the police car.
function probeObstacles(out, sim, cop, includePlayer) {
  out.obsDist = 36
  out.obsLat = 0
  out.obsClosing = 0
  out.inLaneGap = 36
  out.inLaneLeadSpeed = 60
  out.leftBlocked = false
  out.rightBlocked = false
  out.trafficPenalty = 0
  if (sim.race) return out

  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw)
  const rx = cos(cop.yaw),
    rz = sin(cop.yaw)
  const copSpeed = cop.speed || 0
  let bestScore = 1e9

  const inspect = (o) => {
    if (!o || o.hidden || o === cop) return
    const dx = o.x - cop.x,
      dz = o.z - cop.z
    if (abs(dx) > 40 || abs(dz) > 40) return
    const ahead = dx * fx + dz * fz
    const lat = dx * rx + dz * rz
    if (ahead > -3.5 && ahead < 22) {
      if (lat < -1.4 && lat > -4.6) out.leftBlocked = true
      if (lat > 1.4 && lat < 4.6) out.rightBlocked = true
    }
    if (ahead <= 1.2 || ahead >= 36 || abs(lat) >= 4.5) return
    const bumperGap = max(0, ahead - 4.6)
    const oFx = sin(o.yaw),
      oFz = -cos(o.yaw)
    const oVx = oFx * (o.speed || 0) + cos(o.yaw) * (o.side || 0)
    const oVz = oFz * (o.speed || 0) + sin(o.yaw) * (o.side || 0)
    const leadProj = oVx * fx + oVz * fz
    const closing = copSpeed - leadProj

    const score = bumperGap + abs(lat) * 2.4
    if (score < bestScore) {
      bestScore = score
      out.obsDist = bumperGap
      out.obsLat = lat
      out.obsClosing = closing
    }
    if (abs(lat) < 2.25 && bumperGap < out.inLaneGap) {
      out.inLaneGap = bumperGap
      out.inLaneLeadSpeed = leadProj
    }
    if (bumperGap < 12 && abs(lat) < 2.15) {
      out.trafficPenalty = max(out.trafficPenalty, (12 - bumperGap) / 12)
    }
  }

  if (includePlayer) inspect(sim.p)
  for (let i = 0; i < sim.cars.length; i++) inspect(sim.cars[i])
  const fleet = sim.policeFleet
  if (fleet) {
    for (let i = 0; i < fleet.length; i++) inspect(fleet[i])
  }
  return out
}

// Compute wall-safe circular fillet geometry at a 90-degree local-grid corner P0 -> P1 -> P2.
// Populates sampX[0..SAMPLE_COUNT-1], sampZ[0..SAMPLE_COUNT-1] in WORLD coordinates.
function sampleCityCornerChain(
  city,
  cLocX,
  cLocZ,
  p0x,
  p0z,
  p1x,
  p1z,
  p2x,
  p2z,
  p3x,
  p3z,
  hasP2,
  hasP3,
  lat1,
  lat2,
  exitSpline,
  exitStartS,
  exitDir,
) {
  const d1x = p1x - p0x,
    d1z = p1z - p0z
  const len1 = hypot(d1x, d1z)
  let u1x = len1 > 0.5 ? d1x / len1 : 0
  let u1z = len1 > 0.5 ? d1z / len1 : -1

  // Snap to nearest cardinal direction on grid so local offsets remain strictly orthogonal to walls.
  if (abs(u1x) >= abs(u1z)) {
    u1x = u1x >= 0 ? 1 : -1
    u1z = 0
  } else {
    u1x = 0
    u1z = u1z >= 0 ? 1 : -1
  }
  const r1x = -u1z,
    r1z = u1x

  // Check corner 1 (at P1).
  let hasTurn1 = false,
    u2x = u1x,
    u2z = u1z,
    turnSign1 = 0
  let len2 = 0
  if (hasP2) {
    const d2x = p2x - p1x,
      d2z = p2z - p1z
    len2 = hypot(d2x, d2z)
    if (len2 > 0.5) {
      if (abs(d2x) >= abs(d2z)) {
        u2x = d2x >= 0 ? 1 : -1
        u2z = 0
      } else {
        u2x = 0
        u2z = d2z >= 0 ? 1 : -1
      }
      const cross = u1x * u2z - u1z * u2x
      if (abs(cross) > 0.5) {
        hasTurn1 = true
        turnSign1 = cross > 0 ? 1 : -1
      }
    }
  }

  // Check corner 2 (at P2, for 2nd corner anticipation on short 102m blocks).
  let hasTurn2 = false,
    u3x = u2x,
    u3z = u2z,
    turnSign2 = 0
  if (hasP2 && hasP3) {
    const d3x = p3x - p2x,
      d3z = p3z - p2z
    if (hypot(d3x, d3z) > 0.5) {
      if (abs(d3x) >= abs(d3z)) {
        u3x = d3x >= 0 ? 1 : -1
        u3z = 0
      } else {
        u3x = 0
        u3z = d3z >= 0 ? 1 : -1
      }
      const cross2 = u2x * u3z - u2z * u3x
      if (abs(cross2) > 0.5) {
        hasTurn2 = true
        turnSign2 = cross2 > 0 ? 1 : -1
      }
    }
  }

  // Helper to write a local-grid sample (or gateway spline sample) to world buffer.
  const writeWorld = (k, lx, lz) => {
    if (exitSpline) {
      if (exitSpline === city && lx > city.X) {
        const sExt = exitStartS + exitDir * (lx - city.X)
        const pt = city.at(clamp(sExt, 0, city.length), clamp((lz - p1z) * exitDir, -6.2, 6.2))
        sampX[k] = pt.x
        sampZ[k] = pt.z
        return
      }
      if (exitSpline === city.region && lx < -city.X) {
        const sExt = exitStartS + exitDir * (-city.X - lx)
        const pt = city.region.at(clamp(sExt, 0, city.region.length), clamp(-(lz - p1z) * exitDir, -6.2, 6.2))
        sampX[k] = pt.x
        sampZ[k] = pt.z
        return
      }
    }
    const clampedX = exitSpline ? lx : clamp(lx, -city.X - 6.0, city.X + 6.0)
    const clampedZ = clamp(lz, -city.Z - 6.0, city.Z + 6.0)
    const wx = clampedX + city.f(clampedZ)
    sampX[k] = wx
    sampZ[k] = clampedZ + city.g(wx)
  }

  if (!hasTurn1) {
    // Straight through P1 (or single straight segment): evaluate optional corner at P2!
    const lineBaseX = p1x + r1x * lat1
    const lineBaseZ = p1z + r1z * lat1
    if (hasTurn2) {
      // Shift straight segment to turn at P2 instead.
      return sampleCityCornerChain(
        city,
        cLocX,
        cLocZ,
        p0x,
        p0z,
        p2x,
        p2z,
        p3x,
        p3z,
        0,
        0,
        true,
        false,
        lat1,
        lat2,
        exitSpline,
        exitStartS,
        exitDir,
      )
    }
    const sCar = (cLocX - lineBaseX) * u1x + (cLocZ - lineBaseZ) * u1z
    for (let k = 0; k < SAMPLE_COUNT; k++) {
      const s = sCar + k * SAMPLE_DS
      writeWorld(k, lineBaseX + s * u1x, lineBaseZ + s * u1z)
    }
    return 0
  }

  // Exact circular fillet at 90-degree corner P1 with guaranteed inner-corner building clearance!
  const in1 = turnSign1 * lat1
  const in2 = turnSign1 * lat2
  const maxIn = max(in1, in2)
  const R = clamp(3.414 * max(2.2, 6.8 - maxIn), 8.5, 17.0)
  const qx = p1x - in2 * u1x + in1 * u2x
  const qz = p1z - in2 * u1z + in1 * u2z
  const cx = qx - R * u1x + R * u2x
  const cz = qz - R * u1z + R * u2z
  const arcLen = R * (Math.PI * 0.5)

  // Project car position in (u1, u2) basis relative to Q.
  const rxQ = cLocX - qx,
    rzQ = cLocZ - qz
  const a = rxQ * u1x + rzQ * u1z
  const b = rxQ * u2x + rzQ * u2z
  let sCar
  if (a < -R) sCar = a + R
  else if (b > R) sCar = arcLen + (b - R)
  else sCar = R * clamp(atan2(a + R, R - b), 0, Math.PI * 0.5)

  // Optional 2nd corner fillet geometry at P2 if leg2 is finite and turns again.
  let R2 = 14,
    q2x = 0,
    q2z = 0,
    c2x = 0,
    c2z = 0,
    sEnter2 = 1e9,
    arcLen2 = 0
  if (hasTurn2) {
    const in2a = turnSign2 * lat2
    const in2b = turnSign2 * lat2
    R2 = clamp(3.414 * max(2.2, 6.8 - max(in2a, in2b)), 8.5, 17.0)
    q2x = p2x - in2b * u2x + in2a * u3x
    q2z = p2z - in2b * u2z + in2a * u3z
    c2x = q2x - R2 * u2x + R2 * u3x
    c2z = q2z - R2 * u2z + R2 * u3z
    arcLen2 = R2 * (Math.PI * 0.5)
    const distQtoQ2 = (q2x - qx) * u2x + (q2z - qz) * u2z
    sEnter2 = arcLen + max(0, distQtoQ2 - R - R2)
  }

  for (let k = 0; k < SAMPLE_COUNT; k++) {
    const s = sCar + k * SAMPLE_DS
    let lx, lz
    if (s <= 0) {
      lx = qx + (s - R) * u1x
      lz = qz + (s - R) * u1z
    } else if (s < arcLen) {
      const th = s / R
      lx = cx - R * cos(th) * u2x + R * sin(th) * u1x
      lz = cz - R * cos(th) * u2z + R * sin(th) * u1z
    } else if (!hasTurn2 || s <= sEnter2) {
      const rem = s - arcLen
      lx = qx + (R + rem) * u2x
      lz = qz + (R + rem) * u2z
    } else if (s < sEnter2 + arcLen2) {
      const th2 = (s - sEnter2) / R2
      lx = c2x - R2 * cos(th2) * u3x + R2 * sin(th2) * u2x
      lz = c2z - R2 * cos(th2) * u3z + R2 * sin(th2) * u2z
    } else {
      const rem2 = s - (sEnter2 + arcLen2)
      lx = q2x + (R2 + rem2) * u3x
      lz = q2z + (R2 + rem2) * u3z
    }
    writeWorld(k, lx, lz)
  }
  return sCar - arcLen // positive once car has exited the fillet arc
}

// Sample a spline road (mountain pass or coastal bypass) smoothly, with seamless continuation into the city grid!
function sampleSplinePath(city, spline, cS, dir, startOff, targetOff, exitGoalIx, exitGoalIz, isMountain) {
  const len = spline.length
  const gwIx = isMountain ? -3 : 3
  const gwX = gwIx * city.sx

  for (let k = 0; k < SAMPLE_COUNT; k++) {
    const d = k * SAMPLE_DS
    const s = cS + dir * d
    const blend = clamp(d / 32, 0, 1)
    const off = clamp(startOff + (targetOff - startOff) * blend, -6.2, 6.2)

    if (s >= 0 && s <= len) {
      const pt = spline.at(s, off)
      sampX[k] = pt.x
      sampZ[k] = pt.z
    } else {
      // Smooth continuation past gateway (0 at -sz, len at +sz) into the 7x7 city grid!
      const atNorth = s < 0
      const rem = atNorth ? -s : s - len
      const gwIz = atNorth ? -1 : 1
      const gwZ = gwIz * city.sz
      // Incoming direction into the city from the gateway.
      const inX = isMountain ? 1 : -1
      const inZ = 0
      const hop = nextCityIntersection(gwIx, gwIz, exitGoalIx, exitGoalIz, city.sx, city.sz, city)
      const outDx = (hop.ix - gwIx) * city.sx
      const outDz = (hop.iz - gwIz) * city.sz
      const outLen = hypot(outDx, outDz)
      let lx, lz
      if (outLen > 0.5 && abs(outDz) > abs(outDx)) {
        // 90-degree turn onto north/south outer boulevard at gateway!
        const u2z = outDz > 0 ? 1 : -1
        const R = 14.0
        const arcLen = R * (Math.PI * 0.5)
        // Start fillet cleanly right at gateway (gwX, gwZ): entry at gwX - inX*R, exit at gwZ + u2z*R.
        const sLocal = rem - R
        if (sLocal <= 0) {
          lx = gwX + inX * rem
          lz = gwZ
        } else if (sLocal < arcLen) {
          const th = sLocal / R
          const cx = gwX
          const cz = gwZ + u2z * R
          lx = cx + inX * R * sin(th)
          lz = cz - u2z * R * cos(th)
        } else {
          lx = gwX
          lz = gwZ + u2z * (R + (sLocal - arcLen))
        }
      } else {
        // Continuing straight west/east into the city avenue.
        lx = gwX + inX * rem
        lz = gwZ
      }
      const wx = clamp(lx, -city.X - 6, city.X + 6) + city.f(clamp(lz, -city.Z - 6, city.Z + 6))
      sampX[k] = wx
      sampZ[k] = clamp(lz, -city.Z - 6, city.Z + 6) + city.g(wx)
    }
  }
}

// Analyze sampled world trajectory: extract exact world-space curvature, tire+steering+braking speed envelope,
// corner distance, pure-pursuit aim point, and cross-track error.
function analyzeTrajectory(sim, cop, baseSpeedCap, chasing, walls, obs, inTunnel) {
  const speed = max(0, cop.speed || 0)
  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw)
  const rx = cos(cop.yaw),
    rz = sin(cop.yaw)

  // Compute segment headings along the sampled world path.
  for (let k = 0; k < SAMPLE_COUNT - 1; k++) {
    const dx = sampX[k + 1] - sampX[k]
    const dz = sampZ[k + 1] - sampZ[k]
    sampYaw[k] = hypot(dx, dz) > 0.05 ? atan2(dx, -dz) : k > 0 ? sampYaw[k - 1] : cop.yaw
  }
  sampYaw[SAMPLE_COUNT - 1] = sampYaw[SAMPLE_COUNT - 2]

  const wet = inTunnel ? 0 : clamp(sim.climate?.wet || 0, 0, 1)
  const gradeSlipScale = 1 - min(0.12, abs(cop.grade || 0) * 1.1)
  const onMountain = !sim.race && sim.city && sim.city.outside(cop.x, cop.z)
  const aLat = (chasing ? (onMountain ? 7.6 : 8.1) : 6.4) * (1 - 0.16 * wet) * gradeSlipScale
  // Downhill grade (cop.grade < 0) reduces net braking deceleration; uphill increases it.
  const gradeTerm = 9.81 * clamp(cop.grade || 0, -0.22, 0.12)
  const aBrake = max(4.2, (chasing ? (onMountain ? 7.1 : 7.5) : 5.4) * (1 - 0.16 * wet) + gradeTerm)

  let speedEnv = baseSpeedCap
  let turnNear = 0,
    turnFar = 0
  let maxNearAbsK = 0,
    maxFarAbsK = 0
  let distToCorner = 90
  let peakCornerK = 0.018

  for (let k = 1; k < SAMPLE_COUNT - 1; k++) {
    const d = k * SAMPLE_DS
    const k1 = wrapAngle(sampYaw[k] - sampYaw[k - 1]) / SAMPLE_DS
    const kPrev = k > 1 ? sampYaw[k - 2] : sampYaw[0]
    const kNext = sampYaw[min(SAMPLE_COUNT - 2, k + 1)]
    const span = (min(SAMPLE_COUNT - 2, k + 1) - (k > 1 ? k - 2 : 0)) * SAMPLE_DS
    const k2 = span > 1 ? wrapAngle(kNext - kPrev) / span : k1
    const kSigned = abs(k1) >= abs(k2) ? k1 : k2
    const kAbs = max(abs(k1), abs(k2))

    if (d <= 23.0) {
      if (kAbs > maxNearAbsK) {
        maxNearAbsK = kAbs
        turnNear = clamp(kSigned * 18, -1.6, 1.6)
      }
    } else if (d <= 75.0) {
      if (kAbs > maxFarAbsK) {
        maxFarAbsK = kAbs
        turnFar = clamp(kSigned * 18, -1.6, 1.6)
      }
    }

    if (kAbs > peakCornerK && d < 90) {
      peakCornerK = kAbs
      distToCorner = d
    }

    // Tire-limited corner speed AND steering-rack lock-limited speed!
    const alphaReq = atan((kAbs * POLICE_WHEELBASE) / 0.78)
    const vSteerSq = alphaReq > 0.54 ? 28 : 120 * max(0, 0.56 / max(alphaReq, 0.01) - 1)
    const vTireSq = aLat / (kAbs + 0.0004)
    const vCornerSq = max(28, min(vTireSq, vSteerSq))
    const brakeDist = max(0, d - 5.5)
    const vEnv = sqrt(vCornerSq + 2 * aBrake * brakeDist)
    if (vEnv < speedEnv) speedEnv = vEnv
  }

  // Also check initial heading mismatch against path tangent (if car enters off-angle).
  const pathStartErr = abs(wrapAngle(sampYaw[0] - cop.yaw))
  if (pathStartErr > 0.45) {
    speedEnv = min(speedEnv, max(7.5, 16 - pathStartErr * 6))
  }

  // Forward wall raycast safety braking envelope across full 45 m sensor range
  // (prevents slamming T-junctions, dead-end outer walls, or missed corners at high speed in rain)
  // without ever stalling dead when a diagonal exit corridor is open!
  const bestFwd = max(walls.frontClear, walls.frontLeftClear, walls.frontRightClear)
  if (walls.frontClear < 44.5) {
    const wallBrakeDist = max(0, walls.frontClear - 5.0)
    const vWall =
      walls.frontClear < 3.0 && bestFwd < 5.4
        ? 0
        : sqrt(max(21, 2 * aBrake * wallBrakeDist))
    if (walls.frontClear < 22 || vWall < speed + 3) {
      speedEnv = min(speedEnv, vWall)
    }
  }
  if (walls.frontLeftClear < 8.0 && walls.frontRightClear < 8.0) {
    const minDiag = min(walls.frontLeftClear, walls.frontRightClear)
    speedEnv = min(
      speedEnv,
      minDiag < 2.4 && walls.frontClear < 4.0 ? 0 : max(5.0, sqrt(max(0, 2 * aBrake * max(0, minDiag - 2.3)))),
    )
  }

  // Choose adaptive pure-pursuit lookahead: shorter inside tight turns to eliminate chord-cutting across building corners!
  const nearRadius = maxNearAbsK > 0.01 ? 1 / maxNearAbsK : 100
  const maxLookForCorner = clamp(nearRadius * 0.78, 7.2, 22)
  const lookDist = clamp(6.8 + speed * 0.30, 6.8, maxLookForCorner)
  const fIdx = clamp(lookDist / SAMPLE_DS, 0, SAMPLE_COUNT - 1.001)
  const i0 = floor(fIdx),
    t = fIdx - i0
  let goalX = sampX[i0] + (sampX[i0 + 1] - sampX[i0]) * t
  let goalZ = sampZ[i0] + (sampZ[i0 + 1] - sampZ[i0]) * t

  // Mid-range lookahead (~26 m) for farHeadingErr feature.
  const farIdx = min(SAMPLE_COUNT - 1, round(26 / SAMPLE_DS))
  const farYaw = atan2(sampX[farIdx] - cop.x, cop.z - sampZ[farIdx])
  const farHeadingErr = wrapAngle(farYaw - cop.yaw)

  // Signed cross-track error: positive means desired path centerline is to the car's RIGHT (+steer).
  const crossErr = clamp((sampX[0] - cop.x) * rx + (sampZ[0] - cop.z) * rz, -14, 14)

  // Wall-aware traffic avoidance & IDM-style safe yielding!
  if (!sim.race && obs.obsDist < 34 && abs(obs.obsLat) < 2.6) {
    if (!chasing) {
      // Calm patrol: smoothly change lanes around a stopped/parked vehicle (e.g. player parked in lane) into the
      // wider open-road lane early enough (from 32 m out!) so the cruiser is already laterally clear before reaching it.
      const stoppedAhead = obs.inLaneGap < 32 && obs.inLaneLeadSpeed < 2.2 && abs(turnNear) < 0.78
      const canL = walls.leftClear > 4.2 && walls.frontLeftClear > 13 && !obs.leftBlocked
      const canR = walls.rightClear > 4.2 && walls.frontRightClear > 13 && !obs.rightBlocked
      let passSide = 0
      if (stoppedAhead) {
        const preferRight =
          abs(obs.obsLat) < 0.9 ? walls.rightClear >= walls.leftClear : obs.obsLat < 0
        if (preferRight && canR) passSide = min(4.2, max(2.8, walls.rightClear - 2.4))
        else if (!preferRight && canL) passSide = -min(4.2, max(2.8, walls.leftClear - 2.4))
        else if (canR) passSide = min(4.2, max(2.8, walls.rightClear - 2.4))
        else if (canL) passSide = -min(4.2, max(2.8, walls.leftClear - 2.4))
      }
      if (passSide !== 0) {
        const urgency = clamp((32 - obs.inLaneGap) / 12, 0.65, 1)
        goalX += rx * passSide * urgency
        goalZ += rz * passSide * urgency
        speedEnv = min(speedEnv, max(9.5, speedEnv * 0.85))
      } else if (obs.inLaneGap < 26) {
        const desiredGap = 6.5 + max(0, speed) * 0.45
        const vFollow =
          obs.inLaneGap < 4.5 ? 0 : max(0, obs.inLaneLeadSpeed + (obs.inLaneGap - desiredGap) * 0.72)
        speedEnv = min(speedEnv, vFollow)
      }
    } else {
      // Active pursuit: tight city formation dodge (< 22 m) extending smoothly to 34 m ONLY at high highway/mountain speeds (> 26 m/s)
      // with controlled high-speed closing trim so cruisers pass slower traffic cleanly without weaving wide in convoys!
      const canL = walls.leftClear > 4.0 && walls.frontLeftClear > 12 && !obs.leftBlocked
      const canR = walls.rightClear > 4.0 && walls.frontRightClear > 12 && !obs.rightBlocked
      let dodge = 0
      if (obs.obsLat >= 0) {
        if (canL) dodge = -min(2.3, max(0.85, walls.leftClear - 2.6))
        else if (canR) dodge = min(2.3, max(0.85, walls.rightClear - 2.6))
      } else {
        if (canR) dodge = min(2.3, max(0.85, walls.rightClear - 2.6))
        else if (canL) dodge = -min(2.3, max(0.85, walls.leftClear - 2.6))
      }
      const dodgeRange = speed > 26 ? 34 : 21
      if (dodge !== 0 && obs.obsDist < dodgeRange && obs.obsClosing > 1.0) {
        const hiSpdScale = speed > 31 && wet > 0.4 ? clamp(1 - (speed - 31) / 22, 0.55, 1) : 1
        const urgency = clamp((dodgeRange - obs.obsDist) / (speed > 26 ? 20 : 14), 0, 1) * hiSpdScale
        goalX += rx * dodge * urgency
        goalZ += rz * dodge * urgency
        if (speed > 28 && obs.obsDist < 28 && obs.obsClosing > (wet > 0.4 ? 6.5 : 10)) {
          speedEnv = min(speedEnv, max(22, 34 - 5 * wet))
        } else if (obs.obsDist < 12 && obs.obsClosing > 5) {
          speedEnv = min(speedEnv, max(12, speedEnv * 0.84))
        }
      } else if (obs.inLaneGap < 18 && obs.obsClosing > 2) {
        // Truly boxed in behind a slower obstacle: brake cleanly instead of ramming inside it.
        const vFollow = max(1.5, max(0, obs.inLaneLeadSpeed) + (obs.inLaneGap - 4.5) * 0.9)
        speedEnv = min(speedEnv, vFollow)
      }
    }
  }

  const aimYaw = atan2(goalX - cop.x, cop.z - goalZ)
  const headingErr = wrapAngle(aimYaw - cop.yaw)

  return {
    goalX,
    goalZ,
    headingErr,
    farHeadingErr,
    crossErr,
    turnNear,
    turnFar,
    distToCorner,
    leftClear: walls.leftClear,
    rightClear: walls.rightClear,
    frontClear: walls.frontClear,
    frontLeftClear: walls.frontLeftClear,
    frontRightClear: walls.frontRightClear,
    obsDist: obs.obsDist,
    obsLat: obs.obsLat,
    obsClosing: obs.obsClosing,
    wet,
    speedCap: max(0, speedEnv),
    trafficPenalty: obs.trafficPenalty,
  }
}

// Choose best upcoming street end intersection along current grid street, penalizing high-speed mid-block U-turns.
function pickStartGridNode(city, cop, cLocX, cLocZ, goalIx, goalIz) {
  const cIx = clamp(round(cLocX / city.sx), -3, 3)
  const cIz = clamp(round(cLocZ / city.sz), -3, 3)
  const dxCol = abs(cLocX - cIx * city.sx)
  const dzRow = abs(cLocZ - cIz * city.sz)
  const onVert = dxCol <= dzRow

  // Local heading vector (handles Tokyo/Miami f(z)/g(x) bends).
  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw)
  const w1 = city.local(cop.x + fx * 0.5, cop.z + fz * 0.5)
  const lFx = w1.x - cLocX,
    lFz = w1.z - cLocZ
  // Consistently prefer driving forward to the upcoming intersection over mid-block 180 U-turns
  // (avoids speed-dependent hysteresis flips and 3-point-turn pileups in narrow 18.4 m city streets).
  const uTurnPenalty = 380

  let startIx = cIx,
    startIz = cIz
  if (onVert && dzRow > 14) {
    const zLow = clamp(floor(cLocZ / city.sz), -3, 3)
    const zHigh = clamp(ceil(cLocZ / city.sz), -3, 3)
    if (zLow !== zHigh) {
      const lowBlocked = !!city.isBlockedNode?.(cIx, zLow)
      const highBlocked = !!city.isBlockedNode?.(cIx, zHigh)
      if (lowBlocked && !highBlocked) startIz = zHigh
      else if (highBlocked && !lowBlocked) startIz = zLow
      else {
        const canGoLow = cLocZ > -city.Z + 14 && !lowBlocked
        const canGoHigh = cLocZ < city.Z - 14 && !highBlocked
        const dLow =
          abs(cLocZ - zLow * city.sz) +
          abs(goalIx - cIx) * city.sx +
          abs(goalIz - zLow) * city.sz +
          (lFz > 0.08 && canGoHigh ? uTurnPenalty : 0)
        const dHigh =
          abs(cLocZ - zHigh * city.sz) +
          abs(goalIx - cIx) * city.sx +
          abs(goalIz - zHigh) * city.sz +
          (lFz < -0.08 && canGoLow ? uTurnPenalty : 0)
        startIz = dLow <= dHigh ? zLow : zHigh
      }
    }
  } else if (!onVert && dxCol > 14) {
    const xLow = clamp(floor(cLocX / city.sx), -3, 3)
    const xHigh = clamp(ceil(cLocX / city.sx), -3, 3)
    if (xLow !== xHigh) {
      const lowBlocked = !!city.isBlockedNode?.(xLow, cIz)
      const highBlocked = !!city.isBlockedNode?.(xHigh, cIz)
      if (lowBlocked && !highBlocked) startIx = xHigh
      else if (highBlocked && !lowBlocked) startIx = xLow
      else {
        const canGoLow = cLocX > -city.X + 14 && !lowBlocked
        const canGoHigh = cLocX < city.X - 14 && !highBlocked
        const dLow =
          abs(cLocX - xLow * city.sx) +
          abs(goalIx - xLow) * city.sx +
          abs(goalIz - cIz) * city.sz +
          (lFx > 0.08 && canGoHigh ? uTurnPenalty : 0)
        const dHigh =
          abs(cLocX - xHigh * city.sx) +
          abs(goalIx - xHigh) * city.sx +
          abs(goalIz - cIz) * city.sz +
          (lFx < -0.08 && canGoLow ? uTurnPenalty : 0)
        startIx = dLow <= dHigh ? xLow : xHigh
      }
    }
  }
  if (city.isBlockedNode?.(startIx, startIz)) startIx = 0
  return { startIx, startIz, cIx, cIz, onVert, lFx, lFz }
}

// High-level road-aware pursuit planner with multi-unit 360-degree surround tactics and lost-sight search
// (Free Roam city, bypass & mountain). Planner only — police neural network architecture stays strictly 20->48->48->3.
// roleIdx: 0 = rear tail-blocker, 1 = front blocker, 2 = left flank pin, 3 = right flank pin, 4 = rear-quarter/ahead wedge.
export function computePursuitPlan(sim, cop, roleIdx = 0) {
  const p = sim.p
  const wanted = sim.wanted
  const sightLost = !!(wanted && wanted.sightLost)
  const searchPhase = wanted?.searchPhase || 'chase'

  // Determine planner target coordinates: live player when visible, or last-seen / nearby search intersection when sight is lost.
  let tgtX = p.x,
    tgtZ = p.z,
    tgtYaw = p.yaw,
    tgtSpeed = p.speed || 0,
    tgtSide = p.side || 0

  if (sightLost && !sim.race && sim.city) {
    const city = sim.city
    const lastX = wanted.lastSeenX ?? p.x
    const lastZ = wanted.lastSeenZ ?? p.z
    const lastYaw = wanted.lastSeenYaw ?? p.yaw
    tgtYaw = lastYaw
    tgtSpeed = 0
    tgtSide = 0

    if (searchPhase === 'search') {
      const lastOut = city.outside(lastX, lastZ)
      const lastByp = !lastOut && city.bypass(lastX, lastZ)
      if (lastOut || lastByp) {
        const spl = lastOut ? city.region : city
        const ref = spl.nearest(lastX, lastZ)
        // Push forward along last-seen travel direction first (never force sudden 180 U-turns on mountain hairpins).
        const fwdAlign = cos(ref.yaw - lastYaw) >= 0 ? 1 : -1
        const dirSign = roleIdx === 4 && (wanted.searchTimer || 0) > 8 ? -fwdAlign : fwdAlign
        const sTarget = clamp(ref.s + dirSign * (140 + roleIdx * 55), 8, spl.length - 8)
        const sp = spl.at(sTarget, 0)
        tgtX = sp.x
        tgtZ = sp.z
      } else {
        if (!cop.searchNodes || cop.searchBaseX !== lastX || cop.searchBaseZ !== lastZ || cop.searchRole !== roleIdx) {
          cop.searchNodes = getSearchWaypoints(city, lastX, lastZ, lastYaw, roleIdx)
          cop.searchIdx = 0
          cop.searchBaseX = lastX
          cop.searchBaseZ = lastZ
          cop.searchRole = roleIdx
        }
        const nodes = cop.searchNodes
        let curNode = nodes[cop.searchIdx % nodes.length]
        let wp = city.world(curNode[0] * city.sx, curNode[1] * city.sz)
        if (hypot(wp.x - cop.x, wp.z - cop.z) < 22) {
          cop.searchIdx = (cop.searchIdx + 1) % nodes.length
          curNode = nodes[cop.searchIdx]
          wp = city.world(curNode[0] * city.sx, curNode[1] * city.sz)
        }
        tgtX = wp.x
        tgtZ = wp.z
      }
    } else {
      // 'investigate': drive straight to last seen position
      tgtX = lastX
      tgtZ = lastZ
    }
  }

  const dxP = tgtX - cop.x,
    dzP = tgtZ - cop.z
  const distToPlayer = hypot(p.x - cop.x, p.z - cop.z)
  const distToTarget = hypot(dxP, dzP)
  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw)
  const pFx = sin(tgtYaw),
    pFz = -cos(tgtYaw)
  const pRx = cos(tgtYaw),
    pRz = sin(tgtYaw)
  const pVx = pFx * tgtSpeed + pRx * tgtSide
  const pVz = pFz * tgtSpeed + pRz * tgtSide
  const cVx = fx * cop.speed + cos(cop.yaw) * (cop.side || 0)
  const cVz = fz * cop.speed + sin(cop.yaw) * (cop.side || 0)
  const invD = 1 / max(1, distToTarget)
  const closingSpeed = ((cVx - pVx) * dxP + (cVz - pVz) * dzP) * invD

  probeWallRays(wallScratch, sim, cop)
  probeObstacles(obsScratch, sim, cop, false)

  if (sim.race) {
    const road = sim.road
    const cRef = road.nearest(cop.x, cop.z)
    for (let k = 0; k < SAMPLE_COUNT; k++) {
      const pt = road.at(cRef.s + k * SAMPLE_DS, 0)
      sampX[k] = pt.x
      sampZ[k] = pt.z
    }
    const res = analyzeTrajectory(sim, cop, 52, true, wallScratch, obsScratch, false)
    res.distToPlayer = distToPlayer
    res.closingSpeed = closingSpeed
    return res
  }

  // Advanced 5-unit all-side surround offsets (front + back + left + right + 5th rear-quarter/ahead wedge),
  // strictly projected along roads/splines (never into walls) and disabled during lost-sight search.
  // NOTE: Rear-blocking roles (0 and close-range 4) NEVER use negative roleFwd in aimZ/sAim (which would flip
  // travel direction backwards when closing inside 6 m!); instead they pursue forward and speed-lock behind the rear bumper!
  let roleFwd = 0,
    roleLat = 0,
    roleSpeedBoost = 0,
    rearPinRole = false
  if (!sightLost && distToTarget < 65) {
    if (roleIdx === 0) {
      // Role 0: Rear Tail-Blocker — close fast and lock onto player's rear bumper to block reverse escape!
      roleFwd = 0
      roleLat = 0
      roleSpeedBoost = 6
      rearPinRole = true
    } else if (roleIdx === 1) {
      // Role 1: Front Blocker — sprint ahead along road and box player's nose!
      roleFwd = 11 + clamp(abs(tgtSpeed) * 0.35, 0, 12)
      roleSpeedBoost = 8
    } else if (roleIdx === 2) {
      // Role 2: Left Flank Pin — seal player's left door inside safe lane bounds!
      roleFwd = 0.8
      roleLat = -2.25
      roleSpeedBoost = 6
    } else if (roleIdx === 3) {
      // Role 3: Right Flank Pin — seal player's right door inside safe lane bounds!
      roleFwd = 0.8
      roleLat = 2.25
      roleSpeedBoost = 6
    } else if (roleIdx === 4) {
      // Role 4: Dual-mode 5th cruiser — cut off turns ahead when player is fast, or seal rear-quarter diagonal gap when boxing in!
      if (abs(tgtSpeed) <= 12 && distToTarget <= 26) {
        roleFwd = 0
        roleLat = (cop.x - tgtX) * pRx + (cop.z - tgtZ) * pRz >= 0 ? 2.35 : -2.35
        roleSpeedBoost = 5
        rearPinRole = true
      } else {
        roleFwd = 19 + clamp(abs(tgtSpeed) * 0.42, 0, 16)
        roleSpeedBoost = 8
      }
    }
  }

  const city = sim.city
  const cOut = city.outside(cop.x, cop.z),
    pOut = city.outside(tgtX, tgtZ)
  const cByp = city.bypass(cop.x, cop.z),
    pByp = city.bypass(tgtX, tgtZ)
  let inTunnel = false
  let baseSpeedCap = sightLost ? (searchPhase === 'search' ? 28 : 40) : 46

  if (cOut) {
    const cRef = city.region.nearest(cop.x, cop.z)
    inTunnel = !!city.region.tunnel(cRef.s)
    if (pOut) {
      const pRef = city.region.nearest(tgtX, tgtZ)
      const pAlign = cos(pRef.yaw - tgtYaw) >= 0 ? 1 : -1
      const cAlign = cos(cRef.yaw - cop.yaw) >= 0 ? 1 : -1
      const sAim = clamp(pRef.s + roleFwd * pAlign, 4, city.region.length - 4)
      const pAhead = (cRef.s - pRef.s) * pAlign
      let dir = sAim >= cRef.s ? 1 : -1
      let splineBlockCap = 99
      if (!sightLost && dir !== cAlign && cop.speed > 10 && pAhead > 0 && pAhead < 75 && cAlign === pAlign && abs(tgtSpeed) > 3.5) {
        // Overshot sAim while moving fast ahead of player on mountain pass: hold forward line & ease off instead of 140 km/h U-turn!
        dir = pAlign
        splineBlockCap = max(8, abs(tgtSpeed) * 0.72)
      }
      const latSign = dir * pAlign
      const tgtOff = !sightLost && abs(pRef.s - cRef.s) < 30 ? clamp(pRef.offset + roleLat * latSign, -5.2, 5.2) : 0
      sampleSplinePath(city, city.region, cRef.s, dir, cRef.offset, tgtOff, -3, 0, true)
      const mtnWet = inTunnel ? 0 : clamp(sim.climate?.wet || 0, 0, 1)
      baseSpeedCap = min(
        splineBlockCap,
        sightLost ? (searchPhase === 'search' ? 35 : 44) : 46.5 - 4.8 * mtnWet + roleSpeedBoost * 0.35,
      )
    } else {
      // Exit mountain pass via closest gateway toward target, smoothly continuing onto city grid!
      const a0 = city.region.at(0),
        a1 = city.region.at(city.region.length)
      const exitNorth = hypot(a0.x - tgtX, a0.z - tgtZ) <= hypot(a1.x - tgtX, a1.z - tgtZ)
      const dir = exitNorth ? -1 : 1
      let gIx = 0,
        gIz = 0
      if (pByp) {
        const pRef = city.nearest(tgtX, tgtZ)
        gIx = 3
        gIz = pRef.s < city.length * 0.5 ? -1 : 1
      } else {
        const pLoc = city.local(tgtX, tgtZ)
        gIx = clamp(round(pLoc.x / city.sx), -3, 3)
        gIz = clamp(round(pLoc.z / city.sz), -3, 3)
      }
      sampleSplinePath(city, city.region, cRef.s, dir, cRef.offset, 0, gIx, gIz, true)
      baseSpeedCap = sightLost ? 42 : 46
    }
  } else if (cByp) {
    const cRef = city.nearest(cop.x, cop.z)
    inTunnel = !city.coast && !!city.bypassTunnel?.(cRef.s)
    if (pByp) {
      const pRef = city.nearest(tgtX, tgtZ)
      const pAlign = cos(pRef.yaw - tgtYaw) >= 0 ? 1 : -1
      const cAlign = cos(cRef.yaw - cop.yaw) >= 0 ? 1 : -1
      const sAim = clamp(pRef.s + roleFwd * pAlign, 4, city.length - 4)
      const pAhead = (cRef.s - pRef.s) * pAlign
      let dir = sAim >= cRef.s ? 1 : -1
      let splineBlockCap = 99
      if (!sightLost && dir !== cAlign && cop.speed > 10 && pAhead > 0 && pAhead < 75 && cAlign === pAlign && abs(tgtSpeed) > 3.5) {
        // Overshot sAim while moving fast ahead of player on coastal bypass: hold forward line & ease off instead of high-speed U-turn!
        dir = pAlign
        splineBlockCap = max(8, abs(tgtSpeed) * 0.72)
      }
      const latSign = dir * pAlign
      const tgtOff = !sightLost && abs(pRef.s - cRef.s) < 55 ? clamp(pRef.offset + roleLat * latSign, -5.8, 5.8) : 0
      sampleSplinePath(city, city, cRef.s, dir, cRef.offset, tgtOff, 3, 0, false)
      baseSpeedCap = min(
        splineBlockCap,
        sightLost ? (searchPhase === 'search' ? 36 : 46) : 50 + roleSpeedBoost * 0.4,
      )
    } else {
      const a0 = city.at(0),
        a1 = city.at(city.length)
      const exitNorth = hypot(a0.x - tgtX, a0.z - tgtZ) <= hypot(a1.x - tgtX, a1.z - tgtZ)
      const dir = exitNorth ? -1 : 1
      let gIx = 0,
        gIz = 0
      if (pOut) {
        const pRef = city.region.nearest(tgtX, tgtZ)
        gIx = -3
        gIz = pRef.s < city.region.length * 0.5 ? -1 : 1
      } else {
        const pLoc = city.local(tgtX, tgtZ)
        gIx = clamp(round(pLoc.x / city.sx), -3, 3)
        gIz = clamp(round(pLoc.z / city.sz), -3, 3)
      }
      sampleSplinePath(city, city, cRef.s, dir, cRef.offset, 0, gIx, gIz, false)
      baseSpeedCap = sightLost ? 42 : 46
    }
  } else {
    // Cop is inside the 7x7 city street grid!
    inTunnel = !city.coast && !!city.coreUnderpass?.(cop.x, cop.z)
    const cLoc = city.local(cop.x, cop.z)
    let exitSpline = null,
      exitStartS = 0,
      exitDir = 1
    let gIx = 0,
      gIz = 0,
      pLocX = 0,
      pLocZ = 0

    if (pOut) {
      const pRef = city.region.nearest(tgtX, tgtZ)
      const northGw = pRef.s < city.region.length * 0.5
      gIx = -3
      gIz = northGw ? -1 : 1
      pLocX = -city.X
      pLocZ = gIz * city.sz
      exitSpline = city.region
      exitStartS = northGw ? 0 : city.region.length
      exitDir = northGw ? 1 : -1
    } else if (pByp) {
      const pRef = city.nearest(tgtX, tgtZ)
      const northGw = pRef.s < city.length * 0.5
      gIx = 3
      gIz = northGw ? -1 : 1
      pLocX = city.X
      pLocZ = gIz * city.sz
      exitSpline = city
      exitStartS = northGw ? 0 : city.length
      exitDir = northGw ? 1 : -1
    } else {
      const pLoc = city.local(tgtX, tgtZ)
      pLocX = clamp(pLoc.x, -city.X + 2, city.X - 2)
      pLocZ = clamp(pLoc.z, -city.Z + 2, city.Z - 2)
      gIx = clamp(round(pLocX / city.sx), -3, 3)
      gIz = clamp(round(pLocZ / city.sz), -3, 3)
    }

    const cIx = clamp(round(cLoc.x / city.sx), -3, 3)
    const cIz = clamp(round(cLoc.z / city.sz), -3, 3)
    if (city.isBlockedNode?.(gIx, gIz)) gIx = 0
    const palaceColSplit =
      city.isBlockedNode?.(cIx, -1) &&
      min(cLoc.z, pLocZ) < -9.2 &&
      max(cLoc.z, pLocZ) > -2 * city.sz + 9.2
    const palaceRowSplit =
      city.isBlockedNode?.(-1, cIz) &&
      min(cLoc.x, pLocX) < -9.2 &&
      max(cLoc.x, pLocX) > -2 * city.sx + 9.2
    let sameCol =
      !pOut && !pByp && !palaceColSplit && abs(cLoc.x - cIx * city.sx) < 9.0 && abs(pLocX - cIx * city.sx) < 9.0
    let sameRow =
      !pOut && !pByp && !palaceRowSplit && abs(cLoc.z - cIz * city.sz) < 9.0 && abs(pLocZ - cIz * city.sz) < 9.0

    const cW1 = city.local(cop.x + fx * 0.5, cop.z + fz * 0.5)
    const cLFx = cW1.x - cLoc.x,
      cLFz = cW1.z - cLoc.z
    let blockSlowCap = 99

    const nearGateway =
      exitSpline && abs(cLoc.x - gIx * city.sx) < 14 && abs(cLoc.z - gIz * city.sz) < 12

    if (!nearGateway && (sameCol || sameRow)) {
      const pW1 = city.local(tgtX + pFx * 0.5, tgtZ + pFz * 0.5)
      const pLFx = pW1.x - pLocX,
        pLFz = pW1.z - pLocZ
      if (sameCol) {
        const pDirZ = pLFz >= 0 ? 1 : -1
        const cDirZ = cLFz >= 0 ? 1 : -1
        const aimZ = clamp(pLocZ + pDirZ * roleFwd, -city.Z + 4, city.Z - 4)
        let travelDirZ = aimZ >= cLoc.z ? 1 : -1
        const aheadOfPlayer = (cLoc.z - pLocZ) * pDirZ
        if (!sightLost && aheadOfPlayer > -2.0 && aheadOfPlayer < 42 && cDirZ === pDirZ && abs(tgtSpeed) > 3.5) {
          // Ahead of a moving player in same direction: hold forward line and brake-check to box nose!
          travelDirZ = pDirZ
          blockSlowCap = max(3, abs(tgtSpeed) * (aheadOfPlayer > 13 ? 0.5 : 0.7))
        } else if (
          travelDirZ !== cDirZ &&
          cop.speed > 5.0 &&
          abs(cLoc.z - cIz * city.sz) > 14 &&
          abs(cLoc.z) < city.Z - 20 &&
          !(distToTarget < 24 && abs(tgtSpeed) < 3)
        ) {
          sameCol = false
        }
        if (sameCol) {
          const pOffFromCenter = pLocX - cIx * city.sx
          const tgtCenterX =
            cIx * city.sx +
            (!sightLost && distToTarget < 48
              ? clamp(pOffFromCenter + roleLat * (pDirZ < 0 ? 1 : -1), -5.8, 5.8)
              : 0)
          const latFromCol = (tgtCenterX - cIx * city.sx) * -travelDirZ
          let endZ = travelDirZ > 0 ? city.Z : -city.Z
          if (city.isBlockedNode?.(cIx, -1)) {
            if (travelDirZ < 0 && cLoc.z >= -9.2) endZ = 0
            else if (travelDirZ > 0 && cLoc.z <= -2 * city.sz + 9.2) endZ = -2 * city.sz
          }
          const turnInX = cIx > 0 ? -1 : cIx < 0 ? 1 : pLocX >= cIx * city.sx ? 1 : -1
          sampleCityCornerChain(
            city,
            cLoc.x,
            cLoc.z,
            cIx * city.sx,
            cLoc.z - travelDirZ * 20,
            cIx * city.sx,
            endZ,
            cIx * city.sx + turnInX * city.sx,
            endZ,
            0,
            0,
            true,
            false,
            clamp(latFromCol, -5.8, 5.8),
            0,
            null,
            0,
            1,
          )
        }
      } else {
        const pDirX = pLFx >= 0 ? 1 : -1
        const cDirX = cLFx >= 0 ? 1 : -1
        const aimX = clamp(pLocX + pDirX * roleFwd, -city.X + 4, city.X - 4)
        let travelDirX = aimX >= cLoc.x ? 1 : -1
        const aheadOfPlayer = (cLoc.x - pLocX) * pDirX
        if (!sightLost && aheadOfPlayer > -2.0 && aheadOfPlayer < 42 && cDirX === pDirX && abs(tgtSpeed) > 3.5) {
          travelDirX = pDirX
          blockSlowCap = max(3, abs(tgtSpeed) * (aheadOfPlayer > 13 ? 0.5 : 0.7))
        } else if (
          travelDirX !== cDirX &&
          cop.speed > 5.0 &&
          abs(cLoc.x - cIx * city.sx) > 14 &&
          abs(cLoc.x) < city.X - 20 &&
          !(distToTarget < 24 && abs(tgtSpeed) < 3)
        ) {
          sameRow = false
        }
        if (sameRow) {
          const pOffFromCenter = pLocZ - cIz * city.sz
          const tgtCenterZ =
            cIz * city.sz +
            (!sightLost && distToTarget < 48
              ? clamp(pOffFromCenter + roleLat * (pDirX > 0 ? 1 : -1), -5.8, 5.8)
              : 0)
          const latFromRow = (tgtCenterZ - cIz * city.sz) * travelDirX
          let endX = travelDirX > 0 ? city.X : -city.X
          if (city.isBlockedNode?.(-1, cIz)) {
            if (travelDirX < 0 && cLoc.x >= -9.2) endX = 0
            else if (travelDirX > 0 && cLoc.x <= -2 * city.sx + 9.2) endX = -2 * city.sx
          }
          const turnInZ = cIz > 0 ? -1 : cIz < 0 ? 1 : pLocZ >= cIz * city.sz ? 1 : -1
          sampleCityCornerChain(
            city,
            cLoc.x,
            cLoc.z,
            cLoc.x - travelDirX * 20,
            cIz * city.sz,
            endX,
            cIz * city.sz,
            endX,
            cIz * city.sz + turnInZ * city.sz,
            0,
            0,
            true,
            false,
            clamp(latFromRow, -5.8, 5.8),
            0,
            null,
            0,
            1,
          )
        }
      }
    }

    if (nearGateway) {
      const outDirX = exitSpline === city ? 1 : -1
      sampleCityCornerChain(
        city,
        cLoc.x,
        cLoc.z,
        gIx * city.sx - outDirX * 60,
        gIz * city.sz,
        gIx * city.sx,
        gIz * city.sz,
        gIx * city.sx + outDirX * 140,
        gIz * city.sz,
        0,
        0,
        true,
        false,
        0,
        0,
        exitSpline,
        exitStartS,
        exitDir,
      )
    } else if (!sameCol && !sameRow) {
      // Multi-block grid routing with exact Dijkstra + rounded 90-degree corner fillets!
      const st = pickStartGridNode(city, cop, cLoc.x, cLoc.z, gIx, gIz)
      const pathLen = solveGridPath(st.startIx, st.startIz, gIx, gIz, city.sx, city.sz, city)

      // Determine current leg anchor P0 -> P1 -> P2 -> P3.
      let p1Ix = st.startIx,
        p1Iz = st.startIz
      let p2Ix = pathLen > 1 ? pathNodeX[1] : p1Ix
      let p2Iz = pathLen > 1 ? pathNodeZ[1] : p1Iz
      let p3Ix = pathLen > 2 ? pathNodeX[2] : p2Ix
      let p3Iz = pathLen > 2 ? pathNodeZ[2] : p2Iz

      let p0x, p0z
      const dToP1 = hypot(cLoc.x - p1Ix * city.sx, cLoc.z - p1Iz * city.sz)
      if (dToP1 < 18 && pathLen > 1) {
        // Inside/exiting intersection P1: check whether car has already rounded into leg P1->P2.
        const outDx = (p2Ix - p1Ix) * city.sx,
          outDz = (p2Iz - p1Iz) * city.sz
        const outLen = hypot(outDx, outDz)
        const progOut = ((cLoc.x - p1Ix * city.sx) * outDx + (cLoc.z - p1Iz * city.sz) * outDz) / max(1, outLen)
        if (progOut > 8.5) {
          // Already cleanly on outgoing leg P1 -> P2!
          p0x = p1Ix * city.sx
          p0z = p1Iz * city.sz
          p1Ix = p2Ix
          p1Iz = p2Iz
          p2Ix = p3Ix
          p2Iz = p3Iz
          p3Ix = pathLen > 3 ? pathNodeX[3] : p2Ix
          p3Iz = pathLen > 3 ? pathNodeZ[3] : p2Iz
        }
      }
      if (p0x === undefined) {
        // Infer incoming segment start P0 strictly along the road axis we're currently on.
        if (st.onVert) {
          p0x = p1Ix * city.sx
          const dz = p1Iz * city.sz - cLoc.z
          p0z = abs(dz) > 3 ? cLoc.z - Math.sign(dz) * 20 : p1Iz * city.sz - Math.sign(st.lFz || -1) * 40
        } else {
          p0z = p1Iz * city.sz
          const dx = p1Ix * city.sx - cLoc.x
          p0x = abs(dx) > 3 ? cLoc.x - Math.sign(dx) * 20 : p1Ix * city.sx - Math.sign(st.lFx || 1) * 40
        }
      }

      // If final goal is a bypass/mountain gateway and P1 == goal, extend P2 straight into the gateway spline!
      let p2x = p2Ix * city.sx,
        p2z = p2Iz * city.sz
      let p3x = p3Ix * city.sx,
        p3z = p3Iz * city.sz
      let hasP2 = p2Ix !== p1Ix || p2Iz !== p1Iz
      let hasP3 = hasP2 && (p3Ix !== p2Ix || p3Iz !== p2Iz)
      if (exitSpline && p1Ix === gIx && p1Iz === gIz) {
        const outDirX = exitSpline === city ? 1 : -1
        p2x = gIx * city.sx + outDirX * 140
        p2z = gIz * city.sz
        hasP2 = true
        hasP3 = false
      } else if (exitSpline && hasP2 && p2Ix === gIx && p2Iz === gIz && !hasP3) {
        const outDirX = exitSpline === city ? 1 : -1
        p3x = gIx * city.sx + outDirX * 140
        p3z = gIz * city.sz
        hasP3 = true
      } else if (!exitSpline && p1Ix === gIx && p1Iz === gIz && !hasP2) {
        // Terminal mid-block & outer-wall T-junction turn: if player is offset along perpendicular street
        // or we are approaching an outer city boundary wall, turn P2 along the cross-street so the 90-degree
        // corner fillet & braking envelope engage cleanly from 90+ m out!
        const p1x = p1Ix * city.sx,
          p1z = p1Iz * city.sz
        const remX = pLocX - p1x,
          remZ = pLocZ - p1z
        const approachX = abs(p1x - p0x) >= abs(p1z - p0z)
        if (approachX) {
          const dirApproach = p1x > p0x ? 1 : -1
          const hitOuterX =
            (p1Ix === 3 && dirApproach > 0) ||
            (p1Ix === -3 && dirApproach < 0) ||
            !!city.isBlockedNode?.(p1Ix + dirApproach, p1Iz)
          if (abs(remZ) > 6 || hitOuterX) {
            let dirZ =
              abs(remZ) > 3 ? Math.sign(remZ) : p1Iz >= 3 ? -1 : p1Iz <= -3 ? 1 : remZ >= 0 ? 1 : -1
            if (city.isBlockedNode?.(p1Ix, p1Iz + dirZ)) dirZ = hitOuterX ? -dirZ : 0
            if (dirZ && !city.isBlockedNode?.(p1Ix, p1Iz + dirZ)) {
              p2x = p1x
              p2z = clamp(p1z + dirZ * max(48, abs(remZ)), -city.Z, city.Z)
              if (abs(p2z - p1z) > 10) hasP2 = true
            }
          }
        } else {
          const dirApproach = p1z > p0z ? 1 : -1
          const hitOuterZ =
            (p1Iz === 3 && dirApproach > 0) ||
            (p1Iz === -3 && dirApproach < 0) ||
            !!city.isBlockedNode?.(p1Ix, p1Iz + dirApproach)
          if (abs(remX) > 6 || hitOuterZ) {
            let dirX =
              abs(remX) > 3 ? Math.sign(remX) : p1Ix >= 3 ? -1 : p1Ix <= -3 ? 1 : remX >= 0 ? 1 : -1
            if (city.isBlockedNode?.(p1Ix + dirX, p1Iz)) dirX = hitOuterZ ? -dirX : 0
            if (dirX && !city.isBlockedNode?.(p1Ix + dirX, p1Iz)) {
              p2x = clamp(p1x + dirX * max(48, abs(remX)), -city.X, city.X)
              p2z = p1z
              if (abs(p2x - p1x) > 10) hasP2 = true
            }
          }
        }
      } else if (!exitSpline && hasP2 && p2Ix === gIx && p2Iz === gIz && !hasP3) {
        // Also anticipate terminal mid-block / outer-wall corner at P2 one block early!
        const p1x = p1Ix * city.sx,
          p1z = p1Iz * city.sz
        const remX = pLocX - p2x,
          remZ = pLocZ - p2z
        const leg2X = abs(p2x - p1x) >= abs(p2z - p1z)
        if (leg2X) {
          const dirLeg2 = p2x > p1x ? 1 : -1
          const hitOuterX =
            (p2Ix === 3 && dirLeg2 > 0) ||
            (p2Ix === -3 && dirLeg2 < 0) ||
            !!city.isBlockedNode?.(p2Ix + dirLeg2, p2Iz)
          if (abs(remZ) > 6 || hitOuterX) {
            let dirZ =
              abs(remZ) > 3 ? Math.sign(remZ) : p2Iz >= 3 ? -1 : p2Iz <= -3 ? 1 : remZ >= 0 ? 1 : -1
            if (city.isBlockedNode?.(p2Ix, p2Iz + dirZ)) dirZ = hitOuterX ? -dirZ : 0
            if (dirZ && !city.isBlockedNode?.(p2Ix, p2Iz + dirZ)) {
              p3x = p2x
              p3z = clamp(p2z + dirZ * max(48, abs(remZ)), -city.Z, city.Z)
              if (abs(p3z - p2z) > 10) hasP3 = true
            }
          }
        } else {
          const dirLeg2 = p2z > p1z ? 1 : -1
          const hitOuterZ =
            (p2Iz === 3 && dirLeg2 > 0) ||
            (p2Iz === -3 && dirLeg2 < 0) ||
            !!city.isBlockedNode?.(p2Ix, p2Iz + dirLeg2)
          if (abs(remX) > 6 || hitOuterZ) {
            let dirX =
              abs(remX) > 3 ? Math.sign(remX) : p2Ix >= 3 ? -1 : p2Ix <= -3 ? 1 : remX >= 0 ? 1 : -1
            if (city.isBlockedNode?.(p2Ix + dirX, p2Iz)) dirX = hitOuterZ ? -dirX : 0
            if (dirX && !city.isBlockedNode?.(p2Ix + dirX, p2Iz)) {
              p3x = clamp(p2x + dirX * max(48, abs(remX)), -city.X, city.X)
              p3z = p2z
              if (abs(p3x - p2x) > 10) hasP3 = true
            }
          }
        }
      }

      sampleCityCornerChain(
        city,
        cLoc.x,
        cLoc.z,
        p0x,
        p0z,
        p1Ix * city.sx,
        p1Iz * city.sz,
        p2x,
        p2z,
        p3x,
        p3z,
        hasP2,
        hasP3,
        0,
        0,
        exitSpline,
        exitStartS,
        exitDir,
      )
    }

    // Dynamic pursuit straight-line speed cap (always further limited by cornering/braking envelope in analyzeTrajectory).
    if (sightLost) {
      baseSpeedCap = searchPhase === 'search' ? 28 : 38
    } else {
      baseSpeedCap =
        distToTarget > 65
          ? 38 + roleSpeedBoost * 0.45
          : distToTarget > 22
            ? min(38, max(24, abs(tgtSpeed) + 7 + roleSpeedBoost * 0.45))
            : min(32, max(16, abs(tgtSpeed) + 4 + roleSpeedBoost * 0.35))
      baseSpeedCap = min(baseSpeedCap, blockSlowCap)

      // Front blocker smoothly brake-checks once cleanly ahead of the player to box nose!
      if (roleIdx === 1 && distToTarget < 18) {
        const pAhead = (cop.x - tgtX) * pFx + (cop.z - tgtZ) * pFz
        if (pAhead > 3.5 && pAhead < 16 && abs((cop.x - tgtX) * pRx + (cop.z - tgtZ) * pRz) < 3.6) {
          baseSpeedCap = min(baseSpeedCap, max(2.5, abs(tgtSpeed) * 0.45))
        }
      }
      // Rear tail-blocker / rear-quarter pin closes tightly onto the player's rear bumper when player slows
      // or tries to reverse, sealing the rear without holding back during high-speed pursuit!
      if (rearPinRole && distToTarget < 9 && abs(tgtSpeed) < 10) {
        const pAhead = (cop.x - tgtX) * pFx + (cop.z - tgtZ) * pFz
        const pLat = abs((cop.x - tgtX) * pRx + (cop.z - tgtZ) * pRz)
        if (pAhead < -2.0 && pAhead > -8.5 && pLat < 3.2) {
          const gapBehind = -pAhead
          const pinTargetV = max(0, abs(tgtSpeed) + (gapBehind - 4.7) * 1.6)
          baseSpeedCap = min(baseSpeedCap, max(2.0, pinTargetV))
        }
      }
    }
  }

  const res = analyzeTrajectory(sim, cop, baseSpeedCap, true, wallScratch, obsScratch, inTunnel)
  res.distToPlayer = distToPlayer
  res.closingSpeed = closingSpeed
  return res
}

// Choose the next grid intersection strictly forward/left/right from (curIx, curIz) — NEVER reversing back to (prevIx, prevIz) —
// spreading patrolling cruisers organically across the city grid just like normal roaming cars.
function pickNextRoamNode(sim, cop, prevIx, prevIz, curIx, curIz) {
  const inDx = Math.sign(curIx - prevIx)
  const inDz = Math.sign(curIz - prevIz)
  const cands = []
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]
  for (let i = 0; i < 4; i++) {
    const nx = curIx + dirs[i][0]
    const nz = curIz + dirs[i][1]
    if (nx < -3 || nx > 3 || nz < -3 || nz > 3) continue
    if (sim.city?.isBlockedNode?.(nx, nz)) continue
    if (nx === prevIx && nz === prevIz) continue // strictly no 180-degree U-turns!
    const straight = dirs[i][0] === inDx && dirs[i][1] === inDz
    cands.push({ ix: nx, iz: nz, straight })
  }
  if (!cands.length) return [prevIx, prevIz]
  if (cands.length === 1) return [cands[0].ix, cands[0].iz]

  cop._roamStep = ((cop._roamStep || 0) + 1) | 0
  const seed = ((cop.id + 1) * 73856093) ^ (cop._roamStep * 19349663) ^ ((curIx + 4) * 83492791) ^ ((curIz + 4) * 297121507)
  const rng = ((seed >>> 0) % 1000) / 1000

  // Prefer spreading away from intersections already targeted by another patrolling cruiser + natural mix of straight & turns.
  const fleet = sim.policeFleet
  let best = cands[0],
    bestScore = -1e9
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i]
    let crowd = 0
    if (fleet) {
      for (let j = 0; j < fleet.length; j++) {
        const o = fleet[j]
        if (!o || o === cop || o.hidden || o.chasing) continue
        if (o.roamP1 && o.roamP1[0] === c.ix && o.roamP1[1] === c.iz) crowd += 1.2
        if (o.roamP2 && o.roamP2[0] === c.ix && o.roamP2[1] === c.iz) crowd += 0.6
      }
    }
    const edgePen = (abs(c.ix) === 3 ? 0.18 : 0) + (abs(c.iz) === 3 ? 0.18 : 0)
    const jitter = (((seed + i * 2654435761) >>> 0) % 1000) / 1000
    // Keep ~48% straight avenues and ~52% smooth turns, with mild preference toward inner city avenues.
    const score = (c.straight ? 0.32 : 0.28) + jitter * 0.72 + (i === Math.floor(rng * cands.length) ? 0.22 : 0) - crowd - edgePen
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }
  return [best.ix, best.iz]
}

// Initialize a forward-only 4-intersection roaming chain P0 -> P1 -> P2 -> P3 aligned with the cruiser's actual street & heading.
function initRoamChain(sim, city, cop, cLoc) {
  const nearIx = clamp(round(cLoc.x / city.sx), -3, 3)
  const nearIz = clamp(round(cLoc.z / city.sz), -3, 3)
  let onVert = abs(cLoc.x - nearIx * city.sx) <= abs(cLoc.z - nearIz * city.sz)
  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw)
  const w1 = city.local(cop.x + fx * 0.5, cop.z + fz * 0.5)
  const lFx = w1.x - cLoc.x,
    lFz = w1.z - cLoc.z

  // Inside an intersection box, pick the street axis closest to the car's current heading so it rolls straight through smoothly!
  if (abs(cLoc.x - nearIx * city.sx) < 12 && abs(cLoc.z - nearIz * city.sz) < 12) {
    onVert = abs(lFz) >= abs(lFx)
  }

  let p0Ix, p0Iz, p1Ix, p1Iz
  const setupVert = () => {
    let dirZ = abs(lFz) > 0.04 ? (lFz >= 0 ? 1 : -1) : nearIz >= 3 ? -1 : 1
    let zNext = dirZ > 0 ? clamp(ceil(cLoc.z / city.sz), -3, 3) : clamp(floor(cLoc.z / city.sz), -3, 3)
    if (city.isBlockedNode?.(nearIx, zNext)) return false
    if (
      abs(zNext * city.sz - cLoc.z) < 14 &&
      zNext + dirZ >= -3 &&
      zNext + dirZ <= 3 &&
      !city.isBlockedNode?.(nearIx, zNext + dirZ)
    )
      zNext += dirZ
    // If pointing off the outer boundary wall or Imperial Palace moat, turn along the valid horizontal perimeter street instead of reversing.
    if (
      zNext * city.sz * dirZ <= cLoc.z * dirZ + 4 &&
      (zNext === 3 || zNext === -3 || city.isBlockedNode?.(nearIx, zNext + dirZ))
    )
      return false
    p1Ix = nearIx
    p1Iz = zNext
    p0Ix = nearIx
    p0Iz = clamp(zNext - dirZ, -3, 3)
    if (p0Iz === p1Iz || city.isBlockedNode?.(p0Ix, p0Iz)) p0Iz = zNext >= 3 ? 2 : zNext <= -3 ? -2 : zNext - dirZ
    if (city.isBlockedNode?.(p0Ix, p0Iz)) return false
    return true
  }
  const setupHoriz = () => {
    let dirX = abs(lFx) > 0.04 ? (lFx >= 0 ? 1 : -1) : nearIx >= 3 ? -1 : 1
    let xNext = dirX > 0 ? clamp(ceil(cLoc.x / city.sx), -3, 3) : clamp(floor(cLoc.x / city.sx), -3, 3)
    if (city.isBlockedNode?.(xNext, nearIz)) return false
    if (
      abs(xNext * city.sx - cLoc.x) < 14 &&
      xNext + dirX >= -3 &&
      xNext + dirX <= 3 &&
      !city.isBlockedNode?.(xNext + dirX, nearIz)
    )
      xNext += dirX
    if (
      xNext * city.sx * dirX <= cLoc.x * dirX + 4 &&
      (xNext === 3 || xNext === -3 || city.isBlockedNode?.(xNext + dirX, nearIz))
    )
      return false
    p1Ix = xNext
    p1Iz = nearIz
    p0Ix = clamp(xNext - dirX, -3, 3)
    p0Iz = nearIz
    if (p0Ix === p1Ix || city.isBlockedNode?.(p0Ix, p0Iz)) p0Ix = xNext >= 3 ? 2 : xNext <= -3 ? -2 : xNext - dirX
    if (city.isBlockedNode?.(p0Ix, p0Iz)) return false
    return true
  }

  const fallbackNeighbor = () => {
    p0Ix = nearIx
    p0Iz = nearIz
    const cands = [
      [nearIx > 0 ? nearIx - 1 : nearIx + 1, nearIz],
      [nearIx > 0 ? nearIx + 1 : nearIx - 1, nearIz],
      [nearIx, nearIz > 0 ? nearIz - 1 : nearIz + 1],
      [nearIx, nearIz > 0 ? nearIz + 1 : nearIz - 1],
    ]
    for (const [cx, cz] of cands) {
      if (cx >= -3 && cx <= 3 && cz >= -3 && cz <= 3 && !city.isBlockedNode?.(cx, cz)) {
        p1Ix = cx
        p1Iz = cz
        return
      }
    }
    p1Ix = 0
    p1Iz = 0
  }
  if (onVert) {
    if (!setupVert() && !setupHoriz()) fallbackNeighbor()
  } else {
    if (!setupHoriz() && !setupVert()) fallbackNeighbor()
  }

  const p2 = pickNextRoamNode(sim, cop, p0Ix, p0Iz, p1Ix, p1Iz)
  const p3 = pickNextRoamNode(sim, cop, p1Ix, p1Iz, p2[0], p2[1])
  cop.roamP0 = [p0Ix, p0Iz]
  cop.roamP1 = [p1Ix, p1Iz]
  cop.roamP2 = p2
  cop.roamP3 = p3
}

// Distance from point (px, pz) to axis-aligned street segment (ax, az) -> (bx, bz).
function segDist2D(px, pz, ax, az, bx, bz) {
  const vx = bx - ax,
    vz = bz - az
  const lenSq = vx * vx + vz * vz
  if (lenSq < 1e-4) return hypot(px - ax, pz - az)
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1)
  return hypot(px - (ax + vx * t), pz - (az + vz * t))
}

// Calm city patrol planner: drives real physics smoothly across the city grid like normal roaming traffic
// (forward-only intersection chain with smooth 90-degree fillets, lane-keeping, and clean highway/mountain return).
export function computePatrolPlan(sim, cop) {
  const city = sim.city
  const distToPlayer = hypot(sim.p.x - cop.x, sim.p.z - cop.z)

  probeWallRays(wallScratch, sim, cop)
  probeObstacles(obsScratch, sim, cop, true)

  const laneOff = (sim.track.id === 'tokyo' ? -1 : 1) * 3.45
  const patrolSpeed = cop.patrolSpeed || 13.5

  // Support spline roaming on mountain pass / coastal bypass AND seamless return into the city grid after a chase!
  if (city.outside(cop.x, cop.z)) {
    cop.roamP0 = null
    const cRef = city.region.nearest(cop.x, cop.z)
    const inTunnel = !!city.region.tunnel(cRef.s)
    const dir = cop.patrolSplineDir || (cos(cRef.yaw - cop.yaw) >= 0 ? 1 : -1)
    const splOff = dir * laneOff
    const exitIz = dir < 0 ? -1 : 1
    sampleSplinePath(city, city.region, cRef.s, dir, cRef.offset, splOff, -3, exitIz === -1 ? 0 : 0, true)
    const res = analyzeTrajectory(sim, cop, max(patrolSpeed, 18), false, wallScratch, obsScratch, inTunnel)
    res.distToPlayer = distToPlayer
    res.closingSpeed = 0
    return res
  }
  if (city.bypass(cop.x, cop.z)) {
    cop.roamP0 = null
    const cRef = city.nearest(cop.x, cop.z)
    const inTunnel = !city.coast && !!city.bypassTunnel?.(cRef.s)
    const dir = cop.patrolSplineDir || (cos(cRef.yaw - cop.yaw) >= 0 ? 1 : -1)
    const splOff = dir * laneOff
    sampleSplinePath(city, city, cRef.s, dir, cRef.offset, splOff, 3, 0, false)
    const res = analyzeTrajectory(sim, cop, max(patrolSpeed, 17), false, wallScratch, obsScratch, inTunnel)
    res.distToPlayer = distToPlayer
    res.closingSpeed = 0
    return res
  }

  const cLoc = city.local(cop.x, cop.z)

  // Initialize or re-sync forward roaming chain whenever needed (spawn, post-chase return, or pushed off corridor).
  if (!cop.roamP0 || !cop.roamP1 || !cop.roamP2 || !cop.roamP3) {
    initRoamChain(sim, city, cop, cLoc)
  } else {
    const d1 = segDist2D(
      cLoc.x,
      cLoc.z,
      cop.roamP0[0] * city.sx,
      cop.roamP0[1] * city.sz,
      cop.roamP1[0] * city.sx,
      cop.roamP1[1] * city.sz,
    )
    const d2 = segDist2D(
      cLoc.x,
      cLoc.z,
      cop.roamP1[0] * city.sx,
      cop.roamP1[1] * city.sz,
      cop.roamP2[0] * city.sx,
      cop.roamP2[1] * city.sz,
    )
    if (min(d1, d2) > 26) initRoamChain(sim, city, cop, cLoc)
  }

  let p0x = cop.roamP0[0] * city.sx,
    p0z = cop.roamP0[1] * city.sz
  let p1x = cop.roamP1[0] * city.sx,
    p1z = cop.roamP1[1] * city.sz
  let p2x = cop.roamP2[0] * city.sx,
    p2z = cop.roamP2[1] * city.sz
  let p3x = cop.roamP3[0] * city.sx,
    p3z = cop.roamP3[1] * city.sz

  const pastArc = sampleCityCornerChain(
    city,
    cLoc.x,
    cLoc.z,
    p0x,
    p0z,
    p1x,
    p1z,
    p2x,
    p2z,
    p3x,
    p3z,
    true,
    true,
    laneOff,
    laneOff,
    null,
    0,
    1,
  )

  // Advance chain smoothly whether going straight through P1 OR exiting a 90-degree corner fillet onto P1 -> P2!
  const d1x = p1x - p0x,
    d1z = p1z - p0z
  const len1 = max(1, hypot(d1x, d1z))
  const u1x = d1x / len1,
    u1z = d1z / len1
  const d2x = p2x - p1x,
    d2z = p2z - p1z
  const len2 = max(1, hypot(d2x, d2z))
  const u2x = d2x / len2,
    u2z = d2z / len2
  const isTurn = abs(u1x * u2z - u1z * u2x) > 0.5
  const progPastP1OnLeg1 = (cLoc.x - p1x) * u1x + (cLoc.z - p1z) * u1z
  const progOnLeg2 = (cLoc.x - p1x) * u2x + (cLoc.z - p1z) * u2z
  const latOnLeg2 = abs((cLoc.x - p1x) * -u2z + (cLoc.z - p1z) * u2x)

  const shouldAdvance = isTurn
    ? pastArc > 1.5 || (progOnLeg2 > 14 && latOnLeg2 < 12)
    : progPastP1OnLeg1 > 6.0

  if (shouldAdvance) {
    cop.roamP0 = cop.roamP1
    cop.roamP1 = cop.roamP2
    cop.roamP2 = cop.roamP3
    cop.roamP3 = pickNextRoamNode(sim, cop, cop.roamP1[0], cop.roamP1[1], cop.roamP2[0], cop.roamP2[1])
  }

  const inTunnel = !city.coast && !!city.coreUnderpass?.(cop.x, cop.z)
  const res = analyzeTrajectory(sim, cop, patrolSpeed, false, wallScratch, obsScratch, inTunnel)
  res.distToPlayer = distToPlayer
  res.closingSpeed = 0
  return res
}

export function extractPoliceFeatures(out, sim, cop, plan) {
  out[0] = clamp((cop.speed || 0) / 60, -0.4, 1.5)
  out[1] = clamp((cop.side || 0) / 18, -1.5, 1.5)
  out[2] = clamp((cop.turn || 0) / 2.7, -1.5, 1.5)
  out[3] = clamp((cop.steer || 0) / 0.6, -1, 1)
  out[4] = clamp(plan.headingErr || 0, -Math.PI, Math.PI) / Math.PI
  out[5] = clamp(plan.farHeadingErr ?? plan.headingErr ?? 0, -Math.PI, Math.PI) / Math.PI
  out[6] = clamp((plan.crossErr || 0) / 9, -1.5, 1.5)
  out[7] = clamp(plan.turnNear || 0, -1.6, 1.6)
  out[8] = clamp(plan.turnFar || 0, -1.6, 1.6)
  out[9] = clamp((plan.distToCorner ?? 90) / 90, 0, 1)
  out[10] = clamp((plan.leftClear ?? 10) / 10, 0, 1)
  out[11] = clamp((plan.rightClear ?? 10) / 10, 0, 1)
  out[12] = clamp((plan.frontClear ?? 45) / 45, 0, 1)
  out[13] = clamp((plan.frontLeftClear ?? 36) / 36, 0, 1)
  out[14] = clamp((plan.frontRightClear ?? 36) / 36, 0, 1)
  out[15] = clamp((plan.obsDist ?? 36) / 36, 0, 1)
  out[16] = clamp((plan.obsLat ?? 0) / 4.5, -1, 1)
  out[17] = clamp((cop.grade || 0) / 0.18, -1.5, 1.5)
  out[18] = clamp(plan.wet ?? sim.climate?.wet ?? 0, 0, 1)
  out[19] = clamp((plan.speedCap || 0) / 60, 0, 1.3)
  return out
}

const pNormBuf = new Float32Array(POLICE_INPUT_DIM)
const pH1Buf = new Float32Array(POLICE_HIDDEN_DIM)
const pH2Buf = new Float32Array(POLICE_HIDDEN_DIM)
const pOutScratch = { steer: 0, gas: 0, brake: 0 }

// 20 -> 48 (tanh) -> 48 (tanh) -> 3 ([tanh steer, sigmoid gas, sigmoid brake]), zero-GC hot path.
export function inferPolicePolicy(features, model = activePoliceModel, out = null) {
  if (
    !model ||
    !model.w1 ||
    !model.mean ||
    model.mean.length !== POLICE_INPUT_DIM ||
    model.w1.length !== POLICE_INPUT_DIM * POLICE_HIDDEN_DIM ||
    model.w2.length !== POLICE_HIDDEN_DIM * POLICE_HIDDEN_DIM ||
    model.w3.length !== POLICE_HIDDEN_DIM * POLICE_OUTPUT_DIM
  ) {
    return null
  }
  const { mean, std, w1, b1, w2, b2, w3, b3 } = model
  const inDim = POLICE_INPUT_DIM,
    hid = POLICE_HIDDEN_DIM
  for (let i = 0; i < inDim; i++) pNormBuf[i] = (features[i] - mean[i]) / (std[i] || 1)
  for (let j = 0; j < hid; j++) {
    let sum = b1[j]
    const row = j * inDim
    for (let i = 0; i < inDim; i++) sum += w1[row + i] * pNormBuf[i]
    pH1Buf[j] = tanh(sum)
  }
  for (let j = 0; j < hid; j++) {
    let sum = b2[j]
    const row = j * hid
    for (let i = 0; i < hid; i++) sum += w2[row + i] * pH1Buf[i]
    pH2Buf[j] = tanh(sum)
  }
  let s0 = b3[0],
    s1 = b3[1],
    s2 = b3[2]
  for (let i = 0; i < hid; i++) {
    const h = pH2Buf[i]
    s0 += w3[i] * h
    s1 += w3[hid + i] * h
    s2 += w3[2 * hid + i] * h
  }
  const target = out || pOutScratch
  target.steer = clamp(tanh(s0), -1, 1)
  target.gas = clamp(sigmoid(s1), 0, 1)
  target.brake = clamp(sigmoid(s2), 0, 1)
  return target
}

// High-skill physics-grounded teacher policy used for Behavior Cloning + DAgger training (and fallback).
export function expertPolicePolicy(sim, cop, plan) {
  const speed = max(0, cop.speed || 0)
  const beta = atan2(cop.side || 0, max(speed, 4))
  const maxLock = min(0.6, (sim.race ? 0.48 : 0.56) / (1 + (speed * speed) / (sim.race ? 210 : 120)))

  // Wall repulsion using side (+/-90) AND front-diagonal (+/-28) rays!
  let wallBias = 0
  const lc = plan.leftClear ?? 10
  const rc = plan.rightClear ?? 10
  const fc = plan.frontClear ?? 45
  const flc = plan.frontLeftClear ?? 36
  const frc = plan.frontRightClear ?? 36
  if (lc < 3.2) wallBias += ((3.2 - lc) / 3.2) * 0.36
  if (rc < 3.2) wallBias -= ((3.2 - rc) / 3.2) * 0.36
  if (flc < 11.5 && flc < frc - 0.6) wallBias += ((11.5 - flc) / 11.5) * 0.28
  if (frc < 11.5 && frc < flc - 0.6) wallBias -= ((11.5 - frc) / 11.5) * 0.28

  const hErr = plan.headingErr || 0
  const absHErr = abs(hErr)
  const bestFwd = max(fc, flc, frc)

  // Feedforward curvature steer for immediate corner radius + pure-pursuit feedback + cross-track damping.
  const kNear = clamp((plan.turnNear || 0) / 18, -0.14, 0.14)
  const ffWheel = atan(POLICE_WHEELBASE * kNear) * 0.55

  // Dual-regime slip stabilization (smooth blend so MLP fits with minimal steer MSE):
  const overBlend = clamp((abs(beta) - 0.11) / 0.06, 0, 1) * (beta * (cop.turn || 0) < 0 ? 1 : 0)
  const slipTerm = -beta * 0.45 * (1 - overBlend) + beta * 0.68 * overBlend

  const desiredWheel =
    ffWheel +
    hErr * (1.28 + 0.008 * speed) +
    clamp((plan.crossErr || 0) * 0.032, -0.18, 0.18) +
    wallBias +
    slipTerm -
    (cop.turn || 0) * 0.085
  const rawSteer = clamp(desiredWheel / max(0.02, maxLock), -1, 1)

  // Smooth high-speed 180-degree reversal guard (no cliff discontinuity for MLP):
  // brake cleanly in-lane before executing a tight turnaround!
  const revGuard = clamp((absHErr - 1.35) / 0.45, 0, 1) * clamp((speed - 5.5) / 2.5, 0, 1)
  const centerSteer = clamp(((rc - lc) * 0.04 + wallBias) / max(0.02, maxLock), -0.35, 0.35)
  const steer = rawSteer * (1 - revGuard) + centerSteer * revGuard

  // Target speed from physics braking envelope (already integrates curvature, steering lock, wet grip, grade, walls, traffic).
  const wet = plan.wet ?? sim.climate?.wet ?? 0
  let targetSpeed = plan.speedCap ?? 20
  if (absHErr > 0.52) targetSpeed = min(targetSpeed, 12.2 * (1 - 0.12 * wet))
  if (absHErr > 0.95) targetSpeed = min(targetSpeed, 8.2)
  if (absHErr > 1.55) targetSpeed = min(targetSpeed, fc < 3.2 && bestFwd < 5.5 ? 0 : 5.4)
  if (fc < 3.0 && bestFwd < 5.4) targetSpeed = 0
  targetSpeed *= 1 - revGuard * 0.85
  if (abs(beta) > 0.16) targetSpeed *= 0.82
  if (plan.trafficPenalty > 0) targetSpeed = min(targetSpeed, max(2, targetSpeed * (1 - plan.trafficPenalty * 0.55)))

  const err = targetSpeed - (cop.speed || 0)
  // Grade compensation: add gentle gas bias uphill, ease throttle downhill.
  const gradeBias = clamp((cop.grade || 0) * 1.4, -0.18, 0.22)
  let gas = 0,
    brake = 0
  if (targetSpeed < 0.8 && speed < 1.2) {
    gas = 0
    brake = 0.78
  } else if (err >= -0.25) {
    gas = clamp(0.26 + err / 5.2 + gradeBias, 0, 1) * (1 - revGuard)
    if (abs(beta) > 0.18) gas *= 0.62
  } else {
    brake = clamp((-err - 0.35) / 6.2 - gradeBias * 0.5, 0, 1)
    if (brake < 0.06) gas = clamp(0.14 + err * 0.18 + gradeBias, 0, 0.16)
  }
  brake = max(brake, revGuard * 0.95)
  return { steer, gas, brake }
}
