import { POLICE_AI_MODEL } from './police-ai-weights.js'

const { sin, cos, abs, hypot, atan2, tanh, exp, sqrt, min, max, round } = Math
const clamp = (v, a, b) => max(a, min(b, v))
const wrap = (v, n) => ((v % n) + n) % n
const wrapAngle = (v) => wrap(v + Math.PI, Math.PI * 2) - Math.PI
const sigmoid = (x) => 1 / (1 + exp(-clamp(x, -20, 20)))

export const POLICE_INPUT_DIM = 13
export const POLICE_HIDDEN_DIM = 32
export const POLICE_OUTPUT_DIM = 3
export const POLICE_CRASH_THRESHOLD = 2 // > 2 crashes (i.e. 3rd crash) triggers pursuit
export const POLICE_PURSUIT_SECONDS = 70

let activePoliceModel = POLICE_AI_MODEL

export function setPoliceModel(model) {
  activePoliceModel = model
}

export function getPoliceModel() {
  return activePoliceModel
}

// Pre-allocated 7x7 city-grid BFS buffers (49 nodes, zero GC churn at 120 Hz).
const GRID_N = 7
const GRID_SIZE = GRID_N * GRID_N
const bfsParent = new Int8Array(GRID_SIZE)
const bfsDist = new Float32Array(GRID_SIZE)
const bfsQueue = new Int8Array(GRID_SIZE)

function nodeId(ix, iz) {
  return (ix + 3) * GRID_N + (iz + 3)
}

// Find next grid intersection (ix, iz) on shortest path from start to goal on the 7x7 city grid.
export function nextCityIntersection(startIx, startIz, goalIx, goalIz, sx, sz) {
  const sIx = clamp(round(startIx), -3, 3)
  const sIz = clamp(round(startIz), -3, 3)
  const gIx = clamp(round(goalIx), -3, 3)
  const gIz = clamp(round(goalIz), -3, 3)
  const start = nodeId(sIx, sIz)
  const goal = nodeId(gIx, gIz)
  if (start === goal) return { ix: gIx, iz: gIz, nextIx: gIx, nextIz: gIz }

  bfsDist.fill(1e9)
  bfsParent.fill(-1)
  bfsDist[start] = 0
  let head = 0,
    tail = 0
  bfsQueue[tail++] = start

  // Dijkstra/SPFA over 49 grid nodes weighted by real block lengths (sx vs sz).
  while (head < tail) {
    const u = bfsQueue[head++]
    const ux = Math.floor(u / GRID_N) - 3
    const uz = (u % GRID_N) - 3
    const du = bfsDist[u]
    for (let k = 0; k < 4; k++) {
      const vx = ux + (k === 0 ? 1 : k === 1 ? -1 : 0)
      const vz = uz + (k === 2 ? 1 : k === 3 ? -1 : 0)
      if (vx < -3 || vx > 3 || vz < -3 || vz > 3) continue
      const v = nodeId(vx, vz)
      const w = k < 2 ? sx : sz
      if (du + w < bfsDist[v]) {
        bfsDist[v] = du + w
        bfsParent[v] = u
        if (tail < GRID_SIZE * 4) bfsQueue[tail++ % GRID_SIZE] = v
      }
    }
  }

  let cur = goal,
    prev = goal
  let guard = 0
  while (cur !== start && cur !== -1 && guard++ < GRID_SIZE) {
    prev = cur
    cur = bfsParent[cur]
  }
  const firstX = Math.floor(prev / GRID_N) - 3
  const firstZ = (prev % GRID_N) - 3
  // Also find the step after first so we can anticipate turns smoothly.
  let after = goal,
    nextAfter = prev
  guard = 0
  while (after !== prev && after !== -1 && guard++ < GRID_SIZE) {
    nextAfter = after
    after = bfsParent[after]
  }
  const nextX = Math.floor(nextAfter / GRID_N) - 3
  const nextZ = (nextAfter % GRID_N) - 3
  return { ix: firstX, iz: firstZ, nextIx: nextX, nextIz: nextZ }
}

// Compute clearance to walls on left/right of the police car in meters [0..10].
export function probeSideWalls(sim, cop) {
  const rx = cos(cop.yaw),
    rz = sin(cop.yaw)
  let leftClear = 10,
    rightClear = 10
  if (sim.race) {
    const ref = sim.road.nearest(cop.x, cop.z)
    const dir = cos(ref.yaw - cop.yaw) >= 0 ? 1 : -1
    const edge = 12.2
    const signed = ref.offset * dir
    leftClear = clamp(edge + signed, 0, 10)
    rightClear = clamp(edge - signed, 0, 10)
    return { leftClear, rightClear }
  }
  const city = sim.city
  for (const side of [-1, 1]) {
    let clear = 10
    for (let d = 1.5; d <= 9.5; d += 2.0) {
      let hit = false
      city.wall(cop.x + side * rx * d, cop.z + side * rz * d, () => {
        hit = true
      })
      if (hit) {
        clear = d - 1.0
        break
      }
    }
    if (side < 0) leftClear = clear
    else rightClear = clear
  }
  return { leftClear, rightClear }
}

// High-level road-aware pursuit planner with multi-unit surround tactics (Free Roam city, bypass & mountain).
// roleIdx: 0 = tail pursuer, 1 = front blocker, 2 = left flank pin, 3 = right flank pin, 4 = ahead intercept.
export function computePursuitPlan(sim, cop, roleIdx = 0) {
  const p = sim.p
  const dxP = p.x - cop.x,
    dzP = p.z - cop.z
  const distToPlayer = hypot(dxP, dzP)
  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw)
  const pFx = sin(p.yaw),
    pFz = -cos(p.yaw)
  const pRx = cos(p.yaw),
    pRz = sin(p.yaw)
  const pVx = pFx * p.speed + pRx * (p.side || 0)
  const pVz = pFz * p.speed + pRz * (p.side || 0)
  const cVx = fx * cop.speed + cos(cop.yaw) * (cop.side || 0)
  const cVz = fz * cop.speed + sin(cop.yaw) * (cop.side || 0)
  const invD = 1 / max(1, distToPlayer)
  const closingSpeed = ((cVx - pVx) * dxP + (cVz - pVz) * dzP) * invD

  // Compute tactical surround aim offset relative to player when closing within 65 m.
  let roleFwd = 0,
    roleLat = 0,
    roleSpeedBoost = 0
  if (distToPlayer < 65) {
    if (roleIdx === 1) {
      // Front blocker: race ahead of player and cut across to brake-check / box front.
      roleFwd = 13 + clamp(abs(p.speed) * 0.35, 0, 12)
      roleSpeedBoost = 8
    } else if (roleIdx === 2) {
      // Left flank pin: pull right alongside player's left door.
      roleFwd = 1.5
      roleLat = -2.45
      roleSpeedBoost = 5
    } else if (roleIdx === 3) {
      // Right flank pin: pull right alongside player's right door.
      roleFwd = 1.5
      roleLat = 2.45
      roleSpeedBoost = 5
    } else if (roleIdx === 4) {
      // Interceptor: aim well ahead along player velocity to cut off next turn.
      roleFwd = 22 + clamp(abs(p.speed) * 0.5, 0, 18)
      roleSpeedBoost = 9
    }
  }
  const targetPlayerX = p.x + pFx * roleFwd + pRx * roleLat
  const targetPlayerZ = p.z + pFz * roleFwd + pRz * roleLat

  let goalX = targetPlayerX,
    goalZ = targetPlayerZ,
    crossErr = 0,
    turnNear = 0,
    turnFar = 0,
    speedCap = 46

  if (sim.race) {
    // Circuits do not run police chases; fallback safe stub if ever queried by tests.
    const road = sim.road
    const cRef = road.nearest(cop.x, cop.z)
    const pt = road.at(cRef.s + 18, 0)
    goalX = pt.x
    goalZ = pt.z
  } else {
    const city = sim.city
    const cOut = city.outside(cop.x, cop.z),
      pOut = city.outside(p.x, p.z)
    const cByp = city.bypass(cop.x, cop.z),
      pByp = city.bypass(p.x, p.z)

    const followSpline = (spline, cS, targetS, targetOff) => {
      const ds = targetS - cS
      const dir = ds >= 0 ? 1 : -1
      const look = clamp(12 + cop.speed * 0.42, 12, max(14, abs(ds) + 8))
      const sGoal = clamp(cS + dir * look, 2, spline.length - 2)
      const pt = spline.at(sGoal, clamp(targetOff, -6.4, 6.4))
      const y0 = spline.at(clamp(cS, 2, spline.length - 2)).yaw
      const y1 = spline.at(clamp(cS + dir * 20, 2, spline.length - 2)).yaw
      const y2 = spline.at(clamp(cS + dir * 55, 2, spline.length - 2)).yaw
      goalX = pt.x
      goalZ = pt.z
      turnNear = clamp((wrapAngle(y1 - y0) / 20) * 18, -1.6, 1.6) * dir
      turnFar = clamp((wrapAngle(y2 - y1) / 35) * 18, -1.6, 1.6) * dir
      const cProj = spline.nearest(cop.x, cop.z)
      crossErr = (clamp(targetOff, -6.4, 6.4) - cProj.offset) * dir
    }

    if (cOut && pOut) {
      const cRef = city.region.nearest(cop.x, cop.z)
      const pRef = city.region.nearest(p.x, p.z)
      const sAim = clamp(pRef.s + roleFwd * (cos(pRef.yaw - p.yaw) >= 0 ? 1 : -1), 4, city.region.length - 4)
      followSpline(city.region, cRef.s, sAim, abs(pRef.s - cRef.s) < 48 ? pRef.offset + roleLat : 0)
      speedCap = 54 + roleSpeedBoost * 0.4
    } else if (cByp && pByp) {
      const cRef = city.nearest(cop.x, cop.z)
      const pRef = city.nearest(p.x, p.z)
      const sAim = clamp(pRef.s + roleFwd * (cos(pRef.yaw - p.yaw) >= 0 ? 1 : -1), 4, city.length - 4)
      followSpline(city, cRef.s, sAim, abs(pRef.s - cRef.s) < 48 ? pRef.offset + roleLat : 0)
      speedCap = 52 + roleSpeedBoost * 0.4
    } else if (cOut && !pOut) {
      const cRef = city.region.nearest(cop.x, cop.z)
      const a0 = city.region.at(0),
        a1 = city.region.at(city.region.length)
      const exitS = hypot(a0.x - p.x, a0.z - p.z) <= hypot(a1.x - p.x, a1.z - p.z) ? 0 : city.region.length
      followSpline(city.region, cRef.s, exitS, 0)
      speedCap = 48
    } else if (cByp && !pByp) {
      const cRef = city.nearest(cop.x, cop.z)
      const a0 = city.at(0),
        a1 = city.at(city.length)
      const exitS = hypot(a0.x - p.x, a0.z - p.z) <= hypot(a1.x - p.x, a1.z - p.z) ? 0 : city.length
      followSpline(city, cRef.s, exitS, 0)
      speedCap = 48
    } else {
      // Cop is inside the 7x7 city street grid.
      const cLoc = city.local(cop.x, cop.z)
      let pLoc = city.local(targetPlayerX, targetPlayerZ)
      if (pOut) {
        const pRef = city.region.nearest(p.x, p.z)
        pLoc = { x: -city.X, z: pRef.s < city.region.length * 0.5 ? -city.sz : city.sz }
      } else if (pByp) {
        const pRef = city.nearest(p.x, p.z)
        pLoc = { x: city.X, z: pRef.s < city.length * 0.5 ? -city.sz : city.sz }
      }
      pLoc.x = clamp(pLoc.x, -city.X + 2, city.X - 2)
      pLoc.z = clamp(pLoc.z, -city.Z + 2, city.Z - 2)

      const cIx = clamp(round(cLoc.x / city.sx), -3, 3)
      const cIz = clamp(round(cLoc.z / city.sz), -3, 3)
      const pIx = clamp(round(pLoc.x / city.sx), -3, 3)
      const pIz = clamp(round(pLoc.z / city.sz), -3, 3)
      const dxCol = abs(cLoc.x - cIx * city.sx)
      const dzRow = abs(cLoc.z - cIz * city.sz)
      const sameCol = abs(cLoc.x - cIx * city.sx) < 9.2 && abs(pLoc.x - cIx * city.sx) < 9.2 && !pOut && !pByp
      const sameRow = abs(cLoc.z - cIz * city.sz) < 9.2 && abs(pLoc.z - cIz * city.sz) < 9.2 && !pOut && !pByp

      if (sameCol || sameRow) {
        const leadT = clamp(distToPlayer / max(18, cop.speed + 12), 0.1, 0.7)
        const predW = { x: targetPlayerX + pVx * leadT, z: targetPlayerZ + pVz * leadT }
        const predLoc = city.local(predW.x, predW.z)
        const look = clamp(10 + cop.speed * 0.34, 10, max(10, distToPlayer + abs(roleFwd)))
        let tgtX = predLoc.x,
          tgtZ = predLoc.z
        if (sameCol) {
          const dz = predLoc.z - cLoc.z
          const stepZ = Math.sign(dz || -1) * min(abs(dz), look)
          const off = distToPlayer < 24 ? clamp(predLoc.x - cIx * city.sx, -5.2, 5.2) : 0
          tgtX = cIx * city.sx + off
          tgtZ = cLoc.z + stepZ
          crossErr = (tgtX - cLoc.x) * (dz < 0 ? 1 : -1)
        } else {
          const dx = predLoc.x - cLoc.x
          const stepX = Math.sign(dx || 1) * min(abs(dx), look)
          const off = distToPlayer < 24 ? clamp(predLoc.z - cIz * city.sz, -5.2, 5.2) : 0
          tgtX = cLoc.x + stepX
          tgtZ = cIz * city.sz + off
          crossErr = (tgtZ - cLoc.z) * (dx > 0 ? 1 : -1)
        }
        const wp = city.world(tgtX, tgtZ)
        goalX = wp.x
        goalZ = wp.z
        const dirSign = sameCol ? Math.sign(predLoc.z - cLoc.z || -1) : Math.sign(predLoc.x - cLoc.x || 1)
        const p0 = city.world(sameCol ? cIx * city.sx : cLoc.x, sameRow ? cIz * city.sz : cLoc.z)
        const p1 = city.world(
          sameCol ? cIx * city.sx : cLoc.x + dirSign * 18,
          sameRow ? cIz * city.sz : cLoc.z + dirSign * 18,
        )
        const p2 = city.world(
          sameCol ? cIx * city.sx : cLoc.x + dirSign * 42,
          sameRow ? cIz * city.sz : cLoc.z + dirSign * 42,
        )
        const y1 = atan2(p1.x - p0.x, p0.z - p1.z)
        const y2 = atan2(p2.x - p1.x, p1.z - p2.z)
        turnNear = clamp((wrapAngle(y1 - cop.yaw) / 18) * 18, -1.5, 1.5)
        turnFar = clamp((wrapAngle(y2 - y1) / 24) * 18, -1.5, 1.5)
      } else {
        const onVertical = dxCol <= dzRow
        let startIx = cIx,
          startIz = cIz
        if (onVertical && dzRow > 14) {
          const zLow = clamp(Math.floor(cLoc.z / city.sz), -3, 3)
          const zHigh = clamp(Math.ceil(cLoc.z / city.sz), -3, 3)
          const dLow = abs(pLoc.z - zLow * city.sz) + abs(cLoc.z - zLow * city.sz)
          const dHigh = abs(pLoc.z - zHigh * city.sz) + abs(cLoc.z - zHigh * city.sz)
          startIz = dLow <= dHigh ? zLow : zHigh
        } else if (!onVertical && dxCol > 14) {
          const xLow = clamp(Math.floor(cLoc.x / city.sx), -3, 3)
          const xHigh = clamp(Math.ceil(cLoc.x / city.sx), -3, 3)
          const dLow = abs(pLoc.x - xLow * city.sx) + abs(cLoc.x - xLow * city.sx)
          const dHigh = abs(pLoc.x - xHigh * city.sx) + abs(cLoc.x - xHigh * city.sx)
          startIx = dLow <= dHigh ? xLow : xHigh
        }
        const hop = nextCityIntersection(startIx, startIz, pIx, pIz, city.sx, city.sz)
        let wpIx = startIx,
          wpIz = startIz
        const dStart = hypot(cLoc.x - startIx * city.sx, cLoc.z - startIz * city.sz)
        if (dStart < 20) {
          wpIx = hop.ix
          wpIz = hop.iz
        }
        const tx = wpIx * city.sx,
          tz = wpIz * city.sz
        const segDx = tx - cLoc.x,
          segDz = tz - cLoc.z
        const segLen = hypot(segDx, segDz)
        const look = clamp(10 + cop.speed * 0.3, 10, max(10, segLen))
        let lx = cLoc.x + (segDx / max(1, segLen)) * look
        let lz = cLoc.z + (segDz / max(1, segLen)) * look
        if (abs(segDx) < 12) lx = wpIx * city.sx
        else if (abs(segDz) < 12) lz = wpIz * city.sz
        const nextIx = dStart < 20 ? hop.nextIx : hop.ix
        const nextIz = dStart < 20 ? hop.nextIz : hop.iz
        if (segLen < 52 && (nextIx !== wpIx || nextIz !== wpIz)) {
          const nxtX = nextIx * city.sx,
            nxtZ = nextIz * city.sz
          const ndx = nxtX - tx,
            ndz = nxtZ - tz
          const nlen = hypot(ndx, ndz)
          if (nlen > 1) {
            const a1 = atan2(segDx, -segDz)
            const a2 = atan2(ndx, -ndz)
            const cornerAngle = wrapAngle(a2 - a1)
            turnFar = cornerAngle * clamp((52 - segLen) / 36, 0.3, 1)
            if (segLen < 11) {
              const turnIn = clamp((11 - segLen) / 11, 0, 1)
              lx = tx + (ndx / nlen) * (turnIn * 14)
              lz = tz + (ndz / nlen) * (turnIn * 14)
              turnNear = cornerAngle
            } else if (segLen < 24) {
              turnNear = cornerAngle * clamp((24 - segLen) / 16, 0.25, 0.9)
            }
          }
        }
        const wp = city.world(lx, lz)
        goalX = wp.x
        goalZ = wp.z
        crossErr = onVertical ? cLoc.x - cIx * city.sx : cLoc.z - cIz * city.sz
      }

      // Dynamic pursuit speed cap: front/flank units sprint faster to surround & box the player in!
      speedCap =
        distToPlayer > 65
          ? 38 + roleSpeedBoost * 0.5
          : distToPlayer > 22
            ? min(38, max(24, abs(p.speed) + 7 + roleSpeedBoost * 0.5))
            : min(32, max(16, abs(p.speed) + 4 + roleSpeedBoost * 0.4))
      // Front blocker brake-checks once directly ahead of the player to force a stop!
      if (roleIdx === 1 && distToPlayer < 16) {
        const pAhead = (cop.x - p.x) * pFx + (cop.z - p.z) * pFz
        if (pAhead > 4 && pAhead < 14 && abs((cop.x - p.x) * pRx + (cop.z - p.z) * pRz) < 3.4) {
          speedCap = min(speedCap, max(3, abs(p.speed) * 0.55))
        }
      }
      if (abs(turnFar) > 0.35) speedCap = min(speedCap, 16.5)
      if (abs(turnNear) > 0.32) speedCap = min(speedCap, 13.5)
    }
  }

  // Dodge civilian traffic cars ahead in lane.
  let trafficPenalty = 0
  if (!sim.race) {
    const rx = cos(cop.yaw),
      rz = sin(cop.yaw)
    for (let i = 0; i < sim.cars.length; i++) {
      const o = sim.cars[i]
      if (o.hidden) continue
      const dx = o.x - cop.x,
        dz = o.z - cop.z
      if (abs(dx) > 26 || abs(dz) > 26) continue
      const ahead = dx * fx + dz * fz
      const lat = dx * rx + dz * rz
      if (ahead > 2 && ahead < 24 && abs(lat) < 2.6) {
        const push = (lat >= 0 ? -1 : 1) * clamp((24 - ahead) / 8, 0.8, 3.2)
        goalX += rx * push
        goalZ += rz * push
        if (ahead < 10 && abs(lat) < 1.9) trafficPenalty = max(trafficPenalty, (10 - ahead) / 10)
      }
    }
  }

  const aimYaw = atan2(goalX - cop.x, cop.z - goalZ)
  const headingErr = wrapAngle(aimYaw - cop.yaw)
  const { leftClear, rightClear } = probeSideWalls(sim, cop)

  return {
    goalX,
    goalZ,
    headingErr,
    crossErr,
    distToPlayer,
    closingSpeed,
    turnNear,
    turnFar,
    leftClear,
    rightClear,
    speedCap,
    trafficPenalty,
  }
}

// Calm city patrol planner: drives real physics smoothly along city block loops obeying traffic.
export function computePatrolPlan(sim, cop) {
  const city = sim.city
  const cLoc = city.local(cop.x, cop.z)
  const pts = cop.patrolLoop
  if (!pts || !pts.length) return computePursuitPlan(sim, cop, 0)
  const [wpIx, wpIz] = pts[cop.patrolIdx % pts.length]
  const tx = wpIx * city.sx,
    tz = wpIz * city.sz
  const segDx = tx - cLoc.x,
    segDz = tz - cLoc.z
  let segLen = hypot(segDx, segDz)
  if (segLen < 14) {
    cop.patrolIdx = (cop.patrolIdx + 1) % pts.length
  }
  const [curIx, curIz] = pts[cop.patrolIdx % pts.length]
  const [nxtIx, nxtIz] = pts[(cop.patrolIdx + 1) % pts.length]
  const ctx = curIx * city.sx,
    ctz = curIz * city.sz
  const cdx = ctx - cLoc.x,
    cdz = ctz - cLoc.z
  segLen = hypot(cdx, cdz)
  const laneOff = (sim.track.id === 'tokyo' ? -1 : 1) * 3.8
  const dirA = atan2(cdx, -cdz)
  const look = clamp(10 + cop.speed * 0.28, 10, max(10, segLen))
  let lx = cLoc.x + (cdx / max(1, segLen)) * look + cos(dirA) * laneOff * 0.3
  let lz = cLoc.z + (cdz / max(1, segLen)) * look + sin(dirA) * laneOff * 0.3
  if (abs(cdx) < 12) lx = curIx * city.sx + (cdz < 0 ? laneOff : -laneOff)
  else if (abs(cdz) < 12) lz = curIz * city.sz + (cdx > 0 ? laneOff : -laneOff)

  let turnNear = 0,
    turnFar = 0
  const ndx = nxtIx * city.sx - ctx,
    ndz = nxtIz * city.sz - ctz
  const nlen = hypot(ndx, ndz)
  if (segLen < 42 && nlen > 1) {
    const corner = wrapAngle(atan2(ndx, -ndz) - dirA)
    turnFar = corner * clamp((42 - segLen) / 30, 0.3, 1)
    if (segLen < 12) {
      const blend = clamp((12 - segLen) / 12, 0, 1)
      lx = ctx + (ndx / nlen) * (blend * 13)
      lz = ctz + (ndz / nlen) * (blend * 13)
      turnNear = corner
    }
  }
  const wp = city.world(lx, lz)
  const fx = sin(cop.yaw),
    fz = -cos(cop.yaw),
    rx = cos(cop.yaw),
    rz = sin(cop.yaw)
  let speedCap = cop.patrolSpeed || 13.5
  if (abs(turnFar) > 0.35) speedCap = min(speedCap, 11)
  if (abs(turnNear) > 0.3) speedCap = min(speedCap, 9)

  // Slow down smoothly for player or traffic ahead while patrolling normally.
  let trafficPenalty = 0
  const checkAhead = (o) => {
    if (!o || o.hidden || o === cop) return
    const dx = o.x - cop.x,
      dz = o.z - cop.z
    if (abs(dx) > 28 || abs(dz) > 28) return
    const ahead = dx * fx + dz * fz
    const lat = abs(dx * rx + dz * rz)
    if (ahead > 2 && ahead < 22 && lat < 2.4) {
      speedCap = min(speedCap, max(0, (ahead - 6) * 0.9))
      if (ahead < 9) trafficPenalty = max(trafficPenalty, (9 - ahead) / 9)
    }
  }
  checkAhead(sim.p)
  for (let i = 0; i < sim.cars.length; i++) checkAhead(sim.cars[i])
  for (let i = 0; i < (sim.policeFleet?.length || 0); i++) checkAhead(sim.policeFleet[i])

  const aimYaw = atan2(wp.x - cop.x, cop.z - wp.z)
  const headingErr = wrapAngle(aimYaw - cop.yaw)
  const { leftClear, rightClear } = probeSideWalls(sim, cop)
  const distToPlayer = hypot(sim.p.x - cop.x, sim.p.z - cop.z)
  return {
    goalX: wp.x,
    goalZ: wp.z,
    headingErr,
    crossErr: 0,
    distToPlayer,
    closingSpeed: 0,
    turnNear,
    turnFar,
    leftClear,
    rightClear,
    speedCap,
    trafficPenalty,
  }
}

export function extractPoliceFeatures(out, sim, cop, plan) {
  out[0] = clamp(cop.speed / 60, -0.4, 1.5)
  out[1] = clamp((cop.side || 0) / 18, -1.5, 1.5)
  out[2] = clamp((cop.turn || 0) / 2.7, -1.5, 1.5)
  out[3] = clamp(plan.headingErr, -Math.PI, Math.PI) / Math.PI
  out[4] = clamp(plan.crossErr / 10, -1.5, 1.5)
  out[5] = clamp(plan.distToPlayer / 80, 0, 2.0)
  out[6] = clamp(plan.closingSpeed / 40, -1.5, 1.5)
  out[7] = clamp(plan.turnNear, -1.6, 1.6)
  out[8] = clamp(plan.turnFar, -1.6, 1.6)
  out[9] = clamp(plan.leftClear / 10, 0, 1)
  out[10] = clamp(plan.rightClear / 10, 0, 1)
  out[11] = clamp(sim.climate?.wet || 0, 0, 1)
  out[12] = clamp(plan.speedCap / 80, 0.1, 1.2)
  return out
}

const pNormBuf = new Float32Array(POLICE_INPUT_DIM)
const pH1Buf = new Float32Array(POLICE_HIDDEN_DIM)
const pH2Buf = new Float32Array(POLICE_HIDDEN_DIM)

// 12 -> 32 (tanh) -> 32 (tanh) -> 3 ([tanh steer, sigmoid gas, sigmoid brake])
export function inferPolicePolicy(features, model = activePoliceModel) {
  if (!model || !model.w1) return null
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
  return {
    steer: clamp(tanh(s0), -1, 1),
    gas: clamp(sigmoid(s1), 0, 1),
    brake: clamp(sigmoid(s2), 0, 1),
  }
}

// High-skill pursuit teacher policy used for Behavior Cloning + DAgger training (and fallback).
export function expertPolicePolicy(sim, cop, plan) {
  const speed = max(0, cop.speed)
  const driftSlip = atan2(cop.side || 0, max(speed, 4))
  const maxLock = min(0.62, (sim.race ? 0.48 : 0.56) / (1 + (speed * speed) / (sim.race ? 210 : 120)))

  // Gentle wall-repulsion bias if hugging a curb/building wall.
  let wallBias = 0
  if (plan.leftClear < 2.8) wallBias += ((2.8 - plan.leftClear) / 2.8) * 0.28
  if (plan.rightClear < 2.8) wallBias -= ((2.8 - plan.rightClear) / 2.8) * 0.28

  const desiredWheel =
    plan.headingErr * (1.35 + 0.009 * speed) +
    wallBias -
    driftSlip * 0.68 -
    (cop.turn || 0) * 0.09
  const steer = clamp(desiredWheel / max(0.02, maxLock), -1, 1)

  const wet = sim.climate?.wet || 0
  const wetScale = 1 - 0.16 * wet
  let targetSpeed = plan.speedCap
  if (sim.race) {
    // Spline curvature budget (turnNear/turnFar are k * 18).
    const k = max(abs(plan.turnNear), abs(plan.turnFar)) / 18
    targetSpeed = min(targetSpeed, sqrt((17.5 * wetScale) / (k + 0.0005)))
    if (abs(plan.headingErr) > 0.35) targetSpeed = min(targetSpeed, 26 * wetScale)
  } else {
    const kSpline = max(abs(plan.turnNear), abs(plan.turnFar)) / 18
    const cornerV = sqrt((11.5 * wetScale) / (kSpline + 0.002))
    targetSpeed = min(targetSpeed, max(12.5, cornerV))
    if (abs(plan.headingErr) > 0.55) targetSpeed = min(targetSpeed, 14)
    if (abs(plan.headingErr) > 1.0) targetSpeed = min(targetSpeed, 10)
  }
  if (plan.trafficPenalty > 0) targetSpeed *= clamp(1 - plan.trafficPenalty * 0.65, 0.25, 1)
  if (abs(driftSlip) > 0.18) targetSpeed *= 0.84

  const err = targetSpeed - cop.speed
  let gas = 0,
    brake = 0
  if (err >= 0) {
    gas = clamp(0.32 + err / 5.5, 0, 1)
    if (abs(driftSlip) > 0.2) gas *= 0.65
  } else {
    brake = clamp((-err - 0.5) / 7.5, 0, 1)
    if (brake < 0.08) gas = clamp(0.2 + err * 0.15, 0, 0.2)
  }
  return { steer, gas, brake }
}
