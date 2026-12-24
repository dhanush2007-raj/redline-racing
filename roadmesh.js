import * as T from './vendor/three.module.min.js'
import { elevation } from './elevation.js'

// The route builders supply paired left and right edges. Interpolate across
// the lanes as well so tyre height doesn't diverge from the road mid-span.
export function drapeRoad(geometry, race = false) {
  const width = 9,
    rows = geometry.attributes.position.count / 2
  const indices = []
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const n = attribute.itemSize,
      data = new Float32Array(rows * width * n)
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < width; j++) {
        const t = j / (width - 1)
        for (let k = 0; k < n; k++) {
          const a = i * 2 * n + k
          data[(i * width + j) * n + k] = attribute.array[a] * (1 - t) + attribute.array[a + n] * t
        }
      }
    geometry.setAttribute(name, new T.BufferAttribute(data, n))
  }
  const pos = geometry.attributes.position
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, pos.getY(i) + elevation(pos.getX(i), pos.getZ(i), race))
    if (i >= width && i % width) indices.push(i - width - 1, i - width, i - 1, i - 1, i - width, i)
  }
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
}
