import * as T from './vendor/three.module.min.js'
import { shell, mesh, basic, texture, decal } from './vehicles.js'

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const TIRE_RADIUS = 0.355
const HUB_REST_Y = TIRE_RADIUS - 0.004

// High-resolution 1024x256 procedural livery texture for sleek Tokyo Keishicho or US Panda Interceptors.
function doorTexture(tokyo) {
  return texture(1024, 256, (c, w, h) => {
    if (tokyo) {
      c.fillStyle = '#f5f8fc'
      c.fillRect(0, 0, w, h * 0.54)
      c.fillStyle = '#0b0e14'
      c.fillRect(0, h * 0.54, w, h * 0.46)
      // Subtle metallic beltline pinstripe
      c.fillStyle = '#b9c4d4'
      c.fillRect(0, h * 0.53, w, 4)
      // Door seam lines
      c.strokeStyle = '#00000044'
      c.lineWidth = 3
      c.beginPath()
      c.moveTo(w * 0.5, 0)
      c.lineTo(w * 0.5, h)
      c.stroke()
      // Gold Asahisho police crest spanning split
      c.fillStyle = '#e8bf3c'
      c.beginPath()
      c.arc(215, h * 0.54, 48, 0, Math.PI * 2)
      c.fill()
      c.strokeStyle = '#6c4b0c'
      c.lineWidth = 5
      c.stroke()
      c.fillStyle = '#fff5cc'
      c.beginPath()
      c.arc(215, h * 0.54, 18, 0, Math.PI * 2)
      c.fill()
      c.fillStyle = '#0f141d'
      c.font = '900 72px Arial, sans-serif'
      c.textAlign = 'left'
      c.textBaseline = 'middle'
      c.fillText('警視庁', 295, h * 0.3)
      c.fillStyle = '#f3f7ff'
      c.font = '900 62px Arial, sans-serif'
      c.fillText('POLICE', 298, h * 0.77)
    } else {
      c.fillStyle = '#f6f9fd'
      c.fillRect(0, 0, w, h)
      c.fillStyle = '#0d111a'
      c.fillRect(0, h * 0.84, w, h * 0.16)
      c.fillStyle = '#1d3666'
      c.fillRect(0, h * 0.79, w, h * 0.05)
      // Door seam
      c.strokeStyle = '#00000033'
      c.lineWidth = 3
      c.beginPath()
      c.moveTo(w * 0.5, 0)
      c.lineTo(w * 0.5, h)
      c.stroke()
      // Shield badge
      c.fillStyle = '#122242'
      c.beginPath()
      c.arc(195, h * 0.43, 52, 0, Math.PI * 2)
      c.fill()
      c.strokeStyle = '#dfba45'
      c.lineWidth = 6
      c.stroke()
      c.fillStyle = '#f3d464'
      c.font = '900 42px Arial, sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText('★', 195, h * 0.45)
      c.fillStyle = '#0c111b'
      c.textAlign = 'left'
      c.font = '900 84px Arial, sans-serif'
      c.fillText('POLICE', 280, h * 0.42)
      c.fillStyle = '#24344d'
      c.font = 'italic 700 30px Arial, sans-serif'
      c.fillText('INTERCEPTOR UNIT', 286, h * 0.69)
    }
  })
}

function hoodTexture(tokyo) {
  return texture(512, 512, (c, w, h) => {
    c.fillStyle = tokyo ? '#f4f7fb' : '#0c0f16'
    c.fillRect(0, 0, w, h)
    if (tokyo) {
      c.fillStyle = '#0b0e14'
      c.fillRect(0, 0, w, 92)
    }
    // Subtle power-dome creases
    c.strokeStyle = tokyo ? '#d6dde8' : '#232836'
    c.lineWidth = 4
    c.strokeRect(w * 0.22, 30, w * 0.56, h - 60)
    c.fillStyle = '#e6bd3c'
    c.beginPath()
    c.arc(w / 2, h * 0.44, 52, 0, Math.PI * 2)
    c.fill()
    c.strokeStyle = '#ffffff'
    c.lineWidth = 5
    c.stroke()
    c.fillStyle = tokyo ? '#0e131b' : '#f4f8ff'
    c.font = '900 54px Arial, sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('POLICE', w / 2, h * 0.78)
  })
}

// Upgraded multi-unit 3D Police Interceptor Fleet (Free Roam only: patrolling units + active surround chasers).
export function createPoliceFleet(sim, scene, glow) {
  if (sim.race || !sim.policeFleet?.length) return () => {}
  const tokyo = sim.track.id === 'tokyo'

  // Shared high-gloss clearcoat materials & geometries across all 5 cruisers for crisp visuals & low draw cost.
  const whitePaint = new T.MeshPhysicalMaterial({
    color: 0xf4f7fc,
    metalness: 0.28,
    roughness: 0.19,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  })
  const blackPaint = new T.MeshPhysicalMaterial({
    color: 0x0d1017,
    metalness: 0.42,
    roughness: 0.2,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  })
  const glass = new T.MeshPhysicalMaterial({
    color: 0x050a14,
    metalness: 0.65,
    roughness: 0.06,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
  })
  const matteTrim = new T.MeshStandardMaterial({ color: 0x161922, metalness: 0.2, roughness: 0.72 })
  const chrome = new T.MeshStandardMaterial({ color: 0xbac3d1, metalness: 0.92, roughness: 0.18 })
  const gold = new T.MeshStandardMaterial({ color: 0xe6bf3e, metalness: 0.82, roughness: 0.24 })
  const caliperRed = new T.MeshStandardMaterial({ color: 0xc91c22, metalness: 0.35, roughness: 0.38 })
  const rubber = new T.MeshLambertMaterial({ color: 0x14151a })
  const drlMat = basic(0xebfbff)
  const doorMat = new T.MeshStandardMaterial({ map: doorTexture(tokyo), roughness: 0.22, metalness: 0.2 })
  const hoodMat = new T.MeshStandardMaterial({ map: hoodTexture(tokyo), roughness: 0.22, metalness: 0.24 })
  const plateMat = basic(0xffffff, decal(tokyo ? '警視庁 110' : 'POLICE 911', '#0b101b', '#f6fbff', 384, 112))
  const trunkMat = basic(
    0xffffff,
    decal('P O L I C E', tokyo ? '#f3f6fa' : '#0c1018', tokyo ? '#0f141e' : '#f4f8ff', 512, 96),
  )

  // Shared detailed wheel geometries (tire + metallic 5-spoke rim + brake rotor + caliper)
  const tireGeo = new T.CylinderGeometry(0.355, 0.355, 0.275, 24)
  const sidewallGeo = new T.TorusGeometry(0.245, 0.016, 8, 24)
  const hubGeo = new T.CylinderGeometry(0.08, 0.08, 0.285, 14)
  const spokeGeo = new T.BoxGeometry(0.036, 0.44, 0.032)
  const rotorGeo = new T.CylinderGeometry(0.185, 0.185, 0.03, 18)
  const caliperGeo = new T.BoxGeometry(0.06, 0.12, 0.07)
  const exhaustGeo = new T.CylinderGeometry(0.055, 0.055, 0.18, 16)
  const mirrorArmGeo = new T.BoxGeometry(0.14, 0.04, 0.06)
  const mirrorCapGeo = new T.BoxGeometry(0.18, 0.095, 0.11)
  const handleGeo = new T.BoxGeometry(0.035, 0.035, 0.16)

  // Pooled dynamic red/blue PointLights attached to the 2 nearest chasing units (keeps GPU light budget tight).
  const lightPool = Array.from({ length: 2 }, () => {
    const r = new T.PointLight(0xff1c2d, 0, 38, 1.5)
    const b = new T.PointLight(0x1680ff, 0, 38, 1.5)
    scene.add(r, b)
    return { r, b }
  })

  // Build one rich 3D Police Interceptor rig per patrolling/pursuing fleet unit.
  const rigs = sim.policeFleet.map((cop, idx) => {
    const group = new T.Group()
    const body = new T.Group()
    group.add(body)
    scene.add(group)

    // Sleek sculpted sports-sedan main hull (lower bumper, sculpted fenders, raised rear deck)
    const lowerHull = shell(body, tokyo ? whitePaint : blackPaint, [
      [-2.38, 0.72, 0.19, 0.56],
      [-2.18, 0.88, 0.16, 0.76],
      [-1.55, 0.96, 0.15, 0.87],
      [-0.85, 0.97, 0.15, 0.91],
      [0.85, 0.97, 0.15, 0.93],
      [1.72, 0.95, 0.17, 0.95],
      [2.24, 0.89, 0.21, 0.92],
      [2.38, 0.79, 0.25, 0.84],
    ])
    lowerHull.castShadow = true

    // Sculpted aerodynamic cabin greenhouse (tapered windshield + fastback C-pillar)
    const cabin = shell(body, glass, [
      [-1.12, 0.82, 0.84, 0.91],
      [-0.48, 0.78, 0.86, 1.38, 0.78],
      [0.58, 0.78, 0.86, 1.4, 0.8],
      [1.48, 0.81, 0.88, 0.96],
    ])
    cabin.castShadow = true

    // Crisp white roof panel + shark-fin antenna + unit number
    mesh(body, new T.BoxGeometry(1.36, 0.055, 1.24), whitePaint, 0, 1.395, 0.06)
    mesh(body, new T.ConeGeometry(0.04, 0.12, 4), blackPaint, 0, 1.46, 0.56).rotation.x = -0.35
    const roofTag = mesh(
      body,
      new T.PlaneGeometry(0.95, 0.36),
      basic(0xffffff, decal(tokyo ? '1 1 ' + idx : '9 1 ' + (idx + 1), '#f4f7fc', '#101520', 256, 112)),
      0,
      1.428,
      0.38,
    )
    roofTag.rotation.x = -Math.PI / 2

    // A-pillar / B-pillar / C-pillar structural posts + chrome window belt trim + side mirrors + door handles
    for (const s of [-1, 1]) {
      const door = mesh(body, new T.PlaneGeometry(2.04, 0.66), doorMat, s * 0.976, 0.56, 0.04)
      door.rotation.y = s > 0 ? Math.PI / 2 : -Math.PI / 2
      // Gloss black lower side rocker / splitter skirt (bottom flush with 0.15 m hull floor)
      mesh(body, new T.BoxGeometry(0.07, 0.13, 3.1), matteTrim, s * 0.955, 0.22, 0.02)
      // Chrome beltline accent strip
      mesh(body, new T.BoxGeometry(0.025, 0.024, 2.02), chrome, s * 0.978, 0.89, 0.04)
      // Side wing mirror + patrol spotlight pod on A-pillar
      mesh(body, mirrorArmGeo, blackPaint, s * 0.92, 0.95, -0.58)
      mesh(body, mirrorCapGeo, whitePaint, s * 1.03, 0.97, -0.56)
      mesh(body, new T.CylinderGeometry(0.055, 0.065, 0.11, 12), blackPaint, s * 0.87, 1.05, -0.77).rotation.x =
        Math.PI / 2
      mesh(body, new T.CircleGeometry(0.048, 12), drlMat, s * 0.87, 1.05, -0.83).rotation.y = Math.PI
      // Front & rear door handles
      mesh(body, handleGeo, chrome, s * 0.985, 0.77, -0.22)
      mesh(body, handleGeo, chrome, s * 0.985, 0.77, 0.56)
      // Twin chrome exhausts
      mesh(body, exhaustGeo, chrome, s * 0.54, 0.27, 2.34).rotation.x = Math.PI / 2
    }

    // Hood decal + front mesh grille + 3D gold badge + front chin splitter + steel police bullbar
    const hoodDecal = mesh(body, new T.PlaneGeometry(1.36, 1.06), hoodMat, 0, 0.898, -1.44)
    hoodDecal.rotation.x = -Math.PI / 2 + 0.085
    mesh(body, new T.BoxGeometry(1.18, 0.28, 0.06), matteTrim, 0, 0.56, -2.37)
    mesh(body, new T.BoxGeometry(1.22, 0.028, 0.07), chrome, 0, 0.7, -2.375)
    mesh(body, new T.BoxGeometry(1.76, 0.055, 0.22), matteTrim, 0, 0.21, -2.34)
    mesh(body, new T.CylinderGeometry(0.075, 0.075, 0.03, 14), gold, 0, 0.58, -2.405).rotation.x = Math.PI / 2
    // Heavy police push bumper
    mesh(body, new T.BoxGeometry(1.44, 0.08, 0.1), matteTrim, 0, 0.45, -2.47)
    mesh(body, new T.BoxGeometry(1.36, 0.065, 0.09), matteTrim, 0, 0.66, -2.45)
    for (const s of [-0.42, 0.42]) mesh(body, new T.BoxGeometry(0.075, 0.44, 0.15), matteTrim, s, 0.52, -2.43)

    // Rear ducktail lip spoiler, diffuser, trunk lettering & license plate
    const wing = mesh(body, new T.BoxGeometry(1.62, 0.05, 0.24), blackPaint, 0, 0.98, 2.16)
    wing.rotation.x = 0.14
    mesh(body, new T.BoxGeometry(1.66, 0.16, 0.1), matteTrim, 0, 0.26, 2.34)
    mesh(body, new T.PlaneGeometry(1.22, 0.19), trunkMat, 0, 0.86, 2.33)
    mesh(body, new T.PlaneGeometry(0.54, 0.15), plateMat, 0, 0.57, 2.37)

    // Recessed twin headlights + LED DRL + wrap-around LED tail light bars
    const headMat = basic(0xf0ffff)
    const tailMat = basic(0xcc1820)
    for (const s of [-1, 1]) {
      mesh(body, new T.BoxGeometry(0.46, 0.16, 0.05), matteTrim, s * 0.65, 0.64, -2.35)
      mesh(body, new T.BoxGeometry(0.4, 0.09, 0.04), headMat, s * 0.65, 0.65, -2.37)
      mesh(body, new T.BoxGeometry(0.42, 0.025, 0.04), drlMat, s * 0.65, 0.59, -2.375)
      mesh(body, new T.BoxGeometry(0.56, 0.15, 0.04), tailMat, s * 0.62, 0.72, 2.35)
    }
    mesh(body, new T.BoxGeometry(0.52, 0.032, 0.025), tailMat, 0, 0.94, 1.65) // CHMSL

    // Four detailed 5-spoke steering/spinning alloy wheels with brake rotors & calipers
    const wheels = []
    for (const end of [-1, 1]) {
      for (const s of [-1, 1]) {
        const hub = new T.Group()
        const spin = new T.Group()
        group.add(hub)
        hub.add(spin)
        hub.position.set(s * 0.87, HUB_REST_Y, end * 1.4)
        // Stationary brake caliper inside wheel
        mesh(hub, caliperGeo, caliperRed, s * 0.05, 0.06, end < 0 ? 0.11 : -0.11)
        const tire = mesh(spin, tireGeo, rubber)
        tire.rotation.z = Math.PI / 2
        tire.castShadow = true
        const rotor = mesh(spin, rotorGeo, chrome, s * 0.04, 0, 0)
        rotor.rotation.z = Math.PI / 2
        const rimRing = mesh(spin, sidewallGeo, chrome, s * 0.135, 0, 0)
        rimRing.rotation.y = Math.PI / 2
        const centerHub = mesh(spin, hubGeo, chrome)
        centerHub.rotation.z = Math.PI / 2
        for (let k = 0; k < 5; k++) {
          const sp = mesh(spin, spokeGeo, chrome, s * 0.132, 0, 0)
          sp.rotation.x = (k * Math.PI) / 5
        }
        wheels.push({ hub, spin, front: end < 0, side: s, restY: HUB_REST_Y })
      }
    }

    // --- SLEEK AERO RED/BLUE LIGHTBAR + GRILLE FLASHERS (DARK WHEN PATROLLING, BLAZING WHEN CHASING) ---
    const barGroup = new T.Group()
    barGroup.position.set(0, 1.46, -0.02)
    body.add(barGroup)
    for (const s of [-0.54, 0.54]) mesh(barGroup, new T.BoxGeometry(0.08, 0.08, 0.18), matteTrim, s, -0.02, 0)
    mesh(barGroup, new T.BoxGeometry(0.24, 0.1, 0.22), matteTrim, 0, 0.045, 0)

    const redLensMat = new T.MeshBasicMaterial({ color: 0x3b0b10 })
    const blueLensMat = new T.MeshBasicMaterial({ color: 0x0b1c3b })
    const whiteLensMat = new T.MeshBasicMaterial({ color: 0x2a2f38 })
    mesh(barGroup, new T.BoxGeometry(0.46, 0.105, 0.2), redLensMat, -0.35, 0.05, 0)
    mesh(barGroup, new T.BoxGeometry(0.46, 0.105, 0.2), blueLensMat, 0.35, 0.05, 0)
    mesh(barGroup, new T.BoxGeometry(0.15, 0.09, 0.215), whiteLensMat, 0, 0.05, 0)
    // Concealed front grille red/blue strobe pods + rear deck flashers
    mesh(body, new T.BoxGeometry(0.18, 0.055, 0.03), redLensMat, -0.26, 0.6, -2.41)
    mesh(body, new T.BoxGeometry(0.18, 0.055, 0.03), blueLensMat, 0.26, 0.6, -2.41)
    mesh(body, new T.BoxGeometry(0.22, 0.045, 0.03), redLensMat, -0.32, 1.16, 1.24)
    mesh(body, new T.BoxGeometry(0.22, 0.045, 0.03), blueLensMat, 0.32, 1.16, 1.24)

    const makeGlow = (hex, x, size) => {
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
    const redHalo = makeGlow(0xff1c2d, -0.36, 2.55)
    const blueHalo = makeGlow(0x1680ff, 0.36, 2.55)

    const makeSpill = (hex, x) => {
      const m = mesh(
        group,
        new T.PlaneGeometry(6.0, 8.2),
        new T.MeshBasicMaterial({
          map: glow,
          color: hex,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -2,
          blending: T.AdditiveBlending,
        }),
        x,
        0.055,
        0,
      )
      m.rotation.x = -Math.PI / 2
      return m
    }
    const redSpill = makeSpill(0xff182c, -1.7)
    const blueSpill = makeSpill(0x1678ff, 1.7)

    return {
      cop,
      group,
      body,
      wheels,
      tailMat,
      redLensMat,
      blueLensMat,
      whiteLensMat,
      redHalo,
      blueHalo,
      redSpill,
      blueSpill,
    }
  })

  const interp = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    grade: 0,
    bank: 0,
    slopeX: 0,
    slopeZ: 0,
    heave: 0,
    pitch: 0,
    roll: 0,
    wheels: Array.from({ length: 4 }, () => ({ height: 0, spin: 0, steer: 0, compression: 0, load: 0 })),
  }

  return (p, alpha = 1) => {
    // Reset pooled dynamic PointLights before assigning to the 2 nearest visible chasing cruisers.
    for (let k = 0; k < lightPool.length; k++) {
      lightPool[k].r.intensity = 0
      lightPool[k].b.intensity = 0
    }
    const activeChasers = []
    const nightBoost = 0.68 + 0.7 * (1 - sim.climate.day)

    for (let i = 0; i < rigs.length; i++) {
      const rig = rigs[i]
      const cop = rig.cop
      if (cop.hidden) {
        rig.group.visible = false
        cop.visible = false
        continue
      }
      if (sim.policePoseAt) {
        sim.policePoseAt(cop, alpha, interp)
      } else {
        sim.carPoseAt(cop, alpha, interp)
        interp.grade = cop.grade || 0
        interp.bank = cop.bank || 0
        interp.slopeX = cop.slopeX || 0
        interp.slopeZ = cop.slopeZ || 0
        interp.heave = cop.suspension?.heave || 0
        interp.pitch = cop.suspension?.pitch || 0
        interp.roll = cop.suspension?.roll || 0
        if (cop.suspension?.wheels) {
          for (let wIdx = 0; wIdx < 4; wIdx++) {
            const sw = cop.suspension.wheels[wIdx],
              ow = interp.wheels[wIdx]
            ow.height = sw.height
            ow.spin = sw.spin
            ow.steer = sw.steer
            ow.compression = sw.compression
            ow.load = sw.load
          }
        }
      }
      const distSq = (interp.x - p.x) ** 2 + (interp.z - p.z) ** 2
      const visible = distSq < 250 * 250
      cop.visible = visible
      rig.group.visible = visible
      if (!visible) continue

      // cop.y / grade / bank already contain the exact road surface elevation & slope from locatePolice().
      // Apply directly without re-running roadPose (prevents double wave height & double grade/bank).
      const roadY = interp.y || 0
      const roadGrade = interp.grade || 0
      const roadBank = interp.bank || 0
      rig.group.position.set(interp.x, roadY, interp.z)
      rig.group.rotation.set(Math.atan(roadGrade), -interp.yaw, roadBank, 'YXZ')

      // Mirror the exact interpolated ground pose into cop.surface so contact shadows stay flush on asphalt.
      const surf = (cop.surface ??= {})
      surf.x = interp.x
      surf.y = roadY
      surf.z = interp.z
      surf.yaw = interp.yaw
      surf.grade = roadGrade
      surf.bank = roadBank
      surf.slopeX = interp.slopeX || 0
      surf.slopeZ = interp.slopeZ || 0

      // Move all 4 wheel hubs vertically with real suspension travel so tires stay strictly on the asphalt.
      let minWheelH = Infinity
      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const w = interp.wheels[wIdx],
          wr = rig.wheels[wIdx]
        const wh = clamp(w.height || 0, -0.09, 0.085)
        if (wh < minWheelH) minWheelH = wh
        wr.hub.position.y = wr.restY + wh
        wr.spin.rotation.x = w.spin || 0
        const camber = wr.side * clamp((w.compression || 0) * 0.35, -0.075, 0.075)
        wr.hub.rotation.set(0, wr.front ? -(w.steer || 0) : 0, camber, 'YXZ')
      }

      // Apply realistic body heave/pitch/roll clamped against ground clipping and lifting off wheel arches.
      const pitch = clamp(interp.pitch || 0, -0.048, 0.048)
      const roll = clamp(interp.roll || 0, -0.068, 0.068)
      const minHeave = Math.max(
        -0.075,
        0.015 + Math.abs(roll) * 0.96 + Math.abs(pitch) * 1.55 - 0.15,
        0.015 + Math.abs(pitch) * 2.34 - 0.18,
      )
      const maxHeave = Math.min(0.065, minWheelH + 0.095)
      const heave = clamp(interp.heave || 0, minHeave, Math.max(minHeave, maxHeave))
      rig.body.position.y = heave
      rig.body.rotation.set(pitch, 0, roll)
      rig.tailMat.color.setHex(cop.braking ? 0xff6238 : 0xcc1820)

      if (cop.chasing) {
        const t = cop.lightsPhase || sim.time
        const cyc = (t * 2.4) % 1
        const redPulse = cyc < 0.46 ? (cyc % 0.23 < 0.13 ? 1 : 0.18) : 0.08
        const bluePulse = cyc >= 0.5 ? ((cyc - 0.5) % 0.23 < 0.13 ? 1 : 0.18) : 0.08
        const whitePulse = (cyc > 0.44 && cyc < 0.52) || cyc > 0.94 ? 1 : 0.15

        rig.redLensMat.color.setRGB(0.22 + 0.78 * redPulse, 0.03 + 0.08 * redPulse, 0.05 + 0.08 * redPulse)
        rig.blueLensMat.color.setRGB(0.04 + 0.08 * bluePulse, 0.1 + 0.42 * bluePulse, 0.24 + 0.76 * bluePulse)
        rig.whiteLensMat.color.setScalar(0.2 + 0.8 * whitePulse)
        rig.redHalo.material.opacity = redPulse * 0.96
        rig.blueHalo.material.opacity = bluePulse * 0.96
        rig.redSpill.material.opacity = redPulse * (0.2 + 0.24 * (1 - sim.climate.day))
        rig.blueSpill.material.opacity = bluePulse * (0.2 + 0.24 * (1 - sim.climate.day))
        activeChasers.push({ distSq, x: interp.x, y: roadY, z: interp.z, yaw: interp.yaw, redPulse, bluePulse })
      } else {
        // Calm patrolling unit: roof lightbar dark/unlit, zero flashes or spills!
        rig.redLensMat.color.setHex(0x3b0b10)
        rig.blueLensMat.color.setHex(0x0b1c3b)
        rig.whiteLensMat.color.setHex(0x2a2f38)
        rig.redHalo.material.opacity = 0
        rig.blueHalo.material.opacity = 0
        rig.redSpill.material.opacity = 0
        rig.blueSpill.material.opacity = 0
      }
    }

    // Bind dynamic PointLights to the 2 closest chasing units for realistic wet-street reflections!
    activeChasers.sort((a, b) => a.distSq - b.distSq)
    for (let k = 0; k < Math.min(lightPool.length, activeChasers.length); k++) {
      const ch = activeChasers[k],
        lp = lightPool[k]
      const cx = Math.cos(ch.yaw),
        cz = Math.sin(ch.yaw)
      lp.r.position.set(ch.x - 0.5 * cx, ch.y + 1.85, ch.z - 0.5 * cz)
      lp.b.position.set(ch.x + 0.5 * cx, ch.y + 1.85, ch.z + 0.5 * cz)
      lp.r.intensity = ch.redPulse * 42 * nightBoost
      lp.b.intensity = ch.bluePulse * 42 * nightBoost
    }
  }
}
