// The tyre sampler and asphalt shader share a repeating survey in world
// metres. Each texel stores height, repair coverage and the two slopes.
const size = 512,
  mask = size - 1,
  spacing = 0.25
export const roadSpan = size * spacing
export const circuitScale = 0.22
let data
const index = (i, j) => 4 * ((j & mask) * size + (i & mask))
export function pavementData() {
  if (data) return data
  data = new Uint8ClampedArray(size * size * 4)
  const wave = (2 * Math.PI) / size
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const x = wave * i,
        z = wave * j
      data[index(i, j)] =
        128 +
        12 * Math.sin(5 * x + 13 * z) +
        9 * Math.cos(17 * x - 4 * z) +
        6 * Math.sin(27 * x + 31 * z) +
        3 * Math.sin(46 * x - 51 * z)
    }
  // Irregular local repairs, some proud of the road, others settled below it.
  let seed = 1987
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  for (let n = 0; n < 112; n++) {
    const cx = Math.floor(rand() * size),
      cz = Math.floor(rand() * size)
    const w = 3 + rand() * 4,
      h = 4 + rand() * 10,
      angle = rand() * Math.PI
    const c = Math.cos(angle),
      s = Math.sin(angle),
      depth = (rand() < 0.65 ? -1 : 1) * (31 + rand() * 42)
    for (let j = -16; j <= 16; j++)
      for (let i = -16; i <= 16; i++) {
        const u = (i * c + j * s) / w,
          v = (j * c - i * s) / h
        const d = u ** 4 + v ** 4 + 0.12 * Math.sin(i * 1.4 + j * 0.7)
        if (d >= 1) continue
        const k = index(cx + i, cz + j)
        data[k] += depth * (1 - d) ** 2
        data[k + 1] = Math.max(data[k + 1], 255 * Math.min(1, (1 - d) * 4))
      }
  }
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const k = index(i, j)
      data[k + 2] = 128 + data[index(i - 1, j)] - data[index(i + 1, j)]
      data[k + 3] = 128 + data[index(i, j - 1)] - data[index(i, j + 1)]
    }
  return data
}
export function roadHeight(x, z, race) {
  const map = pavementData()
  x = x / spacing - 0.5
  z = z / spacing - 0.5
  const i = Math.floor(x),
    j = Math.floor(z),
    u = x - i,
    v = z - j
  const a = map[index(i, j)] * (1 - u) + map[index(i + 1, j)] * u
  const b = map[index(i, j + 1)] * (1 - u) + map[index(i + 1, j + 1)] * u
  return ((a + (b - a) * v - 128) / 5000) * (race ? circuitScale : 1)
}
