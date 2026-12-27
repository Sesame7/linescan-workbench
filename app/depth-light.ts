import { clamp } from './model.ts'

// Orthographic depth differences in screen pixels. Opposing samples cancel
// the slope of a plane. A local trough receives less light than its rim.
function contrast(z: Float32Array, i: number, w: number, r: number, scale: number) {
  const center = z[i],
    v = scale / r
  const a = z[i - r],
    b = z[i + r],
    c = z[i - r * w],
    d = z[i + r * w]
  const left = a === -Infinity ? 0 : clamp((a - center) * v, -1.5, 1.5)
  const right = b === -Infinity ? 0 : clamp((b - center) * v, -1.5, 1.5)
  const up = c === -Infinity ? 0 : clamp((c - center) * v, -1.5, 1.5)
  const down = d === -Infinity ? 0 : clamp((d - center) * v, -1.5, 1.5)
  const recess = Math.max(0, left + right - 0.38) + Math.max(0, up + down - 0.38)
  return 0.075 * (right - left + down - up) - 0.23 * recess
}

export function shadeDepth(
  z: Float32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  scale: number,
) {
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2, i = y * w + x; x < w - 2; x++, i++) {
      if (z[i] === -Infinity) continue
      const near = contrast(z, i, w, 2, scale)
      const far = x >= 6 && x < w - 6 && y >= 6 && y < h - 6 ? contrast(z, i, w, 6, scale) : near
      const factor = clamp(1 + 0.62 * near + 0.38 * far, 0.48, 1.23)
      const k = 4 * i
      rgba[k] *= factor
      rgba[k + 1] *= factor
      rgba[k + 2] *= factor
    }
  }
}

const vertex = `#version 300 es
void main() {
  vec2 v = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position=vec4(v*2.-1.,0.,1.);
}`
const fragment = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D hues;
uniform highp sampler2D depths;
uniform float scale;
uniform ivec2 radii;
out vec4 pixel;
float slope(ivec2 q, float center, float factor) {
  float z = texelFetch(depths,q,0).r;
  return z >= 1. ? 0. : clamp((center-z)*factor,-1.5,1.5);
}
float contrast(ivec2 p, float z, int r) {
  float v=2.*scale/float(r);
  float l=slope(p-ivec2(r,0),z,v);
  float right=slope(p+ivec2(r,0),z,v);
  float u=slope(p+ivec2(0,r),z,v);
  float d=slope(p-ivec2(0,r),z,v);
  float recess=max(0.,l+right-.38)+max(0.,u+d-.38);
  return .075*(right-l+d-u)-.23*recess;
}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  pixel=texelFetch(hues,p,0);
  ivec2 dist=min(p,textureSize(hues,0)-1-p);
  int margin=min(dist.x,dist.y);
  if(pixel.a==0. || margin<radii.x)return;
  float z=texelFetch(depths,p,0).r;
  float a=contrast(p,z,radii.x);
  float b=margin<radii.y?a:contrast(p,z,radii.y);
  pixel.rgb*=clamp(1.+.62*a+.38*b,.48,1.23);
}`

export type ProgramBuilder = (gl: WebGL2RenderingContext, vert: string, frag: string) => WebGLProgram
/** WebGL2 keeps the depth texture on the GPU. If a target cannot be
 * allocated, leave the original colour draw path usable. */
export function depthPass(gl: WebGL2RenderingContext, build: ProgramBuilder) {
  let program: WebGLProgram | undefined,
    fb: WebGLFramebuffer | null = null
  let color: WebGLTexture | null = null,
    depth: WebGLTexture | null = null
  let w = 0,
    h = 0,
    disabled = false
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  const release = () => {
    gl.deleteTexture(color)
    gl.deleteTexture(depth)
    gl.deleteFramebuffer(fb)
    color = depth = fb = null
  }
  const texture = (isDepth: boolean) => {
    const tex = gl.createTexture()
    if (!tex) return null
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, isDepth ? gl.DEPTH_COMPONENT24 : gl.RGBA8, w, h)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      isDepth ? gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      tex,
      0,
    )
    gl.bindTexture(gl.TEXTURE_2D, null)
    return tex
  }
  return {
    start(width: number, height: number) {
      if (disabled || width > limit || height > limit || width * height > 12_500_000) return false
      try {
        program ??= build(gl, vertex, fragment)
        if (w !== width || h !== height || !fb) {
          release()
          w = width
          h = height
          fb = gl.createFramebuffer()
          if (!fb) throw Error()
          gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
          color = texture(false)
          depth = texture(true)
          if (!depth || !color || gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
            throw Error()
        } else gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
        return true
      } catch {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        release()
        disabled = true
        return false
      }
    },
    finish(scale: number, dpr: number) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.disable(gl.DEPTH_TEST)
      gl.useProgram(program!)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, color)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, depth)
      const uniform = (key: string) => gl.getUniformLocation(program!, key)
      gl.uniform1i(uniform('hues'), 0)
      gl.uniform1i(uniform('depths'), 1)
      gl.uniform1f(uniform('scale'), scale * dpr)
      gl.uniform2i(uniform('radii'), Math.round(2 * dpr), Math.round(6 * dpr))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindTexture(gl.TEXTURE_2D, null)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, null)
      gl.enable(gl.DEPTH_TEST)
    },
    destroy() {
      release()
      if (program) gl.deleteProgram(program)
    },
  }
}
