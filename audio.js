import { clamp } from './simulation.js'

// Each voice has an RPM centre for crossfading and a separate reference speed for pitch.
const banks = [
  [
    ['straight6-low', 1350, 2156],
    ['straight6-mid', 3259, 3259],
    ['straight6-pull', 4340, 4192],
    ['straight6-high', 6520, 6441],
  ],
  [
    ['formula-low', 3800, 7750],
    ['formula-mid', 7700, 7850],
    ['formula-load', 10300, 9320],
    ['formula-high', 13700, 9060],
  ],
]
export class PowertrainAudio {
  constructor() {
    this.samples = new Map()
    this.voices = []
  }
  unlock() {
    if (!window.AudioContext) return
    if (!this.ctx) {
      const c = (this.ctx = new AudioContext())
      const compressor = c.createDynamicsCompressor()
      compressor.threshold.value = -10
      compressor.knee.value = 8
      compressor.ratio.value = 4
      compressor.connect(c.destination)
      this.cues = compressor
      this.master = c.createGain()
      this.master.gain.value = 0
      this.master.connect(compressor)
      this.loadFilter = c.createBiquadFilter()
      this.loadFilter.type = 'lowpass'
      this.loadFilter.Q.value = 0.45
      this.loadFilter.connect(this.master)
      // Short wall reflections decay as the driver clears the portal.
      this.echo = c.createGain()
      this.echo.gain.value = 0
      this.echo.connect(this.master)
      for (const [delay, gain] of [
        [0.047, 0.35],
        [0.088, 0.21],
        [0.147, 0.13],
        [0.199, 0.075],
      ]) {
        const tap = c.createDelay(0.25),
          volume = c.createGain()
        tap.delayTime.value = delay
        volume.gain.value = gain
        this.loadFilter.connect(tap).connect(volume).connect(this.echo)
      }
      const noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate),
        data = noise.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
      this.noises = {}
      for (const [name, hz, q] of [
        ['road', 180, 0.68],
        ['rain', 1450, 0.42],
        ['skid', 1250, 4],
        ['scrape', 2100, 1],
        ['boost', 5100, 3],
        ['pass', 410, 0.68],
      ]) {
        const filter = c.createBiquadFilter()
        filter.type = 'bandpass'
        filter.Q.value = q
        filter.frequency.value = hz
        if (name === 'pass' && c.createStereoPanner) {
          this.pan = c.createStereoPanner()
          filter.connect(this.pan)
          this.pan.connect(this.master)
        } else filter.connect(this.master)
        this.noises[name] = { ...this.voice(noise, filter), filter }
      }
      // Upgraded multi-unit Web Audio emergency siren + police air-horn synth
      // (strictly silent unless at least one free-roam police cruiser is actively chasing).
      const sirenFilter = c.createBiquadFilter()
      sirenFilter.type = 'bandpass'
      sirenFilter.frequency.value = 1120
      sirenFilter.Q.value = 1.9
      const sirenGain = c.createGain()
      sirenGain.gain.value = 0
      let sirenOut = sirenFilter
      let sirenPan = null
      if (c.createStereoPanner) {
        sirenPan = c.createStereoPanner()
        sirenFilter.connect(sirenPan)
        sirenOut = sirenPan
      }
      sirenOut.connect(sirenGain)
      sirenGain.connect(this.master)
      // Feed slight street echo into the siren for realistic urban reflection
      sirenGain.connect(this.echo)
      const osc1 = c.createOscillator()
      osc1.type = 'sawtooth'
      osc1.frequency.value = 700
      const osc2 = c.createOscillator()
      osc2.type = 'triangle'
      osc2.frequency.value = 1400
      // Second cruiser chorus layer when 2+ units surround the player
      const osc3 = c.createOscillator()
      osc3.type = 'sawtooth'
      osc3.frequency.value = 760
      const g1 = c.createGain()
      g1.gain.value = 0.52
      const g2 = c.createGain()
      g2.gain.value = 0.28
      const g3 = c.createGain()
      g3.gain.value = 0
      osc1.connect(g1).connect(sirenFilter)
      osc2.connect(g2).connect(sirenFilter)
      osc3.connect(g3).connect(sirenFilter)
      // Dual-tone mechanical police air-horn for close surround bursts (< 18 m)
      const hornFilter = c.createBiquadFilter()
      hornFilter.type = 'bandpass'
      hornFilter.frequency.value = 680
      hornFilter.Q.value = 1.4
      const hornGain = c.createGain()
      hornGain.gain.value = 0
      const hOsc1 = c.createOscillator()
      hOsc1.type = 'sawtooth'
      hOsc1.frequency.value = 392
      const hOsc2 = c.createOscillator()
      hOsc2.type = 'sawtooth'
      hOsc2.frequency.value = 494
      hOsc1.connect(hornFilter)
      hOsc2.connect(hornFilter)
      hornFilter.connect(hornGain).connect(this.master)
      osc1.start()
      osc2.start()
      osc3.start()
      hOsc1.start()
      hOsc2.start()
      this.siren = { osc1, osc2, osc3, g3, filter: sirenFilter, gain: sirenGain, pan: sirenPan, hornGain }
    }
    this.ctx.resume().catch(() => {})
  }
  voice(buffer, output) {
    const source = this.ctx.createBufferSource(),
      level = this.ctx.createGain()
    source.buffer = buffer
    source.loop = true
    level.gain.value = 0
    source.connect(level)
    level.connect(output)
    source.start()
    return { source, level }
  }
  sample(name) {
    if (!this.samples.has(name)) {
      this.samples.set(
        name,
        fetch('assets/audio/' + name + (name === 'crash' ? '.mp3' : '.wav'))
          .then((r) => r.arrayBuffer())
          .then((data) => this.ctx.decodeAudioData(data)),
      )
    }
    return this.samples.get(name)
  }
  async prepare(race, onProgress) {
    if (!this.ctx) {
      onProgress?.(1)
      return
    }
    this.mute()
    this.voices.forEach((v) => v.source.stop())
    this.voices = []
    const bank = banks[+race]
    const names = ['crash', ...bank.map((v) => v[0])]
    let done = 0
    try {
      const [impact, ...sounds] = await Promise.all(
        names.map((n) =>
          this.sample(n).then((buf) => {
            done++
            onProgress?.(done / names.length)
            return buf
          }),
        ),
      )
      this.impact = impact
      this.voices = sounds.map((s, i) => ({
        ...this.voice(s, this.loadFilter),
        center: bank[i][1],
        base: bank[i][2],
      }))
    } catch (error) {
      console.warn('Could not decode engine audio', error)
      onProgress?.(1)
    }
  }
  mute() {
    if (this.ctx) this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.016)
  }
  cue(kind) {
    if (!this.ctx) return
    const ctx = this.ctx
    const tones =
      kind === 'police'
        ? [880, 1175, 880]
        : kind === 'evaded'
          ? [587, 784, 1046]
          : kind === 'finish'
            ? [523, 659, 784, 1046]
            : kind === 'gate'
              ? [659, 988]
              : [784, 1046]
    tones.forEach((hz, i) => {
      const t = ctx.currentTime + i * 0.068
      const tone = ctx.createOscillator(),
        gain = ctx.createGain()
      tone.frequency.value = hz
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime(0.12, t + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.38)
      tone.connect(gain)
      gain.connect(this.cues)
      tone.start(t)
      tone.stop(t + 0.4)
    })
  }
  hit(magnitude) {
    if (!this.impact) return
    const c = this.ctx,
      source = c.createBufferSource(),
      level = c.createGain()
    source.buffer = this.impact
    source.playbackRate.value = clamp(1.27 - magnitude * 0.023, 0.65, 1.2)
    level.gain.value = clamp(magnitude / 12, 0.1, 1.5)
    source.connect(level)
    level.connect(this.master)
    source.start()
  }
  update(sim, enabled, inside = false) {
    if (!this.ctx) return
    const { p, race } = sim,
      c = this.ctx,
      t = c.currentTime
    const set = (param, value, seconds = 0.032) => param.setTargetAtTime(value, t, seconds)
    set(this.master.gain, enabled ? 0.82 : 0)
    set(this.echo.gain, sim.tunnel ? (inside ? 0.61 : 1) : 0, 0.15)
    const speed = Math.hypot(p.speed, p.side)
    const rpm = sim.countdown ? p.rpm : Math.max(p.rpm, sim.spec.idle)
    const load = p.shift ? 0.06 : p.throttle
    const norm = rpm / sim.spec.red
    set(
      this.loadFilter.frequency,
      (inside && !race ? 0.58 : 1) * (1100 + 3400 * norm + load * 4100),
      0.048,
    )
    const level = (0.31 + 0.28 * norm + 0.49 * load) * (p.shift ? 0.52 : 1)
    // Equal-power overlaps prevent a dip as adjacent samples trade places.
    this.voices.forEach(({ source, level: amp, base, center }, i) => {
      const adjacent = rpm < center ? this.voices[i - 1] : this.voices[i + 1]
      const distance = adjacent ? clamp((rpm - center) / (adjacent.center - center), 0, 1) : 0
      const volume = Math.cos((distance * Math.PI) / 2) * level
      set(amp.gain, volume, 0.026)
      set(source.playbackRate, clamp(rpm / base, 0.39, 2.1), p.shift ? 0.013 : 0.03)
    })
    // A passing car sweeps from side to side and changes timbre with
    // closing speed. Keep the strongest nearby source instead of stacking cars.
    const { road, skid, scrape, boost, pass } = this.noises
    let volume = 0,
      pan = 0,
      frequency = 300
    for (const car of sim.cars) {
      if (car.hidden) continue
      const dx = car.x - p.x,
        dz = car.z - p.z,
        d = Math.hypot(dx, dz)
      if (d > 34) continue
      const rate =
        (dx * (Math.sin(p.yaw) * p.speed - Math.sin(car.yaw) * car.speed) +
          dz * (Math.cos(car.yaw) * car.speed - Math.cos(p.yaw) * p.speed)) /
        Math.max(1, d)
      const gain = (1 - d / 34) ** 3 * (0.07 + Math.min(0.38, Math.abs(rate) * 0.009))
      if (gain > volume) {
        volume = gain
        pan = clamp((dx * Math.cos(p.yaw) + dz * Math.sin(p.yaw)) / 6, -1, 1)
        frequency = (race ? 480 : 230) + Math.min(1600, car.speed * 13) + clamp(rate * 3, -135, 145)
      }
    }
    set(pass.level.gain, volume * (inside && !race ? 0.57 : 1))
    set(pass.filter.frequency, frequency)
    if (this.pan) set(this.pan.pan, pan)

    const onCurb = p.suspension.wheels.some((w) => w.curb && w.load > 0)
    const surface =
      Math.min(1, speed / 7) * ((sim.offroad ? 0.18 : onCurb ? 0.14 : 0) + 0.46 * p.suspension.roughness)
    set(this.noises.rain.level.gain, sim.tunnel ? 0 : sim.climate.rain * (inside ? 0.043 : 0.091), 0.12)
    set(
      road.level.gain,
      Math.min(0.33, speed * 0.005) * (1 + (sim.tunnel ? 0.32 : sim.climate.wet * 0.41)) + surface,
      0.016,
    )
    set(road.filter.frequency, 90 + speed * 4 + surface * 230)
    set(skid.level.gain, clamp((p.slip - 0.07) * 1.7, 0, 0.36))
    set(skid.filter.frequency, 850 + speed * 10 + Math.min(p.slip, 1) * 420)
    set(scrape.level.gain, p.scrape * 0.58)
    set(boost.level.gain, race ? 0 : load * norm ** 2 * 0.058, 0.1)
    set(boost.filter.frequency, 2600 + norm * 4400, 0.12)

    // Multi-unit Police Siren Audio (strictly active ONLY during a Free Roam chase, silent otherwise).
    if (this.siren) {
      const fleet = !sim.race && sim.wanted?.stars > 0 ? sim.policeFleet || [] : []
      let nearest = null,
        bestDist = Infinity,
        chasingCount = 0
      for (let i = 0; i < fleet.length; i++) {
        const c = fleet[i]
        if (!c.chasing || c.hidden) continue
        chasingCount++
        const d = Math.hypot(c.x - p.x, c.z - p.z)
        if (d < bestDist) {
          bestDist = d
          nearest = c
        }
      }
      if (enabled && nearest && chasingCount > 0) {
        const dx = nearest.x - p.x,
          dz = nearest.z - p.z
        const atten = 1 / (1 + Math.pow(bestDist / 40, 1.45))
        const cabinAtten = inside ? 0.65 : 1
        const multiBoost = 1 + Math.min(0.32, (chasingCount - 1) * 0.1)
        const targetVol = clamp(0.26 * atten * cabinAtten * multiBoost, 0.025, 0.34)
        const doppler = 1 + clamp((nearest.closingSpeed || 0) / 340, -0.14, 0.14)
        const mode = nearest.sirenMode
        const rate = mode === 'phaser' ? 3.8 : mode === 'yelp' ? 1.85 : 0.34
        const sweep = 0.5 - 0.5 * Math.cos(sim.time * rate * Math.PI * 2)
        const baseHz =
          (mode === 'phaser'
            ? 740 + 940 * sweep
            : mode === 'yelp'
              ? 640 + 940 * sweep
              : 560 + 820 * sweep) * doppler
        set(this.siren.osc1.frequency, baseHz, 0.02)
        set(this.siren.osc2.frequency, baseHz * 1.5, 0.02)
        // Detuned 2nd cruiser chorus sweep when 2+ cruisers surround the player
        const chorusSweep = 0.5 - 0.5 * Math.cos(sim.time * 1.62 * Math.PI * 2 + 1.4)
        set(this.siren.osc3.frequency, (620 + 880 * chorusSweep) * doppler, 0.025)
        set(this.siren.g3.gain, chasingCount >= 2 ? 0.24 : 0, 0.08)
        set(this.siren.filter.frequency, clamp(baseHz * 1.38, 680, 2700), 0.028)
        set(this.siren.gain.gain, targetVol, 0.04)
        // Periodic police air-horn burst when a cruiser is right on your bumper (< 16 m)
        const hornCycle = sim.time % 3.4
        const hornOn = bestDist < 16 && (hornCycle < 0.28 || (hornCycle > 0.42 && hornCycle < 0.72))
        set(this.siren.hornGain.gain, hornOn ? 0.16 * cabinAtten : 0, 0.02)
        if (this.siren.pan) {
          const stereo = clamp((dx * Math.cos(p.yaw) + dz * Math.sin(p.yaw)) / 12, -1, 1)
          set(this.siren.pan.pan, stereo, 0.04)
        }
      } else {
        set(this.siren.gain.gain, 0, 0.04)
        set(this.siren.g3.gain, 0, 0.04)
        set(this.siren.hornGain.gain, 0, 0.02)
      }
    }
  }
}
