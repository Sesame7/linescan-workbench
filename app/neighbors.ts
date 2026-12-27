import { check } from './model.ts'

export type YieldWork = (fraction: number) => Promise<void>
export const unpaced: YieldWork = async () => {}
/** Point ids laid out in a balanced k-d tree. Each subtree is a half-open interval.
 * Every coordinate stays in Float64, including survey coordinates with a large origin. */
export class Neighborhood {
  private xyz: Float64Array
  private ids: Int32Array
  private axis: Uint8Array
  private dimensions: 2 | 3
  private empty?: Uint8Array
  private bins: number[] = []
  private x = 0
  private y = 0
  private z = 0
  private limit = 0
  private need = 0
  private seed = 0
  private stack?: Int32Array
  private classes?: Int8Array
  private write = 0
  private boxes?: Float64Array
  private found = -1
  private best = Infinity
  private constructor(xyz: Float64Array, ids: Int32Array, dim: 2 | 3) {
    this.xyz = xyz
    this.ids = ids
    this.axis = new Uint8Array(ids.length)
    this.dimensions = dim
  }
  static async build(
    xyz: Float64Array,
    dim: 2 | 3 = 3,
    yieldWork: YieldWork = unpaced,
    include?: Int8Array,
    boxes = false,
  ) {
    let count = 0
    const ids = new Int32Array(xyz.length / 3)
    for (let i = 0; i < ids.length; i++) if (!include || include[i]) ids[count++] = i
    const index = new Neighborhood(xyz, ids.subarray(0, count), dim)
    if (boxes) index.boxes = new Float64Array(6 * Math.ceil(count / 16))
    // Split the top of the tree breadth-first so long builds can yield between blocks.
    let ranges = [0, count],
      done = 0
    const total = Math.max(1, Math.ceil(Math.log2(count + 1)))
    for (let depth = 0; ranges.length; depth++) {
      const next: number[] = []
      for (let k = 0; k < ranges.length; k += 2) {
        const a = ranges[k],
          b = ranges[k + 1]
        if (b <= a) continue
        if (b - a < 4096) {
          index.branch(a, b)
          done += b - a
        } else {
          const mid = index.divide(a, b)
          next.push(a, mid, mid + 1, b)
          done++
        }
        if ((k & 15) === 0) await yieldWork(Math.max(done / count, depth / total))
      }
      ranges = next
    }
    return index
  }
  private branch(a: number, b: number) {
    if (b - a <= 1) return
    const mid = this.divide(a, b)
    this.branch(a, mid)
    this.branch(mid + 1, b)
  }
  private divide(a: number, b: number) {
    const p = this.xyz,
      ids = this.ids
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity,
      z0 = Infinity,
      z1 = -Infinity
    for (let k = a; k < b; k++) {
      const i = 3 * ids[k],
        x = p[i],
        y = p[i + 1],
        z = p[i + 2]
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
      z0 = Math.min(z0, z)
      z1 = Math.max(z1, z)
    }
    const d =
      this.dimensions === 3 && z1 - z0 > Math.max(x1 - x0, y1 - y0) ? 2 : x1 - x0 >= y1 - y0 ? 0 : 1
    const m = (a + b) >> 1
    this.axis[m] = d
    if (this.boxes && b - a >= 32) {
      // A subtree with >=32 points has its median at least 16 indices
      // from either boundary pivot, so retained nodes have distinct slots.
      const o = 6 * (m >> 4),
        bb = this.boxes
      bb[o] = x0
      bb[o + 1] = x1
      bb[o + 2] = y0
      bb[o + 3] = y1
      bb[o + 4] = z0
      bb[o + 5] = z1
    }
    // Three-way partition keeps grid lines and repeated coordinates balanced.
    for (let tries = 0; a + 1 < b; tries++) {
      if (tries > 32) {
        ids.subarray(a, b).sort((i, j) => p[3 * i + d] - p[3 * j + d])
        break
      }
      const first = p[ids[a] * 3 + d],
        last = p[ids[b - 1] * 3 + d],
        middle = p[ids[(a + b) >> 1] * 3 + d]
      const pivot = Math.max(Math.min(first, last), Math.min(Math.max(first, last), middle))
      let lo = a,
        hi = b,
        k = a
      while (k < hi) {
        const v = ids[k],
          coord = p[3 * v + d]
        if (coord < pivot) {
          ids[k++] = ids[lo]
          ids[lo++] = v
        } else if (coord > pivot) {
          ids[k] = ids[--hi]
          ids[hi] = v
        } else k++
      }
      if (m < lo) b = lo
      else if (m >= hi) a = hi
      else break
    }
    return m
  }
  private at(id: number) {
    this.seed = id
    this.x = this.xyz[3 * id]
    this.y = this.xyz[3 * id + 1]
    this.z = this.xyz[3 * id + 2]
  }
  private gap(i: number, d: number) {
    return this.xyz[i + d] - (d === 0 ? this.x : d === 1 ? this.y : this.z)
  }
  private distance2(i: number) {
    const x = this.xyz[i] - this.x,
      y = this.xyz[i + 1] - this.y,
      z = this.dimensions === 3 ? this.xyz[i + 2] - this.z : 0
    return x * x + y * y + z * z
  }
  /** Median distance to the fourth noncoincident neighbor over an even sample.
   * This is used for proposed settings only. All subsequent radius tests are exact. */
  spacing() {
    const n = this.ids.length,
      distances: number[] = []
    const k = Math.min(4, Math.max(1, n - 1))
    const seen = new Map<string, number>()
    this.bins = new Array(k)
    for (let i = 0; i < n; i += Math.max(1, Math.ceil(n / 1600))) {
      this.at(this.ids[i])
      const key = this.x + '/' + this.y + '/' + this.z
      if (seen.has(key)) {
        distances.push(seen.get(key)!)
        continue
      }
      this.bins.fill(Infinity)
      this.nearest(0, n)
      const d = this.bins.findLast(Number.isFinite)
      if (d !== undefined) {
        const length = Math.sqrt(d)
        seen.set(key, length)
        distances.push(length)
      }
    }
    check(distances.length, '点位重合，无法估计间距')
    distances.sort((a, b) => a - b)
    return distances[distances.length >> 1]
  }
  private nearest(a: number, b: number) {
    if (a >= b) return
    const m = (a + b) >> 1,
      i = 3 * this.ids[m],
      d = this.gap(i, this.axis[m])
    const v = this.distance2(i),
      bins = this.bins,
      k = bins.length - 1
    if (v > 0 && v < bins[k]) {
      let j = k
      while (j > 0 && bins[j - 1] > v) {
        bins[j] = bins[j - 1]
        j--
      }
      bins[j] = v
    }
    if (d >= 0) this.nearest(a, m)
    else this.nearest(m + 1, b)
    if (d * d < bins[k]) {
      if (d >= 0) this.nearest(m + 1, b)
      else this.nearest(a, m)
    }
  }
  /** Exact nearest point to an arbitrary query, including zero distances.
   * Bounding boxes prune entire sheets for points far outside the scan. */
  closest(x: number, y: number, z: number) {
    this.x = x
    this.y = y
    this.z = z
    this.found = -1
    this.best = Infinity
    if (this.ids.length) this.findClosest(0, this.ids.length)
    return this.found
  }
  get squared() {
    return this.best
  }
  private findClosest(a: number, b: number) {
    const m = (a + b) >> 1
    const bb = this.boxes
    if (bb && b - a >= 32) {
      const o = 6 * (m >> 4)
      const dx = Math.max(0, bb[o] - this.x, this.x - bb[o + 1])
      const dy = Math.max(0, bb[o + 2] - this.y, this.y - bb[o + 3])
      const dz = this.dimensions === 3 ? Math.max(0, bb[o + 4] - this.z, this.z - bb[o + 5]) : 0
      if (dx * dx + dy * dy + dz * dz >= this.best) return
    }
    const id = this.ids[m],
      i = 3 * id,
      v = this.distance2(i)
    if (v < this.best) {
      this.best = v
      this.found = id
      if (v === 0) return
    }
    const d = this.gap(i, this.axis[m])
    if (d >= 0) {
      if (m > a) this.findClosest(a, m)
      if (m + 1 < b && d * d < this.best) this.findClosest(m + 1, b)
    } else {
      if (m + 1 < b) this.findClosest(m + 1, b)
      if (m > a && d * d < this.best) this.findClosest(a, m)
    }
  }
  /** Count neighbors of a source point, excluding itself. Avoid building neighbor arrays. */
  supported(id: number, radius: number, count: number) {
    this.at(id)
    this.limit = radius * radius
    this.need = count
    this.visit(0, this.ids.length)
    return this.need === 0
  }
  private visit(a: number, b: number) {
    if (a >= b || !this.need) return
    const m = (a + b) >> 1,
      id = this.ids[m],
      i = 3 * id,
      d = this.gap(i, this.axis[m])
    if (id !== this.seed && this.distance2(i) <= this.limit) {
      this.need--
      if (!this.need) return
    }
    if (d >= 0) this.visit(a, m)
    else this.visit(m + 1, b)
    if (this.need && d * d <= this.limit) {
      if (d >= 0) this.visit(m + 1, b)
      else this.visit(a, m)
    }
  }
  /** Connected components by radius flood. Popped points are retired once.
   * Mark empty branches, so large radii do not create quadratic edge lists. */
  async components(kind: Int8Array, radius: number, labels: Int32Array, yieldWork: YieldWork = unpaced) {
    this.empty = new Uint8Array(this.ids.length)
    const stack = (this.stack = new Int32Array(this.ids.length))
    this.classes = kind
    this.limit = radius * radius
    let label = 0,
      visited = 0
    for (let i = 0; i < kind.length; i++) {
      if (!kind[i] || labels[i]) continue
      this.at(i)
      this.write = 0
      this.flood(0, this.ids.length)
      ++label
      for (let j = 0; j < this.write; j++) {
        const v = stack[j]
        labels[v] = label
        this.at(v)
        this.flood(0, this.ids.length)
        if ((++visited & 8191) === 0) await yieldWork(visited / stack.length)
      }
    }
    return label
  }
  private flood(a: number, b: number): boolean {
    if (a >= b) return true
    const m = (a + b) >> 1
    // In projection space a recess and a protrusion may occupy exactly the same XY.
    // An exhausted subtree on one side must not be rescanned while the other side remains.
    const bit = this.classes![this.seed] > 0 ? 1 : 2
    if (this.empty![m] & bit) return true
    const n = this.ids[m],
      id = n < 0 ? ~n : n,
      i = 3 * id,
      d = this.gap(i, this.axis[m])
    if (n >= 0 && this.classes![id] === this.classes![this.seed] && this.distance2(i) <= this.limit) {
      this.stack![this.write++] = id
      this.ids[m] = ~id
    }
    const l = (d >= 0 || d * d <= this.limit) && this.flood(a, m)
    const r = (d <= 0 || d * d <= this.limit) && this.flood(m + 1, b)
    if (l && r && (this.ids[m] < 0 || this.classes![id] !== this.classes![this.seed])) {
      this.empty![m] |= bit
      return true
    }
    return false
  }
}
