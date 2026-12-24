import { pavementData, roadSpan, circuitScale } from './surface.js'
import * as T from './vendor/three.module.min.js'

// Planar road reflections. The mirror pass sees the same camera reflected through the local road plane.
export function pavement(night, race) {
  const load = (file, color = false) => {
    const t = new T.TextureLoader().load('assets/' + file + '.webp')
    if (color) t.colorSpace = T.SRGBColorSpace
    t.anisotropy = 8
    t.wrapS = t.wrapT = T.RepeatWrapping
    return t
  }
  const map = load('diff', true),
    normal = load('nor_gl'),
    arm = load('arm')
  const material = new T.MeshStandardMaterial({
    map,
    normalMap: normal,
    normalScale: new T.Vector2(0.46, 0.46),
    roughnessMap: arm,
    roughness: night ? 0.73 : 1,
    metalness: night ? 0.21 : 0.04,
    color: night ? 0x8795a8 : 0xcaced7,
  })
  const pixels = pavementData(),
    width = Math.sqrt(pixels.length / 4)
  const relief = new T.DataTexture(new Uint8Array(pixels.buffer), width, width)
  relief.wrapS = relief.wrapT = T.RepeatWrapping
  relief.magFilter = T.LinearFilter
  relief.minFilter = T.LinearMipmapLinearFilter
  relief.generateMipmaps = true
  relief.needsUpdate = true
  material.addEventListener('dispose', () => relief.dispose())
  material.userData.asphalt = true
  const mirror = { value: null },
    size = { value: new T.Vector2() },
    wet = { value: 0 }
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      mirror,
      size,
      wet,
      relief: { value: relief },
      wear: { value: race ? circuitScale : 1 },
    })
    shader.vertexShader =
      'varying vec2 vAsphalt;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
      vAsphalt=(modelMatrix*vec4(position,1.)).xz/${roadSpan}.;`,
      )
    shader.fragmentShader =
      'varying vec2 vAsphalt; uniform sampler2D relief; uniform float wear;\n' +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
      vec4 patchData=texture2D(relief,vAsphalt);
      float repair=patchData.g*wear;
      diffuseColor.rgb*=1.-repair*.23;
      `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
      vec2 tilt=(patchData.ba*255.-128.)*(wear/2500.);
      normal=normalize(normal+mat3(viewMatrix)*vec3(tilt.x,0.,tilt.y));
    `,
        )
    shader.fragmentShader =
      'uniform sampler2D mirror; uniform vec2 size; uniform float wet;\n' +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
    vec2 uvRoad=gl_FragCoord.xy/size;
    vec2 grain=texture2D(normalMap,vNormalMapUv).rg-.5;
    float pools=texture2D(roughnessMap,vRoughnessMapUv*.37).g;
    float falloff=smoothstep(0.,.12,uvRoad.y)*smoothstep(0.,.08,min(uvRoad.x,1.-uvRoad.x));
    vec2 st=vec2(uvRoad.x,1.-uvRoad.y)+grain*vec2(.015,.16)+tilt*vec2(.4,1.1);
    vec3 refl=texture2D(mirror,st).rgb*.44;
    refl+=texture2D(mirror,st+vec2(.001,.013)).rgb*.28;
    refl+=texture2D(mirror,st-vec2(.001,.013)).rgb*.28;
    float grazing=pow(1.-abs(dot(normal,normalize(vViewPosition))),3.);
    outgoingLight+=refl*falloff*wet*(1.+.38*repair)*(.23+grazing)*clamp(1.47-pools,.35,.96);
    #include <opaque_fragment>
  `,
      )
    if (race) {
      shader.vertexShader =
        'attribute vec2 wheelPath; varying vec2 vPath;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n vPath=wheelPath;',
        )
      shader.fragmentShader =
        'varying vec2 vPath;\n' +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
        float track=abs(abs(vPath.x + grain.r*.34)-.824);
        float rubber=exp(-track*track*.51)*.24+exp(-track*track*9.)*.085;
        outgoingLight*=1.-rubber*(.42+.82*vPath.y);
        #include <opaque_fragment>
      `,
        )
    }
  }
  material.userData.configure = (width, height, tex, damp) => {
    normal.repeat.copy(map.repeat)
    arm.repeat.copy(map.repeat)
    size.value.set(width, height)
    mirror.value = tex
    wet.value = tex ? damp * 0.9 : 0
    material.roughness = 1 - 0.37 * damp
    material.metalness = 0.04 + 0.14 * damp
    material.color.set(0xcaced7).multiplyScalar(1 - 0.52 * damp)
  }
  return material
}
export class Optics {
  constructor(scene, renderer, night) {
    this.scene = scene
    this.night = night
    this.surfaces = []
    scene.traverse((o) => {
      if (o.material?.userData.asphalt) this.surfaces.push(o)
    })
    this.mirror = new T.WebGLRenderTarget(2, 2)
    this.reflected = new T.PerspectiveCamera()
    this.env = new T.WebGLCubeRenderTarget(192, {
      generateMipmaps: true,
      minFilter: T.LinearMipmapLinearFilter,
    })
    this.cube = new T.CubeCamera(0.35, 240, this.env)
    this.captured = false
    // Keep diffuse lighting stable, but refresh one face of the paint reflection per frame.
    this.live = new T.WebGLCubeRenderTarget(128)
    this.face = 0
    this.liveMix = { value: 0 }
    const coats = new Set()
    scene.traverse((o) => {
      if (o.material?.userData.coat) {
        coats.add(o.material)
        o.geometry.setAttribute(
          'damageCoord',
          new T.BufferAttribute(new Float32Array(o.geometry.attributes.position.count * 4), 4),
        )
      }
    })
    for (const mat of coats) {
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader =
          'attribute vec4 damageCoord; varying vec4 vDamage;\n' +
          shader.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\n vDamage=damageCoord;',
          )
        shader.uniforms.liveMap = { value: this.live.texture }
        shader.uniforms.coatAmount = this.liveMix
        shader.fragmentShader =
          'varying vec4 vDamage; uniform samplerCube liveMap; uniform float coatAmount;\n' +
          shader.fragmentShader.replace(
            '#include <opaque_fragment>',
            `
       vec3 toEye=normalize(vViewPosition);
       vec3 ray=inverseTransformDirection(reflect(-toEye,normal),viewMatrix);
       float edge=pow(1.-max(dot(normal,toEye),0.),3.);
       vec3 mirrored=textureCube(liveMap,ray).rgb;
       outgoingLight+=mirrored*(.105+.35*edge)*coatAmount;
       // Stable body-space paint abrasion and exposed primer along the folds.
       if(vDamage.w>.025){
         vec3 q=vDamage.xyz;
         float stripe=sin(516.*q.y+10.*q.z+14.*q.x+2.*sin(74.*q.x+63.*q.z));
         float chip=sin(107.*q.x+91.*q.z)*sin(206.*q.y+29.*q.x);
         float wear=smoothstep(.05,.72,vDamage.w+.08*chip);
         float scuff=wear*smoothstep(.32,.88,stripe+.58*chip);
         outgoingLight=mix(outgoingLight,outgoingLight*.34+vec3(.033,.031,.029),wear*.85);
         outgoingLight=mix(outgoingLight,vec3(.067,.075,.084)+mirrored*.46,scuff);
       }
       #include <opaque_fragment>
      `,
          )
      }
    }
    this.target = new T.WebGLRenderTarget(2, 2, {
      samples: renderer.capabilities.maxSamples >= 2 ? 2 : 0,
      type: renderer.extensions.has('EXT_color_buffer_float') ? T.HalfFloatType : T.UnsignedByteType,
    })
    this.post = new T.Scene()
    this.cam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 2)
    this.pass = new T.Mesh(
      new T.PlaneGeometry(2, 2),
      new T.ShaderMaterial({
        uniforms: {
          frame: { value: this.target.texture },
          texel: { value: new T.Vector2() },
          night: { value: +night },
          shock: { value: 0 },
          motion: { value: 0 },
        },
        depthWrite: false,
        depthTest: false,
        vertexShader: 'varying vec2 tc; void main(){tc=uv;gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: `uniform sampler2D frame;
   uniform vec2 texel;
   uniform float night,shock,motion;
   varying vec2 tc;
   void main(){
     vec2 d=tc-.5;
     vec3 col=texture2D(frame,tc).rgb;
     vec3 bloom=vec3(0.);
     vec2 flow=motion*dot(d,d)*d;
     for(int i=0;i<8;i++){
       float j=float(i);
       vec2 dir=vec2(cos(j*2.4),sin(j*2.4));
       vec3 sampleCol=texture2D(frame,tc+texel*dir*(2.+j*1.74)).rgb;
       bloom+=max(sampleCol-.59,vec3(0.));
       col+=texture2D(frame,tc+flow*j).rgb;
     }
     col=col/9.+bloom*(.036+.044*night);
     col*=vec3(1.04,1.01,.98)+night*vec3(-.035,.008,.12);
     col*=1.09+.17*night;
     col*=1.-.57*dot(d,d);
     col=mix(col,vec3(dot(col,vec3(.2126,.7152,.0722))),shock*.52);
     col=col/(1.+col*.36);
     col=pow(max(col,vec3(0.)),vec3(1.055));
     gl_FragColor=vec4(col,1.);
     #include <colorspace_fragment>
   }`,
      }),
    )
    this.pass.frustumCulled = false
    this.post.add(this.pass)
  }
  draw(renderer, camera, player, level, strength, speed, climate, tunnel, hills, road) {
    const low = level === 'low',
      scene = this.scene
    const w = renderer.domElement.width,
      h = renderer.domElement.height
    const dark = 1 - climate.day
    this.night = dark > 0.5
    const damp = tunnel ? 0 : Math.max(climate.wet, dark * 0.64)
    const reflection = !low && !hills && damp > 0.06
    const scale = level === 'high' ? 0.66 : 0.39
    if (reflection) this.mirror.setSize(Math.floor(w * scale), Math.floor(h * scale))
    for (const surface of this.surfaces)
      surface.material.userData.configure(w, h, reflection ? this.mirror.texture : null, damp)
    const { shadowMap } = renderer
    shadowMap.autoUpdate = false
    if (!this.captured) {
      const visible = player.visible
      player.visible = false
      this.cube.position.copy(player.position)
      this.cube.position.y += 1.55
      this.cube.update(renderer, scene)
      scene.environment = this.env.texture

      this.captured = true
      player.visible = visible
    }
    scene.environmentIntensity = (0.93 + 0.52 * dark) * (tunnel ? 0.38 : 1 - 0.32 * climate.cloud)
    if (!low && player.visible) {
      this.cube.position.copy(player.position)
      this.cube.position.y += 1.2
      this.cube.updateMatrixWorld()
      const side = this.face++ % 6
      player.visible = false
      renderer.setRenderTarget(this.live, side)
      renderer.render(scene, this.cube.children[side])
      player.visible = true
    }
    this.liveMix.value = !low && this.face >= 6 ? 0.75 + 0.87 * dark : 0
    if (reflection) {
      const c = this.reflected
      c.copy(camera)
      // Reflect around the tangent under the car as it climbs and descends.
      const normal = new T.Vector3(-road.slopeX, 1, -road.slopeZ).normalize()
      const center = new T.Vector3(road.x, road.y, road.z)
      c.position.sub(center).reflect(normal).add(center)
      const v = camera.getWorldDirection(new T.Vector3()).reflect(normal)
      c.up.set(0, 1, 0).applyQuaternion(camera.quaternion).reflect(normal).negate()
      c.lookAt(c.position.clone().add(v))
      for (const surface of this.surfaces) surface.visible = false
      renderer.setRenderTarget(this.mirror)
      renderer.render(scene, c)
      for (const surface of this.surfaces) surface.visible = true
    }
    shadowMap.autoUpdate = true
    if (low) {
      renderer.setRenderTarget(null)
      renderer.render(scene, camera)
      return
    }
    this.target.setSize(w, h)
    renderer.setRenderTarget(this.target)
    renderer.render(scene, camera)
    const u = this.pass.material.uniforms
    u.texel.value.set(1 / w, 1 / h)
    u.night.value = dark
    u.shock.value = strength
    u.motion.value = Math.min(1, speed / 75) * 0.011
    renderer.setRenderTarget(null)
    renderer.render(this.post, this.cam)
  }
  dispose() {
    this.mirror.dispose()
    this.target.dispose()
    this.env.dispose()
    this.live.dispose()
    this.pass.geometry.dispose()
    this.pass.material.dispose()
  }
}
