import { atmosphere } from './atmosphere.js'
import { landscape } from './landscape.js'
import { boulevard, district } from './district.js'
import { pavement } from './optics.js'
import { drapeRoad } from './roadmesh.js'
import { elevation, groundInstance } from './elevation.js'
import * as T from './vendor/three.module.min.js'
import { texture, mesh, basic, decal } from './vehicles.js'
import { random, angle } from './simulation.js'
const { sin, cos, PI } = Math
function repeat(t, x = 1, y = 1) {
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.repeat.set(x, y)
  t.anisotropy = 4
  return t
}
function facade(rand, night, miami) {
  return repeat(
    texture(512, 512, (c, w, h) => {
      const wall = night ? '#0a1224' : miami ? '#ffc192' : '#7d94ab'
      c.fillStyle = wall
      c.fillRect(0, 0, w, h)
      for (let y = 0; y < h; y += 64) {
        c.fillStyle = '#0003'
        c.fillRect(0, y, w, 5)
        c.fillStyle = night ? '#23304c' : '#ffdfb7'
        c.fillRect(0, y + 1, w, 2)
        for (let x = 0; x < w; x += 32) {
          const lit = rand() > 0.61
          c.fillStyle = night
            ? lit
              ? ['#9ccaff', '#ffd7a9', '#e1feff', '#5270ab'][Math.floor(rand() * 4)]
              : '#132443'
            : '#37516c'
          c.fillRect(x + 3, y + 10, 27, 37)
          c.fillStyle = '#080e22aa'
          c.fillRect(x + 14, y + 10, 2, 37)
          c.fillStyle = '#06152f44'
          c.fillRect(x + 3, y + 11, 27, rand() * 30)
          c.fillStyle = '#030611aa'
          c.fillRect(x + 3, y + 28, 27, 1)
        }
      }
    }),
  )
}
function signs(rand) {
  const texts = [
    '銀座四丁目',
    '東京駅',
    '丸の内',
    '日本橋',
    '高速C1',
    '有楽町',
    '珈琲店',
    '地下鉄',
    '日比谷',
    '新橋駅',
    'ホテル',
    '神田駅',
    'ラーメン',
    '東京湾',
    'デパート',
    '夜の東京',
  ]
  return texture(1024, 1024, (c) => {
    texts.forEach((s, i) => {
      let x = (i % 8) * 128,
        y = Math.floor(i / 8) * 512
      c.fillStyle = [
        '#e12547',
        '#1361cf',
        '#ecf7ff',
        '#dc076b',
        '#fec233',
        '#2b2e72',
        '#0c9ed9',
        '#e33612',
      ][i % 8]
      c.fillRect(x, y, 128, 512)
      c.strokeStyle = '#ffffff99'
      c.lineWidth = 4
      c.strokeRect(x + 7, y + 7, 114, 498)
      c.fillStyle = [2, 4].includes(i % 8) ? '#ed1848' : 'white'
      c.font = '900 94px sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      Array.from(s).forEach((a, j) =>
        c.fillText(a, x + 64, y + 256 + (j - (s.length - 1) / 2) * 111, 111),
      )
    })
  })
}
function concrete() {
  const rand = random(512)
  return texture(512, 128, (c) => {
    const grad = c.createLinearGradient(0, 0, 0, 128)
    for (const [stop, color] of [
      [0, '#515561'],
      [0.15, '#e4e2df'],
      [0.7, '#b4b4b1'],
      [1, '#52535b'],
    ])
      grad.addColorStop(stop, color)
    c.fillStyle = grad
    c.fillRect(0, 0, 512, 128)
    for (let i = 0; i < 17000; i++) {
      c.fillStyle = rand() < 0.5 ? '#14172215' : '#ffffff28'
      c.fillRect(rand() * 512, rand() * 128, rand() * 3, rand() * 2)
    }
    for (let i = 0; i < 44; i++) {
      c.fillStyle = '#1b1c252b'
      c.fillRect(rand() * 512, 45 + rand() * 56, rand() * 98, rand() * 2)
    }
    for (let x = 0; x < 512; x += 256) {
      c.fillStyle = '#21253088'
      c.fillRect(x, 0, 2, 128)
      for (const u of [x + 19, x + 237])
        for (const y of [33, 97]) {
          c.fillStyle = '#21232e80'
          c.beginPath()
          c.arc(u, y, 2.5, 0, 2 * PI)
          c.fill()
        }
    }
  })
}
function spectators() {
  const rand = random(86)
  return texture(2048, 256, (c) => {
    const circle = (x, y, r, color) => {
      c.fillStyle = color
      c.beginPath()
      c.arc(x, y, r, 0, PI * 2)
      c.fill()
    }
    c.fillStyle = '#131826'
    c.fillRect(0, 0, 2048, 256)
    for (let row = 0; row < 4; row++) {
      for (let i = 0; i < 72; i++) {
        if (rand() < 0.08 || i === 34 || i === 35) continue
        const x = i * 28.5 + rand() * 8,
          y = 62 * row + 14 + rand() * 19
        const shirt = ['#e9e5de', '#bc3a28', '#433e51', '#1e283b', '#292c30', '#c98d3f', '#2b4564'][
          Math.floor(rand() * 7)
        ]
        const skin = ['#bc8364', '#724438', '#c58a73'][Math.floor(rand() * 3)]
        circle(x, y + 29, 15, shirt)
        c.fillRect(x - 15, y + 28, 30, 44)
        circle(x, y + 4, 9, skin)
        circle(x, y - 2, 9, rand() < 0.29 ? shirt : '#30272b')
        if (rand() < 0.19) {
          c.strokeStyle = skin
          c.lineWidth = 5
          c.beginPath()
          c.moveTo(x + 10, y + 27)
          c.lineTo(x + 17, y + 12)
          c.lineTo(x + 13, y - 14)
          c.stroke()
        }
      }
      c.fillStyle = '#0b10245c'
      c.fillRect(0, row * 62 + 43, 2048, 34)
    }
    c.fillStyle = '#4e5461'
    c.fillRect(0, 224, 2048, 4)
    for (let x = 0; x < 2048; x += 156) c.fillRect(x, 224, 6, 32)
  })
}
class Batch {
  constructor(scene, city) {
    this.city = city
    this.scene = scene
    this.groups = new Map()
    this.temp = new T.Object3D()
  }
  add(key, geometry, material, color, x, y, z, w, h, d, yaw = 0, rx = 0, rz = 0) {
    if (!this.groups.has(key)) this.groups.set(key, { geo: geometry(), mat: material(), items: [] })
    const m = this.temp
    m.position.set(x, y, z)
    m.scale.set(w, h, d)
    m.rotation.set(rx, yaw, rz, 'YXZ')
    m.updateMatrix()
    if (this.city && this.groups.get(key).geo.type !== 'BoxGeometry') {
      const pos = this.city.world(x, z)
      m.matrix.setPosition(pos.x, y + elevation(pos.x, pos.z), pos.z)
    } else if (!this.city) groundInstance(m.matrix, true, y < 0.25)
    this.groups.get(key).items.push([m.matrix.clone(), new T.Color(color)])
  }
  flush() {
    for (const { geo, mat, items } of this.groups.values()) {
      if (this.city && geo.type === 'BoxGeometry') {
        boulevard(this.scene, this.city, items, mat)
        geo.dispose()
        continue
      }
      const obj = new T.InstancedMesh(geo, mat, items.length)
      obj.castShadow = mat.isMeshLambertMaterial || mat.alphaTest > 0
      obj.receiveShadow = mat.isMeshLambertMaterial
      items.forEach(([m, c], i) => {
        obj.setMatrixAt(i, m)
        obj.setColorAt(i, c)
      })
      this.scene.add(obj)
    }
  }
}
export function environment(scene, sim, glow) {
  const { race, track } = sim,
    { night, id } = track,
    miami = id === 'coast',
    rand = random(868)
  const fog = night ? (race ? 0x292454 : 0x142e57) : miami ? 0xffad87 : 0xcbdffa
  scene.background = new T.Color(fog)
  scene.fog = new T.FogExp2(fog, night ? (race ? 0.0029 : 0.0048) : miami ? 0.0022 : 0.00112)
  const loadMap = (path) => {
    const t = new T.TextureLoader().load(
      (['trees', 'miami', 'pits'].includes(path) ? 'assets/' : 'art/') + path + '.webp',
    )
    t.colorSpace = T.SRGBColorSpace
    t.anisotropy = 4
    return t
  }
  let panorama
  if (id === 'alpine' || sim.city) {
    const t = loadMap('alps')
    t.wrapS = T.MirroredRepeatWrapping
    t.repeat.x = 4
    panorama = mesh(
      scene,
      new T.CylinderGeometry(890, 890, 615, 128, 1, true),
      new T.MeshBasicMaterial({ map: t, side: T.BackSide, fog: false, depthWrite: false }),
      0,
      212,
      0,
    )
    panorama.renderOrder = -8
  }
  const sky = atmosphere(scene, sim, rand)
  const hemi = new T.HemisphereLight(
    night ? 0xa8ccff : 0xfff8ee,
    night ? 0x565394 : 0x958089,
    night ? 1.45 : 1.97,
  )
  scene.add(hemi)
  const sun = new T.DirectionalLight(night ? 0xbcdfff : miami ? 0xffbc73 : 0xffedda, night ? 1.72 : 2.05)
  sun.position.set(20, night ? 24 : 35, -40)
  scene.add(sun)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  Object.assign(sun.shadow.camera, { left: -32, right: 32, bottom: -32, top: 32, near: 0.5, far: 175 })
  sun.shadow.normalBias = 0.018
  sun.shadow.bias = -0.00018
  scene.add(sun.target)
  const rim = new T.DirectionalLight(night ? 0xff448e : 0xb6dcff, night ? 1.06 : 0.58)
  rim.position.set(-28, 6, 15)
  scene.add(rim)
  const batch = new Batch(scene, sim.city)
  let animateCity
  const boxGeo = () => new T.BoxGeometry(),
    lit = () => new T.MeshLambertMaterial(),
    unlit = () => basic(0xffffff)
  const box = (color, x, y, z, w, h, d, yaw = 0, bright = false, rz = 0) =>
    batch.add(bright ? 'lit' : 'box', boxGeo, bright ? unlit : lit, color, x, y, z, w, h, d, yaw, 0, rz)
  const roadMat = pavement(night, race)
  const roadTex = roadMat.map
  function ground(w, d, color, x = 0, z = 0, y = -0.055) {
    const plane = mesh(
      scene,
      new T.PlaneGeometry(
        w,
        d,
        color === roadMat ? Math.ceil(w / 2.5) : race ? 192 : 1,
        color === roadMat ? Math.ceil(d / 2.5) : race ? 208 : 1,
      ),
      typeof color === 'number' ? new T.MeshLambertMaterial({ color }) : color,
      x,
      y,
      z,
    )
    if (color === roadMat && sim.city) {
      const points = plane.geometry.attributes.position
      for (let i = 0; i < points.count; i++) {
        const lx = points.getX(i),
          lz = -points.getY(i)
        const p = sim.city.world(lx, lz)
        const moatCut =
          !miami &&
          lx > -2 * sim.stepX + 10.6 &&
          lx < -10.6 &&
          lz > -2 * sim.stepZ + 10.6 &&
          lz < -10.6
            ? -2.6
            : 0
        points.setXYZ(i, p.x, -p.z, elevation(p.x, p.z) + moatCut)
      }
    } else if (race) {
      // Concentrate the grass mesh around both circuits and keep a distant skirt.
      const { position, uv } = plane.geometry.attributes
      for (let i = 0; i < position.count; i++) {
        const u = uv.getX(i),
          v = uv.getY(i)
        const x = u === 0 || u === 1 ? (u - 0.5) * w : 190 + (u - 0.5) * 768
        const z = v === 0 || v === 1 ? (0.5 - v) * d : (0.5 - v) * 832
        position.setXYZ(i, x, -z, elevation(x, z, true))
        uv.setXY(i, 0.5 + x / w, 0.5 - z / d)
      }
    }
    if (race || color === roadMat) plane.geometry.computeVertexNormals()
    plane.rotation.x = -PI / 2
    plane.receiveShadow = true
  }
  const seaLight = { value: new T.Vector3() }
  const type = miami ? 'palm' : race ? 'pine' : 'cherry'
  const leafMap = loadMap('trees')
  const [from, to] = type === 'palm' ? [0.375, 0.675] : type === 'pine' ? [0.681, 1] : [0, 0.372]
  leafMap.offset.x = from
  leafMap.repeat.x = to - from
  const wind = { value: 0 },
    player = { value: new T.Vector2() }
  const makeFoliageMat = (map) => {
    const mat = new T.MeshBasicMaterial({ map, side: T.DoubleSide, alphaTest: 0.46 })
    mat.onBeforeCompile = (s) => {
      s.uniforms.wind = wind
      s.uniforms.car = player
      s.vertexShader =
        'uniform float wind; uniform vec2 car;\n' +
        s.vertexShader
          .replace(
            '#include <begin_vertex>',
            `
   vec3 transformed = vec3(position);
   vec2 loc=instanceMatrix[3].xz;
   transformed.x+=pow(uv.y,2.)*sin(wind*2.+loc.y+uv.y)*(.019+.061*(1.-smoothstep(0.,18.,distance(car,loc))));
  `,
          )
          .replace(
            '#include <project_vertex>',
            `
       vec4 center=modelViewMatrix*instanceMatrix*vec4(0.,0.,0.,1.);
       vec4 mvPosition=center;
       mvPosition.xyz+=vec3(transformed.x*length(instanceMatrix[0].xyz),0.,0.)+mat3(modelViewMatrix)*instanceMatrix[1].xyz*transformed.y;
       gl_Position=projectionMatrix*mvPosition;
      `,
          )
    }
    return mat
  }
  const foliage = makeFoliageMat(leafMap)
  const extraFoliage = []
  let ginkgoMat = null,
    pineMat = null
  if (!race && !miami) {
    const gTex = new T.TextureLoader().load('assets/tokyo-ginkgo.webp')
    gTex.colorSpace = T.SRGBColorSpace
    gTex.anisotropy = 4
    ginkgoMat = makeFoliageMat(gTex)
    const pTex = loadMap('trees')
    pTex.offset.x = 0.681
    pTex.repeat.x = 0.318
    pineMat = makeFoliageMat(pTex)
    extraFoliage.push(ginkgoMat, pineMat)
  }
  function tree(x, z, h, species = 'default', baseY = 0) {
    if (sim.city) {
      const q = sim.city.world(x, z)
      if (!sim.city.clearForTree(q.x, q.z)) return
    }
    const useGinkgo = species === 'ginkgo' && ginkgoMat
    const usePine = species === 'pine' && pineMat
    const key = useGinkgo ? 'treeGinkgo' : usePine ? 'treePine' : 'tree'
    const mat = useGinkgo ? ginkgoMat : usePine ? pineMat : foliage
    const aspect = useGinkgo ? 0.84 : usePine ? 0.66 : miami ? 0.76 : race ? 0.61 : 0.87
    const col = useGinkgo
      ? night
        ? 0xd6b876
        : 0xffe8a8
      : usePine
        ? night
          ? 0x7a9688
          : 0xc2d8c2
        : night
          ? 0xc09abc
          : 0xffeed8
    batch.add(key, () => new T.PlaneGeometry(1, 1, 1, 5), () => mat, col, x, baseY + h * 0.492, z, h * aspect, h, 1, 0)
  }
  const windows = miami ? repeat(loadMap('miami')) : facade(rand, night, miami)
  function tower(x, z, w, h, d) {
    const shade = 0.48 + rand() * 0.48
    const color = new T.Color().setRGB(shade, shade, shade)
    const rep = Math.max(1, Math.round(h / 30))
    batch.add(
      'facade' + rep,
      boxGeo,
      () => {
        const t = windows.clone()
        t.repeat.set(1, rep)
        t.needsUpdate = true
        return basic(0xffffff, t)
      },
      color,
      x,
      h * 0.5,
      z,
      w,
      h,
      d,
    )
    box(0x253042, x, h + 0.14, z, w + 0.28, 0.3, d + 0.28)
    if (h > 65) box(0xff284a, x, h + 1, z, 0.26, 1.6, 0.26, 0, true)
  }
  function halo(x, y, z, color, size, yaw) {
    batch.add(
      'halo',
      () => new T.PlaneGeometry(),
      () =>
        new T.MeshBasicMaterial({
          map: glow,
          blending: T.AdditiveBlending,
          transparent: true,
          depthWrite: false,
          side: T.DoubleSide,
        }),
      color,
      x,
      y,
      z,
      size,
      size,
      1,
      yaw,
    )
  }
  function lamp(x, z, a) {
    const u = cos(a),
      v = -sin(a),
      h = race ? 9 : 7
    box(0x414756, x, h / 2, z, 0.13, h, 0.13)
    box(0x34384b, x + u * 1.2, h, z + v * 1.2, 2.55, 0.12, 0.14, a)
    box(0xe0f7ff, x + u * 2.3, h - 0.11, z + v * 2.3, 1.37, 0.14, 0.53, a, true)
    halo(x + u * 2.3, h - 0.21, z + v * 2.3, 0x82caff, 5, a)
  }
  if (!race) {
    const { X, Z, stepX: sx, stepZ: sz } = sim
    roadTex.repeat.set((X + 10) / 5, (Z + 10) / 5)
    ground(X * 2 + 20, Z * 2 + 20, roadMat, 0, 0, 0)
    const makeWater = (deepDay = 'vec3(.009,.19,.23)', skyDay = 'vec3(.13,.39,.58)') => {
      const water = new T.MeshBasicMaterial({ color: 0x325775 })
      water.onBeforeCompile = (s) => {
        s.uniforms.t = wind
        s.uniforms.seaLight = seaLight
        s.vertexShader =
          'varying vec3 seaPos;\n' +
          s.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\n seaPos=(modelMatrix*vec4(position,1.)).xyz;',
          )
        s.fragmentShader =
          'uniform float t; uniform vec3 seaLight; varying vec3 seaPos;\n' +
          s.fragmentShader.replace(
            '#include <opaque_fragment>',
            `
        vec2 q=seaPos.xz;
        float dist=length(q-cameraPosition.xz);
        float wave=sin(q.x*1.8+sin(q.y*.83+t*.75)*1.55+t)*.45+sin(q.y*3.6+sin(q.x*2.+t))*.25+sin(q.x*4.+q.y*4.+t)*.15;
        float daylight=seaLight.x, dusk=seaLight.y;
        vec3 viewDir=normalize(cameraPosition-seaPos);
        float ripples=wave*exp(-dist*.018);
        float fresnel=pow(1.-clamp(viewDir.y+ripples*.13,0.,1.),5.);
        vec3 deep=mix(vec3(.002,.006,.024),${deepDay},daylight);
        vec3 sky=mix(vec3(.013,.021,.07),${skyDay},daylight);
        sky=mix(sky,vec3(.48,.245,.23),dusk);
        outgoingLight=mix(deep,sky,fresnel*.86)*(.89+.52*ripples);
        float glint=pow(max(0.,dot(viewDir,normalize(vec3(-1.,.12,.47)))),32.);
        outgoingLight+=vec3(1.,.44,.16)*glint*dusk*(.37+1.1*max(0.,ripples));
        outgoingLight*=1.-seaLight.z*.43;
        #include <opaque_fragment>
       `,
          )
      }
      return water
    }
    const loadTokyoAsset = (name, rx = 1, ry = 1) => {
      const t = new T.TextureLoader().load('assets/' + name + '.webp')
      t.colorSpace = T.SRGBColorSpace
      t.wrapS = t.wrapT = T.RepeatWrapping
      t.repeat.set(rx, ry)
      t.anisotropy = 4
      return t
    }
    let stoneMat, concreteMat, tileMat, brickMat, roofMat, facadeMat, paverMat
    const texBox = (key, mat, color, x, y, z, w, h, d, yaw = 0, rz = 0) =>
      batch.add(key, boxGeo, () => mat, color, x, y, z, w, h, d, yaw, 0, rz)
    if (miami) {
      ground(2900, 2900, makeWater(), 0, 0, -1)
    } else {
      // Central Tokyo architectural PBR/Lambert photo materials (lit naturally by 24h day/night sky,
      // metric UV tileSize in meters so bricks/stones/tiles/pavers never stretch across long walls)
      const makeTokyoMat = (file, tileSize) => {
        const mat = new T.MeshLambertMaterial({ map: loadTokyoAsset(file, 1, 1) })
        mat.userData.tileSize = tileSize
        return mat
      }
      stoneMat = makeTokyoMat('tokyo-stone', 4.2)
      concreteMat = makeTokyoMat('tokyo-concrete', 5.5)
      tileMat = makeTokyoMat('tokyo-tile', 2.6)
      brickMat = makeTokyoMat('tokyo-brick', 2.4)
      roofMat = makeTokyoMat('tokyo-roof', 3.8)
      facadeMat = makeTokyoMat('tokyo-facade', 5.0)
      paverMat = makeTokyoMat('tokyo-paver', 4.5)

      // Base ground under west/north/core urban grid (strictly west of X + 14 so Sumida water & Bay Tunnel stay unobstructed)
      ground(1280, 1900, 0x171d29, -242, -60, -2.35)
      const tokyoWater = makeWater('vec3(.012,.095,.145)', 'vec3(.11,.31,.49)')
      // Sumida River & Tokyo Bay waterfront (East of Central Tokyo, carved cleanly only under the submerged tunnel trough)
      const bayGeo = new T.PlaneGeometry(1650, 2400, 160, 200)
      const bp = bayGeo.attributes.position
      for (let k = 0; k < bp.count; k++) {
        const wx = X + 838 + bp.getX(k),
          wz = 120 - bp.getY(k)
        let wy = -1.65
        if (sim.city.bypass(wx, wz)) {
          const hit = sim.city.nearest(wx, wz)
          if (Math.abs(hit.offset) < 19 && hit.s > 775 && hit.y < -0.2) {
            wy = Math.min(wy, hit.y - 2.8)
          }
        }
        bp.setZ(k, wy + 1.65)
      }
      bayGeo.computeVertexNormals()
      const bayMesh = mesh(scene, bayGeo, tokyoWater, X + 838, -1.65, 120)
      bayMesh.rotation.x = -PI / 2
      // Southeast Tokyo Bay extension
      ground(920, 960, tokyoWater, 260, Z + 506, -1.65)
      // Sotobori Outer Moat canal along the northwest edge
      ground(48, 250, tokyoWater, -X - 42, -264, -1.35)
      // Imperial Palace Inner Moat (Uchibori): curved plane matching city.world() inside the recessed moat cut
      const moatGeo = new T.PlaneGeometry(236, 236, 36, 36)
      const mp = moatGeo.attributes.position
      for (let k = 0; k < mp.count; k++) {
        const lx = -128 + mp.getX(k),
          lz = -128 - mp.getY(k)
        const w = sim.city.world(lx, lz)
        mp.setXYZ(k, w.x, -w.z, elevation(w.x, w.z) - 0.78)
      }
      moatGeo.computeVertexNormals()
      const moatMesh = mesh(scene, moatGeo, tokyoWater, 0, 0, 0)
      moatMesh.rotation.x = -PI / 2

      // Imperial Palace (Kokyo) stone moat embankments, ishigaki citadel ramparts, Edo yagura watchtowers & Nijubashi Bridge
      // 1. Outer moat stone retaining walls along Uchibori-dori (3.6 m thick so the 2.5 m road-cut skirt is 100% concealed)
      for (let s = 0; s < 8; s++) {
        const seg = -244 + (s + 0.5) * 29.0
        texBox('tkStone', stoneMat, 0xd8dce0, seg, -0.6, -12.1, 29.1, 3.2, 3.6)
        texBox('tkStone', stoneMat, 0xd8dce0, seg, -0.6, -243.9, 29.1, 3.2, 3.6)
        texBox('tkStone', stoneMat, 0xd8dce0, -12.1, -0.65, seg, 3.6, 3.1, 29.1)
        texBox('tkStone', stoneMat, 0xd8dce0, -243.9, -0.65, seg, 3.6, 3.1, 29.1)
        // Low Edo stone parapet & iron rail bordering Uchibori-dori moat
        box(0x525a68, seg, 1.15, -10.5, 29.0, 0.14, 0.16)
        box(0x525a68, seg, 1.15, -245.5, 29.0, 0.14, 0.16)
        box(0x525a68, -10.5, 1.15, seg, 0.16, 0.14, 29.0)
        box(0x525a68, -245.5, 1.15, seg, 0.16, 0.14, 29.0)
      }
      // 2. Inner Imperial Citadel sloped ishigaki stone ramparts rising out of the moat water
      for (let s = 0; s < 6; s++) {
        const seg = -212 + (s + 0.5) * 28.0
        texBox('tkStone', stoneMat, 0xe4e2dc, seg, 1.4, -44, 28.1, 6.8, 4.2)
        texBox('tkStone', stoneMat, 0xe4e2dc, seg, 1.4, -212, 28.1, 6.8, 4.2)
        texBox('tkStone', stoneMat, 0xe4e2dc, -44, 1.38, seg, 4.2, 6.76, 28.1)
        texBox('tkStone', stoneMat, 0xe4e2dc, -212, 1.38, seg, 4.2, 6.76, 28.1)
      }
      // Lush landscaped Edo Palace citadel plateau seated cleanly inside the ishigaki stone rim (zero Z-fighting)
      box(0x2d4a34, -128, 4.45, -128, 160, 0.5, 160)
      // Central Imperial Palace Kyuden courtyard & traditional dark-tiled Edo roof silhouette
      texBox('tkPaver', paverMat, 0xd8d6ce, -128, 4.82, -128, 56, 0.24, 42)
      box(0xeae6dc, -128, 8.0, -128, 42, 6.2, 22)
      texBox('tkRoof', roofMat, 0x9aa4ae, -128, 11.9, -128, 48, 2.2, 28)
      texBox('tkRoof', roofMat, 0x828e98, -128, 13.6, -128, 34, 1.4, 18)
      // 4 Traditional Edo Castle corner yagura watchtowers (Tatsumi, Sakuradamon, Fujimi, Kitahanebashi)
      for (const [yx, yz] of [
        [-48, -48],
        [-208, -48],
        [-48, -208],
        [-208, -208],
      ]) {
        texBox('tkStone', stoneMat, 0xe6e4de, yx, 3.6, yz, 17, 7.6, 17)
        box(0xf2efe8, yx, 9.6, yz, 12.5, 5.2, 12.5)
        texBox('tkRoof', roofMat, 0x929da8, yx, 12.7, yz, 15.8, 1.4, 15.8)
        box(0xf2efe8, yx, 15.0, yz, 8.6, 3.6, 8.6)
        texBox('tkRoof', roofMat, 0x84909c, yx, 17.5, yz, 11.8, 1.7, 11.8)
        box(0xffdf9a, yx, 9.4, yz, 12.7, 0.5, 3.2, 0, true)
      }
      // Nijubashi Double-Arch Stone Bridge & Seimon Edo Gatehouse spanning the east moat facing Hibiya-dori
      texBox('tkStone', stoneMat, 0xe2dfd8, -27.5, 0.65, -128, 33, 1.8, 11.5)
      for (const side of [-1, 1]) {
        texBox('tkStone', stoneMat, 0xd8d5ce, -27.5, 2.0, -128 + side * 5.2, 33, 1.1, 0.85)
        for (const lx of [-38, -27.5, -17]) {
          box(0x28303b, lx, 3.0, -128 + side * 5.2, 0.4, 1.6, 0.4)
          box(0xffe0a0, lx, 3.9, -128 + side * 5.2, 0.55, 0.55, 0.55, 0, true)
        }
      }
      // Seimon Imperial Gatehouse welcoming Nijubashi into the citadel rampart
      box(0x1f1916, -42.4, 3.1, -128, 2.6, 4.8, 8.2)
      box(0xf0ece4, -44.2, 7.4, -128, 7.6, 3.8, 16.5)
      texBox('tkRoof', roofMat, 0x86929e, -44.2, 10.1, -128, 10.4, 1.9, 19.5)
      box(0xffe09c, -40.25, 7.4, -128, 0.22, 0.75, 11.2, 0, true)
      // Imperial Palace pine, sakura & golden ginkgo groves inside the castle grounds
      for (let p = 0; p < 52; p++) {
        const px = -202 + rand() * 148
        const pz = -202 + rand() * 148
        if (Math.abs(px + 128) < 30 && Math.abs(pz + 128) < 22) continue
        const sp = p % 5 === 0 ? 'default' : p % 4 === 0 ? 'ginkgo' : 'pine'
        tree(px, pz, 8 + rand() * 6, sp, 4.7)
      }
    }
    const block = loadMap(miami ? 'miami' : 'block')
    const neon = signs(rand)
    for (let i = -3; i < 3; i++)
      for (let j = -3; j < 3; j++) {
        const x = sx * i,
          z = sz * j
        // Skip building generation inside the 4 Imperial Palace blocks (-2..-1, -2..-1) on Tokyo
        if (!miami && i >= -2 && i <= -1 && j >= -2 && j <= -1) continue
        // Hibiya Park in block (-1, 0): lush civic park, stone perimeter, paved plazas, pond, sakura & ginkgo groves
        if (!miami && i === -1 && j === 0) {
          texBox('tkPaver', paverMat, 0xd4d0c8, x + sx / 2, 0.08, z + sz / 2, sx - 20, 0.2, sz - 20)
          box(0x2b4832, x + sx / 2, 0.22, z + sz / 2, sx - 32, 0.16, sz - 32)
          // Crosswalk park promenades
          texBox('tkPaver', paverMat, 0xdcd8d0, x + sx / 2, 0.28, z + sz / 2, 8.5, 0.14, sz - 26)
          texBox('tkPaver', paverMat, 0xdcd8d0, x + sx / 2, 0.28, z + sz / 2, sx - 26, 0.14, 8.5)
          // Central Hibiya fountain basin & warm illuminated jet
          texBox('tkStone', stoneMat, 0xdad8d2, x + sx / 2, 0.55, z + sz / 2, 18, 0.75, 18)
          box(0x1b4560, x + sx / 2, 0.78, z + sz / 2, 15.2, 0.38, 15.2)
          box(0xd8f0ff, x + sx / 2, 2.2, z + sz / 2, 1.4, 3.2, 1.4, 0, true)
          halo(x + sx / 2, 3.6, z + sz / 2, 0xffe4aa, 6, 0)
          // Low stone park borders along perimeter
          for (const side of [-1, 1]) {
            texBox('tkStone', stoneMat, 0xd0cec8, x + sx / 2, 0.55, z + sz / 2 + side * (sz / 2 - 11.5), sx - 24, 0.9, 1.1)
            texBox('tkStone', stoneMat, 0xd0cec8, x + sx / 2 + side * (sx / 2 - 11.5), 0.55, z + sz / 2, 1.1, 0.9, sz - 24)
          }
          for (let t = 0; t < 24; t++) {
            const tx = x + 20 + rand() * (sx - 40)
            const tz = z + 20 + rand() * (sz - 40)
            if (Math.hypot(tx - (x + sx / 2), tz - (z + sz / 2)) < 14) continue
            tree(tx, tz, 7 + rand() * 5, t % 2 ? 'ginkgo' : 'default', 0.25)
          }
          continue
        }
        // Sidewalk base: textured Tokyo pavers with yellow Japanese tactile paving corners on Tokyo
        if (miami) {
          box(0xceae95, x + sx / 2, 0.065, z + sz / 2, sx - 20, 0.19, sz - 20)
        } else {
          texBox('tkPaver', paverMat, 0xc8ccd4, x + sx / 2, 0.065, z + sz / 2, sx - 20, 0.19, sz - 20)
          // Yellow Japanese tactile paving warning strips along crosswalk corners
          for (const cx of [x + 11.2, x + sx - 11.2])
            for (const cz of [z + 11.2, z + sz - 11.2]) {
              box(0xd8b236, cx, 0.168, cz, 4.2, 0.025, 0.85)
              box(0xd8b236, cx, 0.168, cz, 0.85, 0.025, 4.2)
            }
        }
        // Tokyo Station Marunouchi Red-Brick landmark on west face of block (0, -1), backed by Marunouchi skyscrapers
        if (!miami && i === 0 && j === -1) {
          // Historic red-brick station wing facing Hibiya-dori / Imperial Palace
          texBox('tkBrick', brickMat, 0xe8d0c8, x + 24, 9.2, z + sz / 2, 20, 18.2, sz - 30)
          // White granite horizontal trim courses & arched window glow
          for (const ty of [5.4, 11.2, 17.6])
            box(0xede9e0, x + 24, ty, z + sz / 2, 20.5, 0.55, sz - 29.4)
          for (let wz = z + 24; wz <= z + sz - 24; wz += 8.5) {
            box(0xffe2a8, x + 13.85, 8.2, wz, 0.25, 3.2, 2.4, 0, true)
            box(0xffe2a8, x + 13.85, 14.2, wz, 0.25, 2.6, 2.2, 0, true)
          }
          // Twin iconic north & south octagonal slate-roofed domes
          for (const dz of [z + 24, z + sz - 24]) {
            texBox('tkBrick', brickMat, 0xead4cc, x + 24, 12.5, dz, 22, 24.8, 22)
            texBox('tkRoof', roofMat, 0x8d9aa8, x + 24, 26.8, dz, 23.2, 4.8, 23.2)
            texBox('tkRoof', roofMat, 0x798694, x + 24, 30.8, dz, 14.5, 3.6, 14.5)
            box(0xffe6b0, x + 24, 25.0, dz, 23.4, 0.6, 4.2, 0, true)
          }
          // Central Marunouchi pediment gable
          texBox('tkBrick', brickMat, 0xecd8d0, x + 24, 15.5, z + sz / 2, 22, 12, 22)
          texBox('tkRoof', roofMat, 0x8a97a6, x + 24, 22.8, z + sz / 2, 23.4, 3.2, 24)
          // Modern Marunouchi skyscrapers on the east side of block (0, -1), strictly east of the lx = 64 Shinkansen viaduct corridor (keeps block solid for LOS)
          for (let b = 0; b < 4; b++) {
            const cx = x + 93,
              cz = z + 22 + b * 27,
              h = 56 + rand() * 58
            tower(cx, cz, 36, h, 23.5)
            // Architectural ceramic-clad lower Marunouchi podium
            texBox('tkFacade', facadeMat, 0xcad3de, cx, 7.2, cz, 36.8, 14.4, 24.1)
          }
          continue
        }
        const nx = miami ? 4 : 5,
          nz = miami ? 7 : 5,
          w = (sx - 27) / nx,
          d = (sz - 27) / nz
        for (let a = 0; a < nx; a++)
          for (let b = 0; b < nz; b++) {
            if (a > 0 && b > 0 && a < nx - 1 && b < nz - 1) continue
            // Keep column a = 2 on i = 0 open above y = 6.5 m for the JR Yamanote & Shinkansen rail viaduct at lx = 64
            if (!miami && i === 0 && a === 2) continue
            const cx = x + 13.5 + w * (a + 0.5),
              cz = z + 13.5 + d * (b + 0.5)
            // Ginza Wako Clock Tower landmark at the NW corner of block (1, 0) (Ginza 4-chome crossing)
            if (!miami && i === 1 && j === 0 && a === 0 && b === 0) {
              texBox('tkFacade', facadeMat, 0xe4dfd4, cx, 14.5, cz, w - 0.3, 29, d - 0.3)
              // Illuminated Art Deco limestone-framed Wako windows on all stories
              for (let wy = 7.5; wy <= 24; wy += 5.2) {
                box(0xffe8b8, cx, wy, cz, w + 0.02, 2.2, d - 4.2, 0, true)
                box(0xffe8b8, cx, wy, cz, w - 4.2, 2.2, d + 0.02, 0, true)
              }
              box(0xebe6dc, cx, 32.5, cz, 9.5, 7.5, 9.5)
              box(0xfff1c8, cx, 33.2, cz, 9.8, 3.4, 3.4, 0, true)
              box(0xfff1c8, cx, 33.2, cz, 3.4, 3.4, 9.8, 0, true)
              texBox('tkRoof', roofMat, 0x7e8a96, cx, 37.2, cz, 10.6, 2.2, 10.6)
              continue
            }
            const h = miami ? 21 + rand() ** 2 * 53 : 24 + rand() ** 2 * 78
            tower(cx, cz, w - 0.3, h, d - 0.3)
            if (!miami && (a + b + i + j) % 3 === 0) {
              // Architectural ceramic-clad corporate podium trim above storefronts (never blank windowless full towers)
              texBox('tkFacade', facadeMat, 0xcad3df, cx, 22.2, cz, w + 0.14, 3.4, d + 0.14)
            }
            batch.add(
              'shop',
              boxGeo,
              () => basic(0xffffff, block),
              miami ? 0xffdec9 : 0xa6b9dc,
              cx,
              10.41,
              cz,
              w + 0.01,
              20.6,
              d + 0.01,
            )
            const color = miami
              ? 0xfff1d5
              : [0x269bff, 0xff2767, 0xffd068, 0xff843e][Math.floor(rand() * 4)]
            box(color, cx, 4, cz, w + 0.09, 0.28, d + 0.09, 0, true)
            if (miami) continue
            for (let s of [-1, 1]) {
              const side = a === (s === 1 ? nx - 1 : 0),
                front = b === (s === 1 ? nz - 1 : 0)
              if (!side && !front) continue
              const u = cx + (side ? s * (w / 2 + 1.13) : w * 0.33),
                v = cz + (side ? d * 0.33 : s * (d / 2 + 1.13))
              const n = Math.floor(rand() * 16),
                size = 6 + rand() * 7,
                yaw = side ? 0 : PI / 2
              batch.add(
                'sign' + n,
                () => {
                  const geo = new T.PlaneGeometry(),
                    uv = geo.attributes.uv
                  for (let i = 0; i < uv.count; i++)
                    uv.setXY(i, ((n % 8) + uv.getX(i)) / 8, (1 - Math.floor(n / 8) + uv.getY(i)) / 2)
                  return geo
                },
                () => new T.MeshBasicMaterial({ map: neon, side: T.DoubleSide }),
                0xffffff,
                u,
                5 + size * 0.5,
                v,
                2.25,
                size,
                1,
                yaw,
              )
              halo(u, 5 + size * 0.5, v + 0.06, n % 2 ? 0x08417f : 0x841131, size, yaw)
            }
          }
      }

    // Central Tokyo Driveable Core City Underpasses (Chiyoda, Yaesu, Kasumigaseki, Showa-dori)
    // Strictly mid-block (>= 36 m clear of intersections) and side walls strictly outside +-10.1 m!
    if (!miami && sim.city.underpasses.length) {
      for (const u of sim.city.underpasses) {
        const len = u.max - u.min
        const segs = 4
        const segLen = len / segs
        for (let k = 0; k < segs; k++) {
          const mid = u.min + (k + 0.5) * segLen
          const isZ = u.axis === 'z'
          const cx = isZ ? u.line : mid
          const cz = isZ ? mid : u.line
          // Ceramic tiled side walls (outside +-10.1 m road collision width)
          for (const side of [-1, 1]) {
            const wx = isZ ? cx + side * 10.2 : cx
            const wz = isZ ? cz : cz + side * 10.2
            texBox('tkTile', tileMat, 0xd4d8de, wx, 2.75, wz, isZ ? 0.85 : segLen + 0.2, 5.5, isZ ? segLen + 0.2 : 0.85)
            // Amber safety beacon line along tunnel wall
            box(0xef9438, isZ ? cx + side * 9.72 : cx, 1.35, isZ ? cz : cz + side * 9.72, isZ ? 0.14 : segLen, 0.14, isZ ? segLen : 0.14, 0, true)
            // Bright tunnel ceiling LED strip
            box(0xfff4d8, isZ ? cx + side * 4.5 : cx, 5.26, isZ ? cz : cz + side * 4.5, isZ ? 0.34 : segLen * 0.65, 0.12, isZ ? segLen * 0.65 : 0.34, 0, true)
          }
          // Concrete overhead box tunnel deck (y = 5.65 m, leaves 5.35 m clear height!)
          texBox('tkConcrete', concreteMat, 0xc8ced6, cx, 5.85, cz, isZ ? 21.4 : segLen + 0.3, 0.9, isZ ? segLen + 0.3 : 21.4)
        }
        // Concrete portal arch headers & proud exterior bilingual tunnel plaques coplanar with the exact warped concrete face
        const plaqueMat = basic(0xffffff, decal(u.name.toUpperCase(), '#0b4e3c', '#f4fff7', 512, 96))
        const isZ = u.axis === 'z'
        for (const endPos of [u.min, u.max]) {
          const px = isZ ? u.line : endPos
          const pz = isZ ? endPos : u.line
          texBox('tkConcrete', concreteMat, 0xd8dce2, px, 6.2, pz, isZ ? 22.4 : 1.3, 1.75, isZ ? 1.3 : 22.4)
          // Match the exact left-to-right chord of the boulevard() concrete header face so the sign sits strictly 0.18 m proud
          const sOut = endPos === u.min ? -1 : 1
          const cL = isZ
            ? sim.city.world(u.line - 11.2 * sOut, endPos + 0.65 * sOut)
            : sim.city.world(endPos + 0.65 * sOut, u.line + 11.2 * sOut)
          const cR = isZ
            ? sim.city.world(u.line + 11.2 * sOut, endPos + 0.65 * sOut)
            : sim.city.world(endPos + 0.65 * sOut, u.line - 11.2 * sOut)
          const dx = cR.x - cL.x,
            dz = cR.z - cL.z,
            len = Math.hypot(dx, dz) || 1
          const ux = dx / len,
            uz = dz / len
          const nx = -uz,
            nz = ux
          const mx = 0.5 * (cL.x + cR.x) + nx * 0.18
          const mz = 0.5 * (cL.z + cR.z) + nz * 0.18
          const my = 0.5 * (elevation(cL.x, cL.z) + elevation(cR.x, cR.z))
          const sign = mesh(scene, new T.PlaneGeometry(10.5, 1.55), plaqueMat, mx, 6.2 + my, mz)
          sign.rotation.y = Math.atan2(-uz, ux)
        }
      }

      // 8 Tokyo Metro Subway Entrances recessed cleanly onto sidewalk aprons (strictly clear of roads, buildings & park walls)
      const metroStations = [
        [0, -2 * sz, 1, 1, 'M', '#e60012', 'OTEMACHI · 大手町'],
        [0, -sz, 1, 1, 'M', '#e60012', 'TOKYO · 東京駅'],
        [0, 0, 1, 1, 'H', '#b5b5ac', 'HIBIYA · 日比谷'],
        [sx, 0, 1, 1, 'G', '#f39700', 'GINZA · 銀座'],
        [sx, -sz, 1, -1, 'G', '#f39700', 'NIHONBASHI · 日本橋'],
        [-sx, sz, 1, 1, 'C', '#00a650', 'KASUMIGASEKI · 霞ヶ関'],
        [-2 * sx, -sz, -1, 1, 'Z', '#8f76d6', 'HANZOMON · 半蔵門'],
        [sx, -2 * sz, 1, -1, 'G', '#f39700', 'KANDA · 神田'],
      ]
      const metroZones = []
      for (const [ix, iz, sxDir, szDir, code, hex, label] of metroStations) {
        const mx = ix + sxDir * 11.7
        const mz = iz + szDir * 22.0
        metroZones.push([mx, mz])
        // Recessed tiled subway stairwell surround (2.4 m x 7.0 m strictly on sidewalk apron)
        texBox('tkTile', tileMat, 0xd8dce2, mx, 0.72, mz, 2.4, 1.25, 7.0)
        box(0x101824, mx, 0.35, mz, 1.8, 0.4, 5.8)
        // Translucent sloped steel-and-glass canopy roof
        box(0x283446, mx, 2.75, mz, 2.6, 0.16, 7.2)
        for (const px of [-1.1, 1.1])
          for (const pz of [-3.3, 3.3]) box(0x3a4658, mx + px, 1.45, mz + pz, 0.14, 2.5, 0.14)
        // Roof-mounted support posts & street-facing canopy sign aligned strictly parallel to the avenue
        box(0x141b26, mx, 2.35, mz - szDir * 4.1, 0.48, 4.5, 0.48)
        box(parseInt(hex.slice(1), 16), mx, 4.1, mz - szDir * 4.1, 0.85, 0.85, 0.85, 0, true)
        for (const pz of [-1.8, 1.8]) box(0x2e3a4c, mx, 3.05, mz + pz, 0.12, 0.55, 0.12)
        const mPose = sim.city.pose(mx, mz, 0)
        const mGrp = new T.Group()
        mGrp.position.set(mPose.x, 3.38 + elevation(mPose.x, mPose.z), mPose.z)
        mGrp.rotation.y = -mPose.yaw + (sxDir > 0 ? -PI / 2 : PI / 2)
        scene.add(mGrp)
        const mMat = basic(0xffffff, decal(code + '  ' + label, '#0e1726', '#f2f7ff', 512, 100))
        mesh(mGrp, new T.BoxGeometry(5.2, 0.92, 0.16), new T.MeshLambertMaterial({ color: 0x16202e }), 0, 0, 0)
        mesh(mGrp, new T.PlaneGeometry(5.1, 0.86), mMat, 0, 0, 0.1)
        const mBack = mesh(mGrp, new T.PlaneGeometry(5.1, 0.86), mMat, 0, 0, -0.1)
        mBack.rotation.y = PI
      }
      sim.city._metroZones = metroZones
    }
    for (let i = -3; i <= 3; i++) {
      for (let axis = 0; axis < 2; axis++) {
        const pos = (u, v) => (axis ? [v, i * sz + u] : [i * sx + u, v])
        const stripe = (u, v, w, d, col = 0xe8e4dc) => {
          const [x, z] = pos(u, v)
          box(col, x, 0.015, z, axis ? d : w, 0.018, axis ? w : d)
        }
        const step = axis ? sx : sz
        for (let j = -3; j < 3; j++) {
          // Skip closed Imperial Palace interior street segments on Tokyo
          if (!miami && i === -1 && (j === -2 || j === -1)) continue
          const mid = (j + 0.5) * step
          for (const s of [-1, 1]) {
            stripe(0, mid + s * (step / 2 - 10.4), 19.8, 0.14, 0x34343c)
            // Japanese white stop line (tomare bar) ahead of zebra crosswalk
            if (!miami) stripe(-4.6 * s, mid + s * (step / 2 - 15.2), 8.2, 0.42, 0xf2f0e8)
            stripe(s * 0.115, mid, 0.104, step - 25, 0xffb22a)
            stripe(9 * s, mid, 0.165, step - 20)
            for (let k = -step / 2 + 18; k < step / 2 - 16; k += 9) stripe(4.5 * s, mid + k, 0.152, 4)
            for (let k = -8; k < 9; k += 1.04) stripe(k, mid + s * (step / 2 - 12), 0.57, 3.13)
            if (!axis && !miami && s === 1) {
              const z = mid - step / 2 + 17
              box(0x263646, 0 + i * sx, 6.92, z, 21, 0.117, 0.16)
              for (const x of [-6, 5]) {
                box(0x151b22, i * sx + x, 6.4, z, 1.38, 0.58, 0.32)
                for (const dx of [-0.4, 0, 0.4])
                  box(
                    dx === -0.4 ? 0x4affb4 : 0x422232,
                    i * sx + x + dx,
                    6.4,
                    z + 0.177,
                    0.256,
                    0.25,
                    0.094,
                    0,
                    true,
                  )
                halo(i * sx + x - 0.4, 6.4, z + 0.32, 0x14ff96, 1.32, 0)
              }
            }
            const ang = (axis ? -PI / 2 : 0) + (s > 0 ? PI : 0)
            const metroZones = sim.city._metroZones || []
            for (let k = 20; k < step - 12; k += 33) {
              const [lx, lz] = pos(10.35 * s, mid - step / 2 + k)
              // Keep lamps/trees strictly clear of core city underpasses, Imperial Palace moat parapet, rail bridge abutments, and metro entrances
              const inUnderpass = !miami && sim.city.nearUnderpass(lx, lz, 14, 12)
              const onPalaceMoat = !miami && sim.city.isPalace(lx, lz, 9.2)
              const nearRailAbutment =
                !miami &&
                ((axis === 1 && Math.abs(lx - 64) < 7) ||
                  (axis === 0 && Math.abs(lx) < 15 && (Math.abs(lz + 292) < 7 || Math.abs(lz - 190) < 7)))
              const nearMetro =
                !miami && metroZones.some(([mx, mz]) => Math.abs(lx - mx) < 4.5 && Math.abs(lz - mz) < 9.5)
              if (!inUnderpass && !onPalaceMoat && !nearRailAbutment && !nearMetro) lamp(lx, lz, ang)
              const [tx, tz] = pos(12 * s, mid - step / 2 + Math.min(k + 9, step - 16))
              const treeBlocked =
                !miami &&
                (sim.city.nearUnderpass(tx, tz, 15, 14) ||
                  sim.city.isPalace(tx, tz, 8.8) ||
                  (axis === 1 && Math.abs(tx - 64) < 8) ||
                  (axis === 0 && Math.abs(tx) < 16 && (Math.abs(tz + 292) < 8 || Math.abs(tz - 190) < 8)) ||
                  metroZones.some(([mx, mz]) => Math.abs(tx - mx) < 5.5 && Math.abs(tz - mz) < 12.5))
              if (treeBlocked) continue
              const nearPalace = !miami && tx > -272 && tx < 16 && tz > -272 && tz < 16
              const sp = miami ? 'default' : nearPalace ? 'default' : (i + j + k) % 3 === 0 ? 'default' : 'ginkgo'
              tree(tx, tz, miami ? 11 + rand() * 5 : 6.5 + rand() * 3.2, sp)
            }
            if (s === Math.sign(i) && Math.abs(i) === 3) {
              // Support the outer line of palms with a continuous sea wall.
              if (miami) {
                const [x, z] = pos(12.3 * s, mid)
                const entry = !axis && [-2, -1, 0, 1].includes(j)
                const trim = entry ? 12 : 0
                const shift = entry ? (j === -2 || j === 0 ? -6 : 6) : 0
                box(0xbcb3a2, x, -0.76, z + shift, axis ? step : 5, 1.55, axis ? 5 : step - trim)
              } else {
                // Stone waterfront seawall / Sotobori embankment on Tokyo outer perimeter
                const [x, z] = pos(12.2 * s, mid)
                const entry = !axis && [-2, -1, 0, 1].includes(j)
                const trim = entry ? 12 : 0
                const shift = entry ? (j === -2 || j === 0 ? -6 : 6) : 0
                texBox('tkStone', stoneMat, 0xc8ccd2, x, -0.82, z + shift, axis ? step : 4.2, 1.75, axis ? 4.2 : step - trim)
              }
              // Keep both entrances to each outer road open.
              if (!axis && Math.abs(i) === 3 && [-2, -1, 0, 1].includes(j)) {
                const shift = j === -2 || j === 0 ? -5.1 : 5.1
                box(0x949bad, s * (X + 10.1), 0.4, mid + shift, 0.4, 0.82, step - 10.2)
                continue
              }
              const [x, z] = pos(10.1 * s, mid)
              box(0x949bad, x, 0.26, z, axis ? step : 0.4, 0.56, axis ? 0.4 : step)
              for (const h of [0.63, 1.03])
                box(0x454956, x, h, z, axis ? step : 0.1, 0.08, axis ? 0.1 : step)
              for (let d = 0; d < step; d += 5) {
                const [u, v] = pos(10.1 * s, step * j + d)
                box(0x58606c, u, 0.75, v, 0.1, 0.65, 0.1)
              }
            }
          }
        }
      }
    }
    // Iconic Japanese blue overhead avenue gantries (real steel posts + crossbeam + back-to-back non-mirrored plaques aligned to road tangent)
    if (!miami) {
      const roadSigns = [
        [0, 34, 0, 'HIBIYA-DORI · 日比谷通り'],
        [0, -148, 0, 'UCHIBORI-DORI · 内堀通り'],
        [sx, 40, 0, 'CHUO-DORI · 中央通り'],
        [2 * sx, -24, 0, 'SHOWA-DORI · 昭和通り'],
        [-2 * sx, 20, 0, 'UCHIBORI-DORI · 半蔵門'],
        [96, 0, PI / 2, 'HARUMI-DORI · 晴海通り'],
      ]
      const signBackMat = new T.MeshLambertMaterial({ color: 0x202b38 })
      for (const [lx, lz, heading, label] of roadSigns) {
        const pose = sim.city.pose(lx, lz, heading)
        const gy = elevation(pose.x, pose.z)
        const gGrp = new T.Group()
        gGrp.position.set(pose.x, gy, pose.z)
        gGrp.rotation.y = -pose.yaw
        scene.add(gGrp)
        // Twin steel gantry columns on the outer sidewalk curbs (+-10.3 m) + overhead crossbeam
        for (const side of [-1, 1]) {
          mesh(gGrp, new T.BoxGeometry(0.28, 7.6, 0.28), signBackMat, side * 10.3, 3.8, 0)
        }
        mesh(gGrp, new T.BoxGeometry(20.9, 0.24, 0.24), signBackMat, 0, 7.55, 0)
        mesh(gGrp, new T.BoxGeometry(8.7, 1.5, 0.16), signBackMat, 0, 6.9, 0)
        const sMat = basic(0xffffff, decal(label, '#10498e', '#f5fbff', 768, 128))
        mesh(gGrp, new T.PlaneGeometry(8.6, 1.42), sMat, 0, 6.9, 0.1)
        const sRear = mesh(gGrp, new T.PlaneGeometry(8.6, 1.42), sMat, 0, 6.9, -0.1)
        sRear.rotation.y = PI
      }
    }
    for (let i = 0; i < 85; i++) {
      let side = i % 4,
        x = side < 2 ? (i % 2 ? 1 : -1) * (X + 50 + rand() * 60) : (rand() - 0.5) * 2 * X,
        z = side < 2 ? (rand() - 0.5) * 2 * Z : (side === 2 ? 1 : -1) * (Z + 50 + rand() * 60)
      if (x > X - 18 || Math.abs(z) < Z + 75) continue
      // Keep Tokyo's southeast bay & Shiba Tokyo Tower clearing open
      if (!miami && z > Z && x > -120) continue
      tower(x, z, 36, 45 + rand() * 138, 36)
    }
  } else {
    const road = sim.road
    const turf = texture(512, 512, (c) => {
      c.fillStyle = '#738943'
      c.fillRect(0, 0, 512, 512)
      for (let j = 0; j < 170000; j++) {
        c.fillStyle = rand() > 0.5 ? '#ccd58161' : '#29382268'
        c.fillRect(rand() * 512, rand() * 512, 1, rand() * 5)
      }
    })
    ground(2800, 2800, night ? 0x1a2639 : new T.MeshLambertMaterial({ map: repeat(turf, 260, 260) }))
    const railMap = concrete()
    const geo = new T.BufferGeometry(),
      line = [],
      vs = [],
      uv = []
    for (let i = 0; i <= road.points.length; i++) {
      const s = i * road.ds
      for (const sign of [-1, 1]) {
        const p = road.at(s, 9 * sign),
          curb = road.at(s, sign * 9.34),
          rail = road.at(s, sign * 14)
        vs.push(p.x, 0, p.z)
        uv.push(sign === 1 ? 1 : 0, s / 18)
        // Rubber builds up along both wheel paths, moving to the apex in bends.
        const bend = angle(road.at(s + 21).yaw - road.at(s - 21).yaw)
        const approach = angle(road.at(s + 80).yaw - road.at(s + 37).yaw)
        line.push(
          sign * 9 - 5.3 * Math.tanh(bend * 1.6) + 2.1 * Math.tanh(approach),
          Math.min(1, Math.abs(bend) + Math.abs(approach) * 0.5),
        )
        if (i === road.points.length) continue
        const yaw = -p.yaw
        box(i % 2 ? 0xffffff : 0xed2631, curb.x, 0.005, curb.z, 0.75, 0.072, 4.1, yaw)
        box(0xdadcdf, p.x, 0.014, p.z, 0.19, 0.027, 4.24, yaw)
        batch.add(
          'concrete',
          boxGeo,
          () => new T.MeshLambertMaterial({ map: railMap }),
          night ? 0x757995 : 0xe0ded9,
          rail.x,
          0.57,
          rail.z,
          0.47,
          1.26,
          4.8,
          yaw,
        )
        box(i % 10 < 5 ? 0xe02e39 : 0xeff7ff, rail.x, 1.19, rail.z, 0.52, 0.27, 4.8, yaw, true)
        if (i % 2 === 0) {
          const b = road.at(s, sign * 14.23)
          box(0x323946, b.x, 2.12, b.z, 0.105, 4.2, 0.105, yaw)
          for (const h of [1.55, 2.56, 3.72, 4.15]) box(0x525b65, b.x, h, b.z, 0.04, 0.04, 7.75, yaw)
        }
        if (i % 10 === 0) lamp(rail.x, rail.z, yaw + (sign > 0 ? PI : 0))
        if (i % 3 === 0) {
          const a = road.at(s, sign * (24 + rand() * 46))
          if (Math.abs(road.nearest(a.x, a.z).offset) > 19 && !(s < 150 || s > road.length - 110))
            tree(a.x, a.z, 8 + rand() * 16)
        }
      }
    }
    geo.setAttribute('position', new T.Float32BufferAttribute(vs, 3))
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
    geo.setAttribute('wheelPath', new T.Float32BufferAttribute(line, 2))
    drapeRoad(geo, true)
    roadTex.repeat.set(1.8, 1.8)
    roadMat.side = T.DoubleSide
    mesh(scene, geo, roadMat).receiveShadow = true
    let lastSign = -160
    for (let s = 0; s < road.length; s += 8) {
      const bend = angle(road.at(s + 18).yaw - road.at(s - 18).yaw)
      if (Math.abs(bend) < 0.48 || s - lastSign < 145) continue
      lastSign = s
      for (const d of [100, 50, 0]) {
        const q = road.at(s - d, bend > 0 ? -13.65 : 13.65)
        const text = d ? String(d) : bend > 0 ? '❯❯❯' : '❮❮❮'
        const mat = basic(
          0xffffff,
          decal(text, d ? '#fafafa' : '#ff4323', d ? '#111111' : '#ffffff', 256, 126),
        )
        mesh(scene, new T.BoxGeometry(3.08, 1.43, 0.12), mat, q.x, 2.018, q.z).rotation.y = -q.yaw
      }
    }
    for (let i = 0; i < 36; i++)
      for (let j = 0; j < 2; j++)
        box((i + j) % 2 ? 0xffffff : 0x121212, i * 0.5 - 8.75, 0.018, j * 0.5, 0.5, 0.025, 0.5)
    for (let i = 0; i < 6; i++) {
      const p = road.at(-5 - i * 8, i % 2 ? 2.35 : -2.35)
      box(0xffffff, p.x, 0.018, p.z - 2.85, 3, 0.02, 0.13, -p.yaw)
      for (let side of [-1, 1]) box(0xffffff, p.x + side * 1.48, 0.018, p.z - 2, 0.11, 0.02, 1.8, -p.yaw)
    }
    for (let s of [0, road.length * 0.36, road.length * 0.73]) {
      const p = road.at(s)
      for (const side of [-1, 1]) {
        const q = road.at(s, side * 12)
        box(0x222a36, q.x, 4, q.z, 0.75, 8, 0.73, -p.yaw)
      }
      const banner = mesh(
        scene,
        new T.BoxGeometry(25, 2.85, 0.45),
        basic(
          0xffffff,
          decal(
            s ? '///   REDLINE   ///' : 'REDLINE     •     GRAND PRIX',
            '#0b1020',
            '#c0ff23',
            1024,
            120,
          ),
        ),
        p.x,
        7.7,
        p.z,
      )
      banner.rotation.y = -p.yaw
      if (!s) {
        box(0x0e121a, 0, 5.79, 0, 4.34, 1.09, 0.32)
        for (let n = -2; n <= 2; n++) {
          const light = mesh(
            scene,
            new T.SphereGeometry(0.26, 18, 12),
            basic(0xe81208),
            n * 0.81,
            5.8,
            0.16,
          )
          light.scale.z = 0.38
          light.onBeforeRender = () =>
            light.material.color.set(sim.countdown ? 0xff0e02 : sim.time < 2 ? 0x28ff40 : 0x17191c)
        }
      }
    }
    const pitTexture = loadMap('pits')
    for (let i = 0; i < 8; i++) {
      const a = road.at(-70 + i * 23, -27)
      batch.add(
        'pits',
        boxGeo,
        () => basic(0xffffff, pitTexture),
        night ? 0x919dce : 0xe9eeff,
        a.x,
        4.4,
        a.z,
        15,
        8.8,
        23.1,
        -a.yaw,
      )
      box(0xadb1bc, a.x, 9, a.z, 18, 0.36, 23.5, -a.yaw)
      for (let k = 0; k < 4; k++) {
        const b = road.at(-70 + i * 23 + k * 5.75 - 8.6, -18.85)
        box(0xd6f6ff, b.x, 8.67, b.z, 0.48, 0.08, 4.85, -b.yaw, true)
        if (night) halo(b.x, 8.62, b.z, 0x428acb, 5, -b.yaw + PI / 2)
      }
    }
    // Raked grandstand, cantilevered roof and spectators on the start straight.
    const crowd = spectators()
    for (let i = 0; i < 6; i++) {
      const s = -57 + 29 * i,
        a = road.at(s, 34)
      box(0x222838, a.x, 1.14, a.z, 16, 2.28, 29, -a.yaw)
      box(0x363947, a.x, 11.65, a.z, 21, 0.44, 29.2, -a.yaw)
      for (let row = 0; row < 4; row++) {
        const b = road.at(s, 26 + row * 3.6)
        batch.add(
          'crowd',
          boxGeo,
          () => basic(0xffffff, crowd),
          night ? 0x727fa2 : 0xd6cfbf,
          b.x,
          2.8 + 1.66 * row,
          b.z,
          3.7,
          2.13,
          29,
          -a.yaw,
        )
      }
      for (let k = -2; k <= 2; k++) {
        const b = road.at(s + 5.7 * k, 39)
        box(0x767f88, b.x, 6, b.z, 0.24, 11.8, 0.24, -a.yaw)
        const d = road.at(s + 5.7 * k, 24)
        box(0xe2fbff, d.x, 11.36, d.z, 0.55, 0.115, 4.95, -a.yaw, true)
      }
    }
    for (let i = 0; i < 220; i++) {
      const a = rand() * PI * 2,
        r = 415 + rand() * 177
      const x = 186 + r * cos(a),
        z = r * sin(a)
      if (night) tower(x, z, 25 + rand() * 38, 53 + rand() * 187, 34)
    }
    if (night) {
      const wheel = new T.Group()
      scene.add(wheel)
      wheel.position.set(98, 63, -164)
      for (let i = 0; i < 28; i++) {
        const a = (i * PI) / 14
        box(0xe9aaff, 98 + 53 * cos(a), 63 + 53 * sin(a), -164, 4, 3, 6, 0, true)
        box(0x9774ec, 98 + 26 * cos(a), 63 + 26 * sin(a), -164, 53, 0.42, 0.44, 0, true, a)
      }
      mesh(wheel, new T.TorusGeometry(53, 1, 8, 72), basic(0xf59aff))
      for (const s of [-1, 1]) box(0x9999b1, 98 + 14 * s, 31, -164, 3, 70, 3, 0, false, s * 0.42)
    }
  }
  batch.flush()
  const halos = batch.groups.get('halo')?.mat
  const buildings = [...batch.groups]
    .filter(([key]) => key === 'shop' || key.startsWith('facade'))
    .map(([, g]) => g.mat)
  const terrain = sim.city && landscape(scene, sim, roadMat, glow)
  if (!race) animateCity = district(scene, sim, roadMat, glow, foliage)
  return (dt, camera) => {
    terrain?.()
    const light = sim.climate.day
    if (halos) halos.opacity = 1 - 0.84 * light
    seaLight.value.set(light, sim.climate.dusk, sim.climate.cloud)
    if (miami)
      for (const mat of buildings)
        mat.color.setScalar((0.28 + 0.72 * light) * (1 - sim.climate.cloud * 0.37))
    const leafShade = (night ? 0.78 : 0.37) + light * (night ? 0.22 : 0.63)
    foliage.color.setScalar(leafShade)
    for (const mat of extraFoliage) mat.color.setScalar(leafShade)
    animateCity?.(sim.time)
    sky(dt, camera, sun, hemi, rim, panorama)
    wind.value += dt
    player.value.set(sim.p.x, sim.p.z)
  }
}
