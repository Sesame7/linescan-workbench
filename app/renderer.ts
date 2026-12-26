import { clamp, check } from './model.ts'
import type { Pose } from './camera.ts'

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
out vec4 pixel;
void main(){
  vec2 disp=gl_PointCoord*2.-1.;
  float rr=dot(disp,disp);
  if(rr>1.)discard;
  pixel=vec4(color*(1.025-.08*rr),1.);
}`

interface Renderer {
  update: (positions: Float32Array, colors: Uint8Array) => void
  draw: (pose: Pose) => void
  destroy: () => void
}
export function renderer(el: HTMLCanvasElement): Renderer {
  const gl = el.getContext('webgl2', { alpha: true, antialias: false, preserveDrawingBuffer: true })
  return gl ? hardware(el, gl) : software(el)
}
function hardware(c: HTMLCanvasElement, gl: WebGL2RenderingContext): Renderer {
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
  const loc = (name: string) => gl.getUniformLocation(program, name)
  const uniforms = ['uAxis', 'vAxis', 'depthAxis', 'offset', 'extent', 'size'].map(loc)
  const buffers = [gl.createBuffer(), gl.createBuffer()]
  let count = 0
  gl.useProgram(program)
  gl.enable(gl.DEPTH_TEST)
  gl.depthFunc(gl.LESS)
  gl.clearColor(0, 0, 0, 0)
  return {
    update(positions, colors) {
      count = positions.length / 3
      gl.useProgram(program)
      for (const [i, data] of [positions, colors].entries()) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffers[i])
        gl.bufferData(gl.ARRAY_BUFFER, data as BufferSource, gl.STATIC_DRAW)
        gl.vertexAttribPointer(i, 3, i ? gl.UNSIGNED_BYTE : gl.FLOAT, i === 1, 0, 0)
        gl.enableVertexAttribArray(i)
      }
    },
    draw(pose) {
      const { matrix: m, w, h, cx, cy, size, scale } = pose
      const dpr = clamp(devicePixelRatio, 1, 2)
      const width = Math.max(1, Math.round(w * dpr)),
        height = Math.max(1, Math.round(h * dpr))
      if (width !== c.width || height !== c.height) {
        c.width = width
        c.height = height
      }
      gl.viewport(0, 0, width, height)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.useProgram(program)
      for (let i = 0; i < 3; i++) gl.uniform3f(uniforms[i], m[i * 3], m[i * 3 + 1], m[i * 3 + 2])
      gl.uniform2f(uniforms[3], (cx * 2) / w - 1, 1 - (cy * 2) / h)
      gl.uniform2f(uniforms[4], (scale * 2) / w, (scale * 2) / h)
      gl.uniform1f(uniforms[5], size * dpr)
      gl.drawArrays(gl.POINTS, 0, count)
    },
    destroy() {
      for (const b of buffers) gl.deleteBuffer(b)
      gl.useProgram(null)
      gl.deleteProgram(program)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    },
  }
}
function software(c: HTMLCanvasElement): Renderer {
  const ctx = c.getContext('2d')!
  let pixels: ImageData, depth: Float32Array
  let pos: Float32Array, colors: Uint8Array
  return {
    update(p, co) {
      pos = p
      colors = co
    },
    draw(pose) {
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
      ctx.putImageData(pixels, 0, 0)
    },
    destroy() {
      ctx.clearRect(0, 0, c.width, c.height)
    },
  }
}
