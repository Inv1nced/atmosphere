const vertex = `
attribute vec2 point;
void main() { gl_Position = vec4(point, 0., 1.); }
`

const fragment = `
precision mediump float;
uniform vec2 size;
uniform vec2 angle;
uniform float radius;
uniform float rimWidth;

float roundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - halfSize + r;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r;
}

float studio(vec2 p) {
  float diagonal = p.x + .64 * p.y;
  float key = exp(-10. * abs(diagonal + .64));
  float strip = exp(-62. * abs(diagonal + .36));
  float farLight = exp(-19. * abs(p.y - .26 * p.x - .64));
  float darkCut = 1. - .82 * smoothstep(.20, .34, abs(p.y + .2 * p.x));
  return .025 + darkCut * (.75 * key + .8 * strip) + .62 * farLight;
}

void main() {
  vec2 p = gl_FragCoord.xy - size / 2.;
  vec2 bounds = size / 2. - 2.;
  float d = roundedBox(p, bounds, radius);
  float mask = (1. - smoothstep(-1., 1., d)) * smoothstep(-rimWidth, -rimWidth + 3., d);
  if (mask < .002) { gl_FragColor = vec4(0.); return; }

  vec2 slope = max(abs(p) - (bounds - radius), 0.) * sign(p);
  vec2 normal = normalize(slope + vec2(.001));
  float depth = clamp(-d / rimWidth, 0., 1.);
  float bevel = sin(depth * 3.14159);
  vec2 uv = p / bounds;
  vec2 reflectUV = uv + normal * (.11 + bevel * .68) + angle;
  float outer = exp(-10. * depth);
  float inner = exp(-26. * abs(depth - .82));
  float light = .12 + .83 * studio(reflectUV);
  float prism = (.035 + .070 * bevel) * smoothstep(.14, .7, abs(normal.x - normal.y));
  vec3 dispersion = vec3(
    studio(reflectUV + normal * prism),
    studio(reflectUV),
    studio(reflectUV - normal * prism)
  );
  vec3 silver = vec3(.87, .92, 1.);
  vec3 glass = mix(vec3(.015, .020, .034), dispersion * silver, .94);
  glass += silver * (outer * light * .85 + inner * .27);
  float alpha = min(.91, .36 + .48 * light + .25 * outer);
  gl_FragColor = vec4(glass, alpha * mask);
}
`

export function mountGlassOptics(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: false })
  if (!gl) return

  function compile(kind: number, source: string) {
    const shader = gl!.createShader(kind)
    if (!shader) return null
    gl!.shaderSource(shader, source)
    gl!.compileShader(shader)
    if (gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) return shader
    gl!.deleteShader(shader)
    return null
  }

  const vs = compile(gl.VERTEX_SHADER, vertex)
  const fs = compile(gl.FRAGMENT_SHADER, fragment)
  const program = gl.createProgram()
  const buffer = gl.createBuffer()
  function dispose() {
    gl!.deleteBuffer(buffer)
    gl!.deleteProgram(program)
    gl!.deleteShader(vs)
    gl!.deleteShader(fs)
  }
  if (!vs || !fs || !program || !buffer) { dispose(); return }
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { dispose(); return }
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const point = gl.getAttribLocation(program, 'point')
  gl.enableVertexAttribArray(point)
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0)
  const size = gl.getUniformLocation(program, 'size')
  const angle = gl.getUniformLocation(program, 'angle')
  const radius = gl.getUniformLocation(program, 'radius')
  const rimWidth = gl.getUniformLocation(program, 'rimWidth')
  let previousX = NaN
  let previousY = NaN

  const resize = () => {
    const scale = Math.min(1.25, window.devicePixelRatio || 1) * .8
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale))
    gl.viewport(0, 0, canvas.width, canvas.height)
    const corner = Number.parseFloat(getComputedStyle(canvas).borderTopLeftRadius) || 36
    gl.uniform2f(size, canvas.width, canvas.height)
    gl.uniform1f(radius, corner * scale)
    gl.uniform1f(rimWidth, Math.max(14, Math.min(42, canvas.clientWidth * .052)) * scale)
    previousX = NaN
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  return {
    draw(x: number, y: number) {
      if (x === previousX && y === previousY) return
      previousX = x
      previousY = y
      gl.uniform2f(angle, y * .026, x * -.026)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    close() { observer.disconnect(); dispose() },
  }
}
