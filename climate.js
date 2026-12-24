// One day lasts eight minutes of driving. Pause and event menus stop both clocks.
const smooth = (a, b, x) => {
  const u = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}
export class Climate {
  constructor(track) {
    this.start = track.night ? 4.65 : track.id === 'coast' ? 17.42 : 14.5
    this.time = this.wet = 0
    this.tick(0, {})
  }
  tick(dt, { daytime = 'auto', weather = 'auto' }) {
    this.time += dt
    this.hour = { day: 12, sunset: 17.65, night: 23 }[daytime] ?? (this.start + this.time / 20) % 24
    this.angle = ((this.hour - 6) * Math.PI) / 12
    const altitude = Math.sin(this.angle)
    this.day = smooth(-0.22, 0.19, altitude)
    this.dusk = smooth(-0.24, 0.05, altitude) * (1 - smooth(0.05, 0.45, altitude))
    // Clouds move in before the shower, and lift into mist as the road dries.
    const t = this.time % 225
    const front = (a, b, c, d) => smooth(a, b, t) * (1 - smooth(c, d, t))
    this.rain = weather === 'auto' ? front(48, 71, 94, 116) : Number(weather === 'rain')
    this.cloud = weather === 'auto' ? front(28, 65, 102, 149) : this.rain
    this.fog = weather === 'auto' ? front(94, 121, 134, 158) * 0.72 : Number(weather === 'fog')
    this.wet += (this.rain - this.wet) * -Math.expm1(-dt / (this.rain > this.wet ? 2 : 21))
  }
  get label() {
    const minutes = Math.floor(this.hour * 60)
    return (
      String(Math.floor(minutes / 60)).padStart(2, '0') +
      ':' +
      String(minutes % 60).padStart(2, '0') +
      ' · ' +
      (this.rain > 0.1 ? 'Rain' : this.fog > 0.2 ? 'Mist' : this.cloud > 0.35 ? 'Cloudy' : 'Clear')
    )
  }
}
