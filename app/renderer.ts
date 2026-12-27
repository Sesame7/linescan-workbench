import { clamp, check } from './model.ts'
import type { Pose } from './camera.ts'
import { depthPass, shadeDepth } from './depth-light.ts'

const vertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 tint;
uniform vec3 uAxis, vAxis, depthAxis;
uniform vec2 offset, extent;
uniform float size;
out vec3 color;
void main(){
  vec3 view=vec3(dot(position,uAxis),dot(position,vAxis),dot(position,depthAxis));
  gl_Position=vec4(offset+extent*view.xy,-view.z,1.);
  gl_PointSize=size;
  color=tint;
}`
const fragment = `#version 300 es
precision highp float;
in vec3 color;
uniform bool mesh;
out vec4 pixel;
void main(){
  if(mesh){pixel=vec4(color,1.);return;}
  vec2 disp=gl_PointCoord*2.-1.;
  float rr=dot(disp,disp);
  if(rr>1.)discard;
  pixel=vec4(color,1.);
}`

interface Renderer {
  update: (positions: Float32Array, colors: Uint8Array, faces?: Uint32Array) => void
  draw: (pose: Pose, shaded?: boolean) => void
  settle?: () => void
  destroy: () => void
}
export function renderer(el: HTMLCanvasElement): Renderer {
  const gl = el.getContext('webgl2', { alpha: true, antialias: false, preserveDrawingBuffer: true })
  return gl ? hardware(el, gl) : software(el)
}
function shaders(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram()!
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const sh = gl.createShader(type)!
    gl.shaderSource(sh, source)
    gl.compileShader(sh)
    check(gl.getShaderParameter(sh, gl.COMPILE_STATUS), '显卡无法编译点云着色器')
    gl.attachShader(program, sh)
    gl.deleteShader(sh)
  }
  gl.linkProgram(program)
  check(gl.getProgramParameter(program, gl.LINK_STATUS), '显卡无法运行点云视图')
  return program
}
function hardware(c: HTMLCanvasElement, gl: WebGL2RenderingContext): Renderer {
  const program = shaders(gl, vertex, fragment)
  const light = depthPass(gl, shaders)
  const loc = (name: string) => gl.getUniformLocation(program, name)
  const uniforms = ['uAxis', 'vAxis', 'depthAxis', 'offset', 'extent', 'size'].map(loc)
  const triangles = loc('mesh')
  const buffers = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer()]
  let indices: Uint32Array | undefined
  let count = 0
  gl.useProgram(program)
  gl.enable(gl.DEPTH_TEST)
  gl.depthFunc(gl.LESS)
  gl.clearColor(0, 0, 0, 0)
  return {
    update(positions, colors, faces) {
      count = positions.length / 3
      gl.useProgram(program)
      for (const [i, data] of [positions, colors].entries()) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffers[i])
        gl.bufferData(gl.ARRAY_BUFFER, data as BufferSource, gl.STATIC_DRAW)
        gl.vertexAttribPointer(i, 3, i ? gl.UNSIGNED_BYTE : gl.FLOAT, i === 1, 0, 0)
        gl.enableVertexAttribArray(i)
      }
      if (faces !== indices) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[2])
        gl.bufferData(
          gl.ELEMENT_ARRAY_BUFFER,
          (faces ?? new Uint32Array()) as BufferSource,
          gl.STATIC_DRAW,
        )
        indices = faces
      }
    },
    draw(pose, shaded) {
      const { matrix: m, w, h, cx, cy, size, scale } = pose
      const dpr = clamp(devicePixelRatio, 1, 2)
      const width = Math.max(1, Math.round(w * dpr)),
        height = Math.max(1, Math.round(h * dpr))
      if (width !== c.width || height !== c.height) {
        c.width = width
        c.height = height
      }
      gl.viewport(0, 0, width, height)
      const lighting = shaded && light.start(width, height)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.useProgram(program)
      for (let i = 0; i < 3; i++) gl.uniform3f(uniforms[i], m[i * 3], m[i * 3 + 1], m[i * 3 + 2])
      gl.uniform2f(uniforms[3], (cx * 2) / w - 1, 1 - (cy * 2) / h)
      gl.uniform2f(uniforms[4], (scale * 2) / w, (scale * 2) / h)
      gl.uniform1f(uniforms[5], size * dpr)
      gl.uniform1i(triangles, indices ? 1 : 0)
      if (indices) gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0)
      else gl.drawArrays(gl.POINTS, 0, count)
      if (lighting) light.finish(scale, dpr)
    },
    destroy() {
      light.destroy()
      for (const b of buffers) gl.deleteBuffer(b)
      gl.useProgram(null)
      gl.deleteProgram(program)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      // Disposed canvases are replaced, never reused. Release the browser's
      // limited pool of WebGL contexts instead of waiting for garbage collection.
      if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

/** Orthographic screen-space rasterizer for offline browsers without WebGL.
 * A depth buffer, not painter order, decides which measured surface is visible. */
export function drawTriangles(
  w: number,
  h: number,
  p: Float32Array,
  faces: Uint32Array,
  colors: Uint8Array,
  depth: Float32Array,
  pixels: Uint8ClampedArray,
) {
  for (let t = 0; t < faces.length; t += 3) {
    const a = faces[t] * 3,
      b = faces[t + 1] * 3,
      c = faces[t + 2] * 3
    const x0 = p[a],
      x1 = p[b],
      x2 = p[c],
      y0 = p[a + 1],
      y1 = p[b + 1],
      y2 = p[c + 1]
    const left = Math.max(0, Math.ceil(Math.min(x0, x1, x2))),
      right = Math.min(w - 1, Math.floor(Math.max(x0, x1, x2)))
    if (right < left) continue
    const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2))),
      bottom = Math.min(h - 1, Math.floor(Math.max(y0, y1, y2)))
    if (bottom < top) continue
    const dx = x1 - x0,
      dy = y1 - y0,
      ex = x2 - x0,
      ey = y2 - y0
    const det = dx * ey - dy * ex
    if (Math.abs(det) < 1e-12) continue
    const du = ey / det,
      dv = -dy / det,
      mu = -ex / det,
      mv = dx / det
    for (let y = top; y <= bottom; y++) {
      let u = (left - x0) * du + (y - y0) * mu,
        v = (left - x0) * dv + (y - y0) * mv
      for (let x = left, k = y * w + left; x <= right; x++, k++, u += du, v += dv) {
        const f = 1 - u - v
        if (u < -1e-7 || v < -1e-7 || f < -1e-7) continue
        const z = f * p[a + 2] + u * p[b + 2] + v * p[c + 2]
        if (z <= depth[k]) continue
        depth[k] = z
        const off = k * 4
        for (let j = 0; j < 3; j++)
          pixels[off + j] = f * colors[a + j] + u * colors[b + j] + v * colors[c + j]
        pixels[off + 3] = 255
      }
    }
  }
}
function software(c: HTMLCanvasElement): Renderer {
  const ctx = c.getContext('2d')!
  let pixels: ImageData, depth: Float32Array
  let pos: Float32Array, colors: Uint8Array
  let faces: Uint32Array | undefined
  let projected = new Float32Array()
  let previous = -Infinity,
    cost = 0,
    timer: number | undefined,
    lastScale = 1
  const cancel = () => {
    if (timer !== undefined) window.clearTimeout(timer)
    timer = undefined
  }
  const light = () => {
    cancel()
    const start = performance.now()
    shadeDepth(depth, pixels.data, c.width, c.height, lastScale)
    cost = performance.now() - start
    ctx.putImageData(pixels, 0, 0)
  }
  // Keep panning responsive on software-only machines. An export can
  // explicitly finish a deferred pass before copying the canvas.
  const present = (shaded: boolean | undefined, scale: number) => {
    lastScale = scale
    const defer = shaded && cost > 7 && performance.now() - previous < 130
    if (shaded && !defer) light()
    else {
      ctx.putImageData(pixels, 0, 0)
      if (defer) timer = window.setTimeout(light, 100)
    }
    previous = performance.now()
  }
  return {
    settle() {
      if (timer !== undefined) light()
    },
    update(p, co, indices) {
      pos = p
      colors = co
      faces = indices
      if (faces && projected.length !== p.length) projected = new Float32Array(p.length)
    },
    draw(pose, shaded) {
      cancel()
      const { matrix: m, w, h, cx, cy, size, scale } = pose
      if (c.width !== w || c.height !== h || !pixels) {
        c.width = w
        c.height = h
        pixels = ctx.createImageData(w, h)
        depth = new Float32Array(w * h)
      }
      depth.fill(-Infinity)
      const out = new Uint32Array(pixels.data.buffer)
      out.fill(0)
      if (faces) {
        for (let i = 0; i < pos.length; i += 3) {
          const x = pos[i],
            y = pos[i + 1],
            z = pos[i + 2]
          projected[i] = cx + scale * (x * m[0] + y * m[1] + z * m[2]) - 0.5
          projected[i + 1] = cy - scale * (x * m[3] + y * m[4] + z * m[5]) - 0.5
          projected[i + 2] = x * m[6] + y * m[7] + z * m[8]
        }
        drawTriangles(w, h, projected, faces, colors, depth, pixels.data)
        present(shaded, scale)
        return
      }
      const radius = Math.max(1, Math.floor(size / 2)),
        stamps: number[] = []
      for (let j = -radius; j <= radius; j++)
        for (let i = -radius; i <= radius; i++)
          if (i * i + j * j <= radius * radius) stamps.push(j * w + i)
      for (let i = 0; i < pos.length; i += 3) {
        const px = pos[i],
          py = pos[i + 1],
          pz = pos[i + 2]
        const u = Math.round(cx + scale * (px * m[0] + py * m[1] + pz * m[2]))
        const v = Math.round(cy - scale * (px * m[3] + py * m[4] + pz * m[5]))
        if (u < radius || v < radius || u >= w - radius || v >= h - radius) continue
        const z = px * m[6] + py * m[7] + pz * m[8],
          idx = v * w + u
        const color = 0xff000000 | (colors[i + 2] << 16) | (colors[i + 1] << 8) | colors[i]
        for (let j = 0; j < stamps.length; j++) {
          const k = idx + stamps[j]
          if (depth[k] < z) {
            depth[k] = z
            out[k] = color
          }
        }
      }
      present(shaded, scale)
    },
    destroy() {
      cancel()
      ctx.clearRect(0, 0, c.width, c.height)
    },
  }
}
