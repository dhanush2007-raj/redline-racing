import * as T from './vendor/three.module.min.js'
import { shell, mesh, basic, texture, decal } from './vehicles.js'
import { roadPose } from './elevation.js'

// Build high-contrast canvas side door livery texture matching real Tokyo Keishicho or US Panda cruisers.
function doorTexture(tokyo) {
  return texture(512, 192, (c, w, h) => {
    if (tokyo) {
      // Tokyo Metropolitan Police (Keishicho): white upper body, gloss black lower skirt.
      c.fillStyle = '#f3f6fa'
      c.fillRect(0, 0, w, h * 0.56)
      c.fillStyle = '#0d1118'
      c.fillRect(0, h * 0.56, w, h * 0.44)
      // Gold rising-sun shield emblem spanning split
      c.fillStyle = '#e5b93a'
      c.beginPath()
      c.arc(102, h * 0.54, 34, 0, Math.PI * 2)
      c.fill()
      c.strokeStyle = '#6c4b0c'
      c.lineWidth = 4
      c.stroke()
      c.fillStyle = '#11151d'
      c.font = '900 44px Arial, sans-serif'
      c.textAlign = 'left'
      c.textBaseline = 'middle'
      c.fillText('警視庁', 152, h * 0.34)
      c.fillStyle = '#f2f6ff'
      c.font = '900 36px Arial, sans-serif'
      c.fillText('POLICE', 154, h * 0.78)
    } else {
      // Classic US Panda Interceptor: white door panels with dark municipal badge & bold POLICE.
      c.fillStyle = '#f4f7fb'
      c.fillRect(0, 0, w, h)
      c.fillStyle = '#111622'
      c.fillRect(0, h * 0.85, w, h * 0.15)
      // Circular municipal police crest
      c.fillStyle = '#14233f'
      c.beginPath()
      c.arc(92, h * 0.44, 38, 0, Math.PI * 2)
      c.fill()
      c.strokeStyle = '#d9b543'
      c.lineWidth = 5
      c.stroke()
      c.fillStyle = '#e8c958'
      c.font = '900 26px Arial, sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText('★', 92, h * 0.45)
      c.fillStyle = '#0f141e'
      c.textAlign = 'left'
      c.font = '900 54px Arial, sans-serif'
      c.fillText('POLICE', 148, h * 0.44)
      c.fillStyle = '#253147'
      c.font = 'italic 700 20px Arial, sans-serif'
      c.fillText('INTERCEPTOR · 911', 152, h * 0.74)
    }
  })
}

function hoodTexture(tokyo) {
  return texture(256, 256, (c, w, h) => {
    c.fillStyle = tokyo ? '#f3f6fa' : '#0f1219'
    c.fillRect(0, 0, w, h)
    if (tokyo) {
      c.fillStyle = '#0d1118'
      c.fillRect(0, 0, w, 46)
    }
    c.fillStyle = '#e5b93a'
    c.beginPath()
    c.arc(w / 2, h * 0.44, 34, 0, Math.PI * 2)
    c.fill()
    c.strokeStyle = '#ffffff'
    c.lineWidth = 4
    c.stroke()
    c.fillStyle = tokyo ? '#0e131b' : '#f4f7fb'
    c.font = '900 32px Arial, sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('POLICE', w / 2, h * 0.78)
  })
}

// 3D Police Interceptor Cruiser with authentic black-and-white livery and red/blue emergency lights.
export function createPoliceCruiser(sim, scene, glow) {
  const tokyo = sim.track.id === 'tokyo'
  const group = new T.Group()
  const body = new T.Group()
  group.add(body)
  group.visible = false
  scene.add(group)

  const whitePaint = new T.MeshStandardMaterial({ color: 0xf2f5fa, metalness: 0.25, roughness: 0.24 })
  const blackPaint = new T.MeshStandardMaterial({ color: 0x10131a, metalness: 0.35, roughness: 0.26 })
  const glass = new T.MeshStandardMaterial({ color: 0x070d1a, metalness: 0.72, roughness: 0.1 })
  const chrome = new T.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.85, roughness: 0.22 })
  const rubber = new T.MeshLambertMaterial({ color: 0x14151a })
  const headMat = basic(0xeeffff)
  const tailMat = basic(0xff1e24)

  // Main sedan shell (white center/roof + black lower/ends for authentic panda/Keishicho look).
  const bodyShell = shell(body, tokyo ? whitePaint : blackPaint, [
    [-2.35, 0.78, 0.18, 0.68],
    [-1.85, 0.94, 0.15, 0.86],
    [-0.95, 0.96, 0.14, 0.9],
    [0.95, 0.96, 0.14, 0.92],
    [1.85, 0.94, 0.16, 0.92],
    [2.32, 0.84, 0.2, 0.86],
  ])
  bodyShell.castShadow = true

  // Greenhouse / cabin glass
  const cabinShell = shell(body, glass, [
    [-1.18, 0.84, 0.78, 0.88],
    [-0.45, 0.79, 0.8, 1.38, 0.8],
    [0.65, 0.79, 0.8, 1.39, 0.82],
    [1.55, 0.82, 0.82, 0.94],
  ])
  cabinShell.castShadow = true

  // Roof cap (white on both Tokyo Keishicho and US Panda interceptors)
  mesh(body, new T.BoxGeometry(1.38, 0.055, 1.32), whitePaint, 0, 1.385, 0.1)

  // Two-tone side door livery panels (high-contrast POLICE + badge/kanji decals on both flanks)
  const doorTex = doorTexture(tokyo)
  const doorMat = new T.MeshStandardMaterial({ map: doorTex, roughness: 0.28, metalness: 0.18 })
  for (const side of [-1, 1]) {
    const panel = mesh(body, new T.PlaneGeometry(1.98, 0.66), doorMat, side * 0.968, 0.56, 0.05)
    panel.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2
    // Lower black rocker skirt on Tokyo cruiser
    if (tokyo) {
      mesh(body, new T.BoxGeometry(0.06, 0.24, 4.46), blackPaint, side * 0.945, 0.26, 0)
    }
    // A-pillar police spotlight
    mesh(body, new T.CylinderGeometry(0.065, 0.075, 0.12, 12), blackPaint, side * 0.88, 1.04, -0.78).rotation.x =
      Math.PI / 2
    mesh(body, new T.CircleGeometry(0.058, 12), headMat, side * 0.88, 1.04, -0.845).rotation.y = Math.PI
  }

  // Hood crest + POLICE decal
  const hoodTex = hoodTexture(tokyo)
  const hoodMat = new T.MeshStandardMaterial({ map: hoodTex, roughness: 0.28, metalness: 0.2 })
  const hoodDecal = mesh(body, new T.PlaneGeometry(1.32, 1.05), hoodMat, 0, 0.895, -1.46)
  hoodDecal.rotation.x = -Math.PI / 2 + 0.08

  // Roof unit number plate
  const roofDecal = mesh(
    body,
    new T.PlaneGeometry(1.05, 0.42),
    basic(0xffffff, decal(tokyo ? '1 1 0' : '9 1 1', '#f3f6fa', '#101520', 256, 128)),
    0,
    1.418,
    0.45,
  )
  roofDecal.rotation.x = -Math.PI / 2

  // Rear license plate & trunk POLICE lettering
  mesh(
    body,
    new T.PlaneGeometry(0.56, 0.16),
    basic(0xffffff, decal(tokyo ? '警視庁 110' : 'POLICE 911', '#0d1320', '#f6fbff', 384, 112)),
    0,
    0.58,
    2.33,
  )
  mesh(
    body,
    new T.PlaneGeometry(1.18, 0.2),
    basic(0xffffff, decal('P O L I C E', tokyo ? '#f3f6fa' : '#0f131b', tokyo ? '#101520' : '#f4f8ff', 512, 96)),
    0,
    0.88,
    2.24,
  )

  // Heavy front push bumper / bullbar
  mesh(body, new T.BoxGeometry(1.48, 0.09, 0.12), blackPaint, 0, 0.48, -2.41)
  mesh(body, new T.BoxGeometry(1.38, 0.07, 0.1), blackPaint, 0, 0.67, -2.39)
  for (const s of [-0.42, 0.42]) {
    mesh(body, new T.BoxGeometry(0.08, 0.42, 0.16), blackPaint, s, 0.52, -2.38)
  }

  // Headlights & taillights
  for (const s of [-1, 1]) {
    mesh(body, new T.BoxGeometry(0.42, 0.15, 0.04), headMat, s * 0.64, 0.66, -2.33)
    mesh(body, new T.BoxGeometry(0.5, 0.16, 0.04), tailMat, s * 0.62, 0.68, 2.31)
  }

  // Four independent steering & spinning wheels
  const wheelGeo = new T.CylinderGeometry(0.35, 0.35, 0.28, 20)
  const rimGeo = new T.CylinderGeometry(0.21, 0.21, 0.295, 16)
  const wheels = []
  for (const end of [-1, 1]) {
    for (const side of [-1, 1]) {
      const hub = new T.Group()
      const spin = new T.Group()
      group.add(hub)
      hub.add(spin)
      hub.position.set(side * 0.85, 0.35, end * 1.38)
      const tire = mesh(spin, wheelGeo, rubber)
      tire.rotation.z = Math.PI / 2
      tire.castShadow = true
      const rim = mesh(spin, rimGeo, chrome)
      rim.rotation.z = Math.PI / 2
      wheels.push({ hub, spin, front: end < 0 })
    }
  }

  // --- ROOF RED & BLUE EMERGENCY LIGHTBAR ---
  const barGroup = new T.Group()
  barGroup.position.set(0, 1.46, -0.04)
  body.add(barGroup)
  // Mounting feet + central dark speaker housing
  for (const s of [-0.52, 0.52]) mesh(barGroup, new T.BoxGeometry(0.08, 0.09, 0.18), blackPaint, s, -0.02, 0)
  mesh(barGroup, new T.BoxGeometry(0.24, 0.11, 0.22), blackPaint, 0, 0.05, 0)

  const redLensMat = new T.MeshBasicMaterial({ color: 0xff1c2d })
  const blueLensMat = new T.MeshBasicMaterial({ color: 0x157bff })
  const strobeLensMat = new T.MeshBasicMaterial({ color: 0xffffff })
  const redPod = mesh(barGroup, new T.BoxGeometry(0.46, 0.12, 0.21), redLensMat, -0.35, 0.055, 0)
  const bluePod = mesh(barGroup, new T.BoxGeometry(0.46, 0.12, 0.21), blueLensMat, 0.35, 0.055, 0)
  const centerPod = mesh(barGroup, new T.BoxGeometry(0.16, 0.1, 0.225), strobeLensMat, 0, 0.055, 0)
  redPod.castShadow = bluePod.castShadow = false

  // Additive bloom halos on the roof bar
  const makeGlowSprite = (hex, x, size) => {
    const sp = new T.Sprite(
      new T.SpriteMaterial({
        map: glow,
        color: hex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: T.AdditiveBlending,
      }),
    )
    sp.position.set(x, 0.09, 0)
    sp.scale.set(size, size, 1)
    barGroup.add(sp)
    return sp
  }
  const redHalo = makeGlowSprite(0xff1c2d, -0.36, 2.35)
  const blueHalo = makeGlowSprite(0x1680ff, 0.36, 2.35)

  // Real dynamic PointLights casting flashing red & blue illumination onto asphalt, buildings & player car
  const redLight = new T.PointLight(0xff1e2d, 0, 36, 1.55)
  redLight.position.set(-0.45, 1.75, -0.04)
  body.add(redLight)
  const blueLight = new T.PointLight(0x177eff, 0, 36, 1.55)
  blueLight.position.set(0.45, 1.75, -0.04)
  body.add(blueLight)

  // Ground road light-spill decals (visible even on Performance mode / bright days)
  const makeSpill = (hex, x) => {
    const m = mesh(
      group,
      new T.PlaneGeometry(5.8, 7.6),
      new T.MeshBasicMaterial({
        map: glow,
        color: hex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: T.AdditiveBlending,
      }),
      x,
      0.08,
      0,
    )
    m.rotation.x = -Math.PI / 2
    return m
  }
  const redSpill = makeSpill(0xff182c, -1.65)
  const blueSpill = makeSpill(0x1678ff, 1.65)

  const interp = { x: 0, y: 0, z: 0, yaw: 0, grade: 0, speed: 0 }

  return (p, alpha = 1) => {
    const cop = sim.police
    if (!cop || !cop.active || cop.hidden) {
      group.visible = false
      redLight.intensity = 0
      blueLight.intensity = 0
      redHalo.material.opacity = 0
      blueHalo.material.opacity = 0
      redSpill.material.opacity = 0
      blueSpill.material.opacity = 0
      if (cop) cop.visible = false
      return
    }
    sim.carPoseAt(cop, alpha, interp)
    const distSq = (interp.x - p.x) ** 2 + (interp.z - p.z) ** 2
    const visible = distSq < 250 * 250
    cop.visible = visible
    group.visible = visible
    if (!visible) {
      redLight.intensity = 0
      blueLight.intensity = 0
      return
    }
    interp.grade = cop.grade || 0
    interp.speed = cop.speed || 0
    const pose = roadPose((cop.surface ??= {}), interp, sim.race, interp)
    group.position.set(interp.x, pose.y, interp.z)
    group.rotation.set(Math.atan(pose.grade), -interp.yaw, pose.bank, 'YXZ')

    // Suspension pitch/roll/heave & steering/spinning wheels
    const sus = cop.suspension
    body.position.y = sus.heave
    body.rotation.set(sus.pitch, 0, sus.roll)
    for (let i = 0; i < 4; i++) {
      const w = sus.wheels[i],
        rig = wheels[i]
      rig.spin.rotation.x = w.spin
      if (rig.front) rig.hub.rotation.y = -w.steer
    }
    tailMat.color.setHex(cop.braking ? 0xff7040 : 0xff1e24)

    // Alternating wig-wag double-strobe red & blue emergency flash pattern (active ONLY during chase!)
    const t = cop.lightsPhase || sim.time
    const cyc = (t * 2.4) % 1 // 2.4 Hz full red/blue cycle
    const redPulse = cyc < 0.46 ? (cyc % 0.23 < 0.13 ? 1 : 0.18) : 0.08
    const bluePulse = cyc >= 0.5 ? ((cyc - 0.5) % 0.23 < 0.13 ? 1 : 0.18) : 0.08
    const whitePulse = (cyc > 0.44 && cyc < 0.52) || cyc > 0.94 ? 1 : 0.15

    redLensMat.color.setRGB(0.22 + 0.78 * redPulse, 0.03 + 0.08 * redPulse, 0.05 + 0.08 * redPulse)
    blueLensMat.color.setRGB(0.04 + 0.08 * bluePulse, 0.1 + 0.42 * bluePulse, 0.24 + 0.76 * bluePulse)
    strobeLensMat.color.setScalar(0.2 + 0.8 * whitePulse)

    const nightBoost = 0.65 + 0.65 * (1 - sim.climate.day)
    redHalo.material.opacity = redPulse * 0.95
    blueHalo.material.opacity = bluePulse * 0.95
    redLight.intensity = redPulse * 38 * nightBoost
    blueLight.intensity = bluePulse * 38 * nightBoost
    redSpill.material.opacity = redPulse * (0.2 + 0.22 * (1 - sim.climate.day))
    blueSpill.material.opacity = bluePulse * (0.2 + 0.22 * (1 - sim.climate.day))
    centerPod.visible = true
  }
}
