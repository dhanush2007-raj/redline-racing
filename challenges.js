import { prepareRivals } from './routes.js'
const { sin, cos, hypot, abs } = Math
export const scoreText = (kind, v) =>
  ['street', 'pass'].includes(kind)
    ? 'P' + v
    : kind === 'sprint'
      ? v.toFixed(2) + ' s'
      : Math.round(v).toLocaleString('en-US') + (kind === 'trap' ? ' km/h' : ' pts')
export function medals(event, value) {
  return event.targets.filter((target) =>
    event.route || event.id === 'sprint' ? value <= target : value >= target,
  ).length
}
export class Challenges {
  constructor(sim) {
    this.sim = sim
    const city = sim.city,
      c = city.coast
    this.events = [
      {
        id: 'street',
        name: c ? 'Ocean Drive' : 'Shinjuku Dash',
        route: city.street,
        timeLimit: c ? 90 : 70,
        targets: [3, 2, 1],
        description: 'Beat three drivers across downtown.',
      },
      {
        id: 'pass',
        name: c ? 'Vista Run' : 'Cedar Run',
        route: city.region,
        mountain: true,
        timeLimit: c ? 450 : 360,
        targets: [3, 2, 1],
        description: 'Race three rivals over the full mountain route.',
      },
      {
        id: 'sprint',
        name: c ? 'Causeway Sprint' : 'Midnight Pass',
        targets: c ? [105, 83, 68] : [105, 88, 76],
        description: 'Cross all 12 gates in order. Fastest time wins.',
      },
      {
        id: 'drift',
        name: c ? 'Sunset Slide' : 'Neon Drift',
        targets: [500, 1600, 3200],
        description: 'Drift for 45 seconds. Link slides before the multiplier fades.',
      },
      {
        id: 'trap',
        name: c ? 'Ocean Flash' : 'Radar Alley',
        targets: c ? [95, 115, 125] : [86, 102, 111],
        description: 'Carry speed through the final radar gate.',
      },
    ]
    this.gates = Array.from({ length: 12 }, (_, i) => city.at(20 + ((city.length - 45) * (i + 1)) / 12))
    this.trap = city.at(c ? 185 : 152)
    this.radar = city.pose(c ? city.X : 0, -34, 0)
    this.reset()
  }
  reset() {
    if (this.run?.event.route) this.restoreTraffic()
    if (!this.sim.race) this.sim.countdown = 0
    this.run = null
    this.result = null
    this.timedOut = null
    this.points = 0
    this.factor = 1
    this.combo = 0
    this.lastAward = null
    this.lastX = this.lastZ = null
    this.label = ''
    this.toast = ''
    this.wait = 0
    this.drift = 0
    this.near = new Map()
  }
  restoreTraffic() {
    for (const c of this.sim.cars) c.hidden = c.rival != null
  }
  start(id) {
    const event = this.events.find((e) => e.id === id)
    if (!event) return
    const sim = this.sim
    this.launch(event.route ? 15 : id === 'drift' ? sim.city.length * 0.3 : 20, event.route)
    this.timedOut = null
    this.run = { event, elapsed: 0, index: 0, score: 0, started: false, timeLimit: event.timeLimit ?? null }
    if (event.route) {
      prepareRivals(sim, this.run)
      sim.countdown = 3
    }
    sim.clearWanted?.()
    this.lastX = sim.p.x
    this.lastZ = sim.p.z
  }
  launch(s, road = this.sim.city) {
    const sim = this.sim
    sim.reset()
    Object.assign(sim.p, road.at(s))
    sim.locate()
    for (const car of sim.cars)
      if (!car.hidden && hypot(car.x - sim.p.x, car.z - sim.p.z) < 24) {
        car.path += 65
        car.follow(car, 0)
      }
    sim.snapInterpolation?.()
  }
  get gate() {
    if (!this.run) return this.radar
    if (this.run.gates) return this.run.gates[this.run.index]
    if (this.run.event.id === 'sprint') return this.gates[this.run.index]
    if (this.run.event.id === 'trap') return this.trap
    return null
  }
  get timeRemaining() {
    const r = this.run
    if (!r || r.timeLimit == null) return null
    return Math.max(0, r.timeLimit - r.elapsed)
  }
  finish(value) {
    const { event } = this.run
    this.result = { event, value, stars: medals(event, value) }
    if (this.run?.event.route) this.restoreTraffic()
    this.run = null
    this.sim.cue?.('finish')
  }
  timeout() {
    const r = this.run
    if (!r) return
    const { event } = r
    if (event.route) this.restoreTraffic()
    if (!this.sim.race) this.sim.countdown = 0
    this.run = null
    this.result = null
    this.timedOut = { event, elapsed: r.elapsed, timeLimit: r.timeLimit }
    this.combo = 0
    this.points = 0
    this.factor = 1
    this.toast = 'Time up · ' + event.name
    this.wait = 3.2
    this.sim.cue?.('finish')
  }
  award(text, amount) {
    this.label = text
    this.combo = 3.2
    this.points += amount * this.factor
    this.factor = Math.min(5, 1 + Math.floor(this.points / 400) * 0.5)
  }
  tick(dt) {
    const { p, cars, impact } = this.sim
    const r = this.run
    const speed = hypot(p.speed, p.side)
    if (r) {
      if (r.gates ? this.sim.countdown <= 0 : p.throttle > 0.02 || speed > 0.15) r.started = true
      if (r.started) r.elapsed += dt
      if (r.gates) {
        const progress = r.event.route.nearest(p.x, p.z).s
        r.playerProgress = progress
        r.rank = 1 + this.sim.rivals.filter((c) => c.progress > progress || c.progress >= r.finish).length
      }
    }
    this.wait = Math.max(0, this.wait - dt)
    this.combo = Math.max(0, this.combo - dt)
    if (impact > 3) {
      if (this.combo > 0) {
        this.toast = 'Chain lost'
        this.wait = 1.2
      }
      this.combo = 0
      this.points = 0
      this.factor = 1
    }
    if (!this.combo && this.points) {
      this.lastAward = Math.round(this.points)
      this.toast = 'Chain banked  +' + this.lastAward
      this.wait = 1.8
      this.sim.cue?.('bank')
      this.points = 0
      this.factor = 1
    }
    const drifting = p.speed > 6 && p.slip > 0.105 && abs(p.side) > 1.45 && p.scrape < 0.06
    if (drifting) {
      const gain = dt * speed * Math.min(1, p.slip) * 58
      if (r?.event.id === 'drift') r.score += gain * this.factor
      this.award('Drift', gain)
    }
    for (const c of cars) {
      if (c.hidden) continue
      const d = hypot(c.x - p.x, c.z - p.z)
      const ahead = (c.x - p.x) * sin(p.yaw) - (c.z - p.z) * cos(p.yaw)
      if (d < 6 && ahead > 0 && p.speed > 13 && !c.contact) this.near.set(c, true)
      if (c.contact || d > 14) this.near.delete(c)
      if (ahead < 0 && d < 3.65 && this.near.delete(c) && p.speed > 13) this.award('Near miss', 175)
    }
    const g = this.gate
    if (g && this.lastX != null) {
      // Count a forward crossing of the finite gate, even between render frames.
      const dx = p.x - g.x,
        dz = p.z - g.z
      const before = (this.lastX - g.x) * sin(g.yaw) - (this.lastZ - g.z) * cos(g.yaw)
      const now = dx * sin(g.yaw) - dz * cos(g.yaw)
      if (before < 0 && now >= 0 && now - before < 2 && abs(dx * cos(g.yaw) + dz * sin(g.yaw)) < 10) {
        if (!r) {
          this.toast = 'Speed trap  ' + Math.round(speed * 3.6) + ' km/h'
          this.wait = 2.4
          this.sim.cue?.('gate')
          if (speed > 20) this.award('Speed', speed * 4)
        } else if (r.event.id === 'trap') this.finish(speed * 3.6)
        else if (++r.index === (r.gates || this.gates).length) this.finish(r.gates ? r.rank : r.elapsed)
        else this.sim.cue?.('gate')
      }
    }
    if (r?.event.id === 'drift' && r.elapsed >= 45) this.finish(r.score)
    if (this.run?.timeLimit != null && this.run.started && this.run.elapsed >= this.run.timeLimit) {
      this.timeout()
    }
    this.lastX = p.x
    this.lastZ = p.z
  }
}
