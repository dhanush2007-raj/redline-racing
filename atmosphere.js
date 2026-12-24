import * as T from './vendor/three.module.min.js'

// Sample the cloud layer in world direction so mirrors see the same sky.
export function atmosphere(scene, sim, rand) {
  const u = {
    solar: { value: new T.Vector3() },
    sunlight: { value: 1 },
    dusk: { value: 0 },
    cover: { value: 0 },
    time: { value: 0 },
    haze: { value: scene.fog.color },
  }
  const sky = new T.Mesh(
    new T.SphereGeometry(1140, 32, 16),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: u,
      vertexShader: `varying vec3 ray;
   void main(){
     ray=position;
     gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
     gl_Position.z=gl_Position.w;
   }`,
      fragmentShader: `varying vec3 ray;
   uniform vec3 solar,haze;
   uniform float sunlight,dusk,cover,time;
   float hash(vec2 p){
     vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
     q+=dot(q,q.yzx+33.33);
     return fract((q.x+q.y)*q.z);
   }
   float noise2D(vec2 p){
     vec2 i=floor(p),f=fract(p);
     f=f*f*(3.-2.*f);
     return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
   }
   void main(){
     vec3 d=normalize(ray);
     float h=max(0.,d.y);
     float sun=max(0.,dot(d,solar));
     vec3 blue=mix(vec3(.002,.004,.029),vec3(.024,.185,.57),sunlight);
     blue=mix(blue,vec3(.12,.09,.3),dusk*.75);
     blue=mix(blue,haze*.55,cover);
     vec3 col=mix(haze,blue,1.-exp(-h*4.3));
     vec3 gold=mix(vec3(1.,.91,.75),vec3(1.,.39,.12),dusk);
     col+=gold*sunlight*(pow(sun,7.)*.38+pow(sun,90.)*.7+smoothstep(.99974,.99983,sun)*4.);
     float moon=max(0.,dot(d,-solar));
     col+=vec3(.62,.78,1.)*(1.-sunlight)*(.12*pow(moon,55.)+smoothstep(.99983,.9999,moon));
     vec2 uv=d.xz/(.15+h);
     col+=vec3(.65)*step(.998,hash(floor(uv*310.)))*(1.-sunlight)*smoothstep(.05,.27,h);
     vec2 q=uv*3.4+vec2(time*.018,0.);
     float n=0.;
     float a=.52;
     for(int i=0;i<5;i++){
       n+=noise2D(q)*a;
       q=mat2(1.6,-1.3,1.3,1.6)*q+3.74;
       a*=.49;
     }
     vec3 clouds=mix(vec3(.024,.041,.095),vec3(.98,.96,.94),sunlight);
     clouds=mix(clouds,vec3(1.,.46,.31),dusk*.69);
     clouds*=1.2-.65*n-.36*cover;
     clouds+=gold*pow(sun,9.)*(1.-cover)*.47;
     col=mix(col,clouds,smoothstep(.48,.69,n+cover*.51)*smoothstep(.005,.13,h));
     gl_FragColor=vec4(col,1.);
     #include <colorspace_fragment>
   }`,
    }),
  )
  sky.renderOrder = -10
  scene.add(sky)
  const streaks = new T.BufferGeometry(),
    drops = new Float32Array(680 * 6)
  const seeds = Array.from({ length: drops.length / 6 }, () => [rand() * 32, rand() * 17, rand() * 32])
  streaks.setAttribute('position', new T.BufferAttribute(drops, 3).setUsage(T.DynamicDrawUsage))
  const rain = new T.LineSegments(
    streaks,
    new T.LineBasicMaterial({ color: 0xc4deff, transparent: true, opacity: 0.3, depthWrite: false }),
  )
  rain.frustumCulled = false
  scene.add(rain)
  const tint = new T.Color(),
    color = new T.Color()
  let inside = 0
  return (dt, camera, sun, hemi, rim, panorama) => {
    const { climate, p, tunnel } = sim,
      { day, dusk, angle, rain: amount, cloud, fog, time } = climate
    inside += ((tunnel ? 1 : 0) - inside) * -Math.expm1(-dt * 6)
    const gray = Math.max(fog, cloud * 0.88)
    const direction = u.solar.value.set(-Math.cos(angle), Math.sin(angle), -0.47).normalize()
    sky.position.copy(camera.position)
    u.sunlight.value = day
    u.dusk.value = dusk
    u.cover.value = gray
    u.time.value = time
    const horizon = scene.fog.color
      .set(0x163364)
      .lerp(color.set(0xc9e6ff), day)
      .lerp(color.set(0xffa477), dusk)
    horizon
      .lerp(tint.set(0x7191a8).multiplyScalar(0.22 + 0.96 * day), gray)
      .lerp(color.set(0x423d42), inside * 0.9)
    scene.background.copy(horizon)
    // Blend the mountain backdrop in over the approaches to both junctions.
    const west = sim.city ? T.MathUtils.smoothstep(-p.x - sim.city.X, 5, 300) : 0
    scene.fog.density =
      (sim.city ? 0.00255 - west * 0.001 : 0.00135) +
      0.0013 * (1 - day) +
      amount * 0.0026 +
      fog * 0.008 +
      inside * 0.0018
    hemi.color.set(0x9abbff).lerp(color.set(0xfffbfa), day)
    hemi.groundColor.set(0x564e8e).lerp(color.set(0x998677), day)
    hemi.intensity = 1.18 + 0.85 * day - 0.28 * gray - 0.39 * inside
    sun.color.set(0x93bff7).lerp(color.set(0xfff0df), day).lerp(color.set(0xffaf6b), dusk)
    sun.intensity = (1.08 + 1.36 * day) * (1 - 0.77 * gray) * (1 - 0.82 * inside)
    sun.target.position.set(p.x, p.y || 0, p.z)
    sun.position.copy(direction).multiplyScalar(65)
    sun.position.y = Math.max(19, sun.position.y)
    sun.position.add(sun.target.position)
    rim.color.set(0xf45aaf).lerp(color.set(0x869fff), west).lerp(color.set(0xa5cdff), day)
    rim.intensity = (0.86 - day * 0.45) * (1 - 0.48 * inside)
    if (panorama) {
      panorama.visible = !sim.city || west > 0
      panorama.position.set(camera.position.x, 137 + camera.position.y * 0.69, camera.position.z)
      panorama.material.color
        .set(0x324574)
        .lerp(color.set(0xfffafa), day)
        .lerp(color.set(0xffb193), dusk * 0.52)
        .multiplyScalar(1 - gray * 0.47)
      panorama.material.transparent = true
      panorama.material.opacity = (1 - gray * 0.84) * (1 - inside) * (sim.city ? west : 1)
    }
    rain.visible = amount > 0.01 && !tunnel
    if (!rain.visible) return
    rain.material.opacity = amount * (0.23 + 0.13 * day)
    const wrap = (x) => x - 32 * Math.floor(x / 32) - 16
    for (let i = 0; i < seeds.length; i++) {
      const [a, b, c] = seeds[i],
        k = i * 6
      const x = wrap(a + time * 3 - camera.position.x),
        z = wrap(c - camera.position.z)
      const y = (b + time * 19) % 17
      drops[k] = camera.position.x + x
      drops[k + 1] = camera.position.y + 11 - y - (x * x + z * z < 5 ? 30 : 0)
      drops[k + 2] = camera.position.z + z
      drops[k + 3] = drops[k] + 0.052 - Math.sin(p.yaw) * p.speed * 0.006
      drops[k + 4] = drops[k + 1] - 0.32
      drops[k + 5] = drops[k + 2] + Math.cos(p.yaw) * p.speed * 0.006
    }
    streaks.attributes.position.needsUpdate = true
  }
}
