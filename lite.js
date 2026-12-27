import { elevation } from './elevation.js'
// Canvas projection for browsers with no WebGL 2 context. Shares the complete simulation.
export class Lite {
  constructor(canvas) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.mirror = document.createElement('canvas')
    this.supportsCabin = true
    this.cameraMode = 0
    this.interp = {
      wheels: Array.from({ length: 4 }, () => ({ height: 0, spin: 0, steer: 0, compression: 0, damage: 0 })),
    }
    this.carPose = { x: 0, y: 0, z: 0, yaw: 0 }
    this.policePose = { x: 0, y: 0, z: 0, yaw: 0, heave: 0, pitch: 0, roll: 0 }
  }
  quality(q) {
    this.limit = q === 'low' ? 600 : 1050
  }
  clear() {
    if (this.sim && this._onRepair && this.sim.onRepair === this._onRepair) {
      this.sim.onRepair = this._prevOnRepair || null
    }
    this._onRepair = this._prevOnRepair = null
    this.tiles = []
  }
  repair() {
    for (let i = 0; i < this.interp.wheels.length; i++) this.interp.wheels[i].damage = 0
  }
  build(sim, q, onProgress) {
    this.clear()
    this.sim = sim
    const prevOnRepair = sim.onRepair
    this._prevOnRepair = prevOnRepair || null
    this._onRepair = () => {
      prevOnRepair?.()
      this.repair()
    }
    sim.onRepair = this._onRepair
    this.quality(q)
    this.cameraMode = 0
    onProgress?.(0.35, 'Building 2D fallback map…')
    const { road } = sim
    const tile = (color, ...points) => {
      for (const q of points) q[2] = (q[2] || 0) + elevation(q[0], q[1], sim.race)
      this.tiles.push({ color, points })
    }
    const rect = (color, x, z, w, d) => tile(color, [x, z], [x + w, z], [x + w, z + d], [x, z + d])
    if (road) {
      for (let i = 0; i < road.points.length; i += 2) {
        let s = i * road.ds,
          e = s + road.ds * 2 + 0.12
        const point = (u, v) => {
          const p = road.at(u, v)
          return [p.x, p.z]
        }
        const strip = (color, a, b) => tile(color, point(s, a), point(e, a), point(e, b), point(s, b))
        strip('#41454e', -9, 9)
        for (const sign of [-1, 1]) strip(i % 4 ? '#ff3251' : 'white', sign * 9, sign * 10)
      }
      rect('white', -9, 0, 18, 1)
    } else {
      const ribbon = (a, b, width, offset, col) => {
        const corner = (q, d) => [q.x + Math.cos(q.yaw) * d, q.z + Math.sin(q.yaw) * d, q.y || 0]
        tile(
          col,
          corner(a, offset),
          corner(b, offset),
          corner(b, offset + width),
          corner(a, offset + width),
        )
      }
      for (const line of sim.city.lines)
        for (let i = 0; i < line.length - 1; i += 4) {
          const a = line[i],
            b = line[Math.min(i + 4, line.length - 1)]
          const yaw = Math.atan2(b.x - a.x, a.z - b.z)
          const start = { ...a, yaw },
            end = { ...b, yaw }
          if (line === sim.city.region.path) {
            ribbon(start, end, 20, -10, '#343846')
            if (i % 8 === 0) for (const side of [-1, 1]) ribbon(start, end, 0.17, side * 4.5, '#e1e3dc')
            if (sim.city.region.tunnel(a.s))
              for (const side of [-1, 1]) ribbon(start, end, 0.39, side * 8, '#ffc474')
          } else if (line === sim.city.path && !sim.city.coast) {
            ribbon(start, end, 20, -10, '#343846')
            if (i % 8 === 0) for (const side of [-1, 1]) ribbon(start, end, 0.17, side * 4.5, '#e1e3dc')
            if (sim.city.bypassTunnel(a.s))
              for (const side of [-1, 1]) ribbon(start, end, 0.39, side * 8, '#ffc474')
          }
          ribbon(start, end, 0.2, 0, '#ffbc49')
          for (const side of [-1, 1]) ribbon(start, end, 0.19, side * 9, '#ecedee')
        }
    }
    onProgress?.(1, 'Track ready')
  }
  render(dt, alpha = 1) {
    const ip = this.sim.poseAt(alpha, this.interp)
    this.draw(this.canvas, false, alpha, ip)
    if (this.cameraMode === 3) {
      this.draw(this.mirror, true, alpha, ip)
      const c = this.ctx,
        { width: w, height: h } = this.canvas,
        p = this.sim.p
      c.save()
      c.fillStyle = '#111624'
      c.fillRect(0, h * 0.74, w, h * 0.26)
      c.translate(w / 2, h * 0.85)
      const r = Math.min(w * 0.24, h * 0.2)
      c.rotate(ip.steer * (this.sim.wheelRatio || (this.sim.race ? 8.18 : 17.42)))
      c.strokeStyle = '#323844'
      c.lineWidth = r * 0.19
      c.beginPath()
      c.arc(0, 0, r, 0, 2 * Math.PI)
      c.stroke()
      c.fillStyle = '#1c2432'
      c.fillRect(-r, -r * 0.13, 2 * r, r * 0.26)
      c.fillStyle = '#e6ad54'
      c.fillRect(-r * 0.06, -1.09 * r, r * 0.12, 0.19 * r)
      c.restore()
      c.fillStyle = '#0a0e16'
      c.fillRect(w * 0.35 - 3, h * 0.16 - 3, w * 0.3 + 6, w * 0.09 + 6)
      c.save()
      c.translate(w * 0.65, h * 0.16)
      c.scale(-1, 1)
      c.drawImage(this.mirror, 0, 0, w * 0.3, w * 0.09)
      c.restore()
      c.fillStyle = '#f8ce66'
      c.textAlign = 'center'
      c.font = 'bold ' + Math.max(13, h * 0.035) + 'px monospace'
      c.fillText((p.reverse ? 'R' : p.gear) + '  ' + Math.round(p.speed * 3.6) + ' km/h', w / 2, h * 0.83)
      c.fillText(Math.round(p.rpm) + ' RPM', w / 2, h * 0.89)
    }
  }
  draw(canvas, rear, alpha = 1, ip = null) {
    const c = canvas.getContext('2d'),
      sim = this.sim,
      { p, race, climate } = sim
    const pose = ip || sim.poseAt(alpha, this.interp)
    const night = climate.day < 0.44 || sim.tunnel
    const w = rear ? 300 : Math.min(innerWidth, this.limit),
      h = rear ? 90 : Math.round((w * innerHeight) / innerWidth)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const sky = c.createLinearGradient(0, 0, 0, h * 0.45)
    sky.addColorStop(
      0,
      sim.tunnel ? '#28282a' : night ? '#09102e' : climate.cloud > 0.5 ? '#53617c' : '#438be0',
    )
    sky.addColorStop(
      1,
      sim.tunnel ? '#514b46' : night ? '#634994' : climate.dusk > 0.48 ? '#ffa177' : '#d3e8fa',
    )
    c.fillStyle = sky
    c.fillRect(0, 0, w, h)
    const motion = p.suspension.motion
    const strength = (this.roadMotion ?? 1) * Math.min(1, Math.hypot(p.speed, p.side) / 5)
    const horizon = h * (0.4 + motion.pitch * strength),
      f = Math.min(w * 1.15, h * 0.94),
      distance = [7.4, 12, 0, 0][this.cameraMode],
      height = [2.8, 5, 1.3, 1.07 + pose.heave][this.cameraMode] + motion.lift * strength
    const yaw = pose.yaw + (rear ? Math.PI : 0),
      sin = Math.sin(yaw),
      cos = Math.cos(yaw)
    const local = ([x, z, y = 0]) => [
      (x - pose.x) * cos + (z - pose.z) * sin,
      distance + (x - pose.x) * sin - (z - pose.z) * cos,
      y -
        (pose.y || 0) -
        (pose.grade || 0) * ((x - pose.x) * Math.sin(pose.yaw) - (z - pose.z) * Math.cos(pose.yaw)),
    ]
    function poly(color, points) {
      const pts = points.map(local)
      if (pts.every((a) => a[1] < 0.35) || pts.every((a) => a[1] > 280)) return
      c.fillStyle = color
      c.beginPath()
      const line = ([x, d, y]) => c.lineTo(w * 0.5 + (x * f) / d, horizon + ((height - y) * f) / d)
      for (let j = 0; j < pts.length; j++) {
        const a = pts[j],
          b = pts[(j + 1) % pts.length]
        if (a[1] >= 0.35) line(a)
        if (a[1] < 0.35 !== b[1] < 0.35) {
          const t = (0.35 - a[1]) / (b[1] - a[1])
          line([a[0] + (b[0] - a[0]) * t, 0.35, a[2] + (b[2] - a[2]) * t])
        }
      }
      c.closePath()
      c.fill()
    }
    c.fillStyle = race
      ? night
        ? '#202236'
        : '#628746'
      : sim.mile && !sim.tunnel
        ? night
          ? '#1a292e'
          : '#657746'
        : '#353746'
    c.fillRect(0, horizon, w, h)
    for (const tile of this.tiles) {
      const [x, z] = tile.points[0]
      if (Math.abs(x - p.x) < 300 && Math.abs(z - p.z) < 300) poly(tile.color, tile.points)
    }
    const objects = []
    if (sim.mile) {
      const road = sim.city.region
      for (
        let s = Math.max(0, Math.ceil((sim.mile.s - 275) / 15) * 15);
        s < Math.min(road.length, sim.mile.s + 275);
        s += 15
      ) {
        for (const side of [-1, 1]) {
          const q = road.at(s, side * (road.tunnel(s) ? 9.8 : 13))
          const [x, d, y] = local([q.x, q.z, q.y + elevation(q.x, q.z)])
          if (d < 1) continue
          objects.push([
            d,
            () => {
              c.save()
              c.translate(w * 0.5 + (x * f) / d, horizon + ((height - y) * f) / d)
              c.scale(f / d, f / d)
              if (road.tunnel(s)) {
                c.fillStyle = '#151626'
                c.fillRect(-0.35, -8, 0.7, 8)
                c.fillStyle = '#fff0c5'
                c.fillRect(-1 - side * 2, -7, 2, 0.38)
              } else {
                c.fillStyle = '#583f33'
                c.fillRect(-0.25, -3, 0.5, 3)
                c.fillStyle = night ? '#0e1e25' : '#234c36'
                c.beginPath()
                c.moveTo(-3, -1)
                c.lineTo(0, -9 - Math.sin(s) * 3)
                c.lineTo(3, -1)
                c.fill()
              }
              c.restore()
            },
          ])
        }
      }
    }
    if (!race) {
      for (let i = -3; i < 3; i++)
        for (let j = -3; j < 3; j++) {
          if (!sim.city.coast && i >= -2 && i <= -1 && j >= -2 && j <= -1) continue
          const x = i * sim.stepX + 12,
            z = j * sim.stepZ + 12,
            u = x + sim.stepX - 24,
            v = z + sim.stepZ - 24
          for (const [a, b, d, e] of [
            [x, z, u, z],
            [x, v, u, v],
            [x, z, x, v],
            [u, z, u, v],
          ]) {
            for (let k = 0; k < 6; k++) {
              const left = a + ((d - a) * k) / 6,
                top = b + ((e - b) * k) / 6,
                right = left + (d - a) / 6,
                bottom = top + (e - b) / 6
              const first = sim.city.world(left, top),
                last = sim.city.world(right, bottom)
              const depth = local([first.x, first.z])[1]
              if (depth < -25 || depth > 215) continue
              const y1 = elevation(first.x, first.z),
                y2 = elevation(last.x, last.z)
              objects.push([
                depth,
                () => {
                  const face = (col, h1, h2) =>
                    poly(col, [
                      [first.x, first.z, h1 + y1],
                      [last.x, last.z, h1 + y2],
                      [last.x, last.z, h2 + y2],
                      [first.x, first.z, h2 + y1],
                    ])
                  face(night ? '#161d38' : '#9e8690', 0, 19 + (k % 3) * 10)
                  face(['#e84c81', '#67cdee', '#ffe0a4'][k % 3], 3, 4)
                  for (let l = 6; l < 19; l += 3) face(night ? '#466085' : '#5e7492', l, l + 1.5)
                },
              ])
            }
          }
        }
    }
    const gate = sim.challenges?.gate
    if (gate) {
      const vertex = (x, y) => [
        gate.x + x * Math.cos(gate.yaw),
        gate.z + x * Math.sin(gate.yaw),
        y + (gate.y || 0) + elevation(gate.x, gate.z),
      ]
      objects.push([
        local(vertex(0, 0))[1],
        () => {
          for (const x of [-9, 9])
            poly('#c0ff23', [
              vertex(x - 0.22, 0),
              vertex(x + 0.22, 0),
              vertex(x + 0.22, 5),
              vertex(x - 0.22, 5),
            ])
        },
      ])
    }
    const visiblePolice = (sim.policeFleet || []).filter((cop) => !cop.hidden)
    const renderList = visiblePolice.length ? [...sim.cars, ...visiblePolice, p] : [...sim.cars, p]
    for (const car of renderList) {
      if (car.hidden || (car === p && this.cameraMode >= 2)) continue
      const cp =
        car === p
          ? pose
          : car.police && sim.policePoseAt
            ? sim.policePoseAt(car, alpha, this.policePose)
            : sim.carPoseAt(car, alpha, this.carPose)
      const [x, d, y] = local([
        cp.x,
        cp.z,
        car === p ? pose.y : car.police ? cp.y || 0 : (cp.y || 0) + elevation(cp.x, cp.z, race),
      ])
      if (d < 1 || d > 175) continue
      const copHeave = car.police ? Math.max(-0.075, Math.min(0.065, cp.heave ?? car.suspension?.heave ?? 0)) : 0
      const copPitch = car.police ? Math.max(-0.048, Math.min(0.048, cp.pitch ?? car.suspension?.pitch ?? 0)) : 0
      const copRoll = car.police ? Math.max(-0.068, Math.min(0.068, cp.roll ?? car.suspension?.roll ?? 0)) : 0
      objects.push([
        d,
        () => {
          c.save()
          c.translate(w / 2 + (f * x) / d, horizon + ((height - y) * f) / d)
          c.scale(f / d, f / d)
          const r = (col, ...args) => {
            c.fillStyle = col
            c.fillRect(...args)
          }
          c.save()
          c.scale(1.44, 0.31)
          const shade = c.createRadialGradient(0, 0, 0.26, 0, 0, 1)
          shade.addColorStop(0, 'rgba(3,4,10,.86)')
          shade.addColorStop(1, 'rgba(3,4,10,0)')
          c.fillStyle = shade
          c.fillRect(-1, -1, 2, 2)
          c.restore()
          r('#17151c', -1, -0.66, 0.39, 0.66)
          r('#17151c', 0.61, -0.66, 0.39, 0.66)
          if (car === p) {
            c.translate(0, -pose.heave + pose.pitch * 1.3)
            c.rotate(-pose.roll)
          } else if (car.police) {
            c.translate(0, -copHeave + copPitch * 1.3)
            c.rotate(-copRoll)
          } else if (car.suspension && car.ml && sim.smartRival) {
            c.translate(0, -car.suspension.heave + car.suspension.pitch * 1.3)
            c.rotate(-car.suspension.roll)
          }
          if (car.damage) {
            c.translate((car.damage.left - car.damage.right) * 0.12, 0)
            c.scale(1 - (car.damage.left + car.damage.right) * 0.09, 1 - car.damage.rear * 0.15)
          }
          r(
            car === p
              ? race
                ? '#152858'
                : '#eeeef3'
              : car.police
                ? '#f2f5fa'
                : car.ml && sim.smartRival
                  ? '#1cf2ff'
                  : '#de6446',
            -0.92,
            -0.87,
            1.84,
            0.69,
          )
          if (car.police) {
            r('#10141c', -0.92, -0.45, 1.84, 0.27)
            if (car.chasing) {
              const cyc = ((car.lightsPhase || sim.time) * 2.4) % 1
              const redOn = cyc < 0.46
              const blueOn = cyc >= 0.5
              r(redOn ? '#ff1c2d' : '#521018', -0.52, -1.39, 0.46, 0.16)
              r('#181c24', -0.06, -1.39, 0.12, 0.16)
              r(blueOn ? '#1680ff' : '#10244a', 0.06, -1.39, 0.46, 0.16)
            } else {
              r('#3b0b10', -0.52, -1.39, 0.46, 0.14)
              r('#181c24', -0.06, -1.39, 0.12, 0.14)
              r('#0b1c3b', 0.06, -1.39, 0.46, 0.14)
            }
          }
          r('#172043', -0.67, -1.23, 1.34, 0.39)
          r(car.damage?.rear > 0.62 ? '#361f27' : '#f02e47', -0.77, -0.68, 0.48, 0.18)
          r(car.damage?.rear > 0.62 ? '#361f27' : '#f02e47', 0.29, -0.68, 0.48, 0.18)
          r(race ? '#e02039' : '#b7c5d4', -0.87, -1.04, 1.74, 0.1)
          c.restore()
        },
      ])
    }
    objects.sort((a, b) => b[0] - a[0]).forEach((o) => o[1]())
    if (!sim.tunnel) {
      c.fillStyle = 'rgba(147,166,183,' + (climate.fog * 0.45 + climate.cloud * 0.1) + ')'
      c.fillRect(0, 0, w, h)
      if (climate.rain > 0) {
        c.strokeStyle = 'rgba(204,224,245,' + climate.rain * 0.52 + ')'
        c.beginPath()
        for (let i = 0; i < 150; i++) {
          const x = (i * 213.77 + sim.time * 70) % w,
            y = (i * 107.25 + sim.time * 620) % h
          c.moveTo(x, y)
          c.lineTo(x + 1.3, y + 11)
        }
        c.stroke()
      }
    }
  }
}
