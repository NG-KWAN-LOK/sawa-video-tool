// WebGL2 renderer for the VR player (vr.js). No sphere mesh: one triangle covers the canvas, and for each pixel the
// fragment shader turns the viewing direction into a point of the frame through the equirectangular or fisheye
// projection, inside the shown eye's half of a stereo frame.
(() => {
  "use strict";
  const NS = (globalThis.SawaVR = globalThis.SawaVR || {});

  const VS = `#version 300 es
out vec2 vNdc;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vNdc = p;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

  const FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform mat3 uRot;      // camera to world: x right, y up, z forward
uniform vec2 uTan;      // the screen's half extent on the projection plane, across and up
uniform float uLens;    // 0 rectilinear .. 1 stereographic: the eye point's distance behind the sphere's centre
uniform int uProj;      // 0 equirectangular, 1 fisheye
uniform float uCover;   // equirectangular: horizontal coverage, radians
uniform float uHalfFov; // fisheye: half the lens field of view, radians
uniform vec4 uEye;      // the eye's region of the frame: x, y, w, h
uniform vec4 uCircle;   // fisheye image circle in eye coordinates: cx, cy, rx, ry
uniform vec4 uBounds;   // the eye's region less half a texel, so the other eye never bleeds in
in vec2 vNdc;
out vec4 outColor;
const float PI = 3.141592653589793;
void main() {
  // the ray from (0, 0, -uLens) through the plane point (p, 1) meets the unit sphere at t
  vec2 p = vNdc * uTan;
  float k = 1.0 + uLens, q = dot(p, p);
  float t = (uLens * k + sqrt(k * k + q * (1.0 - uLens * uLens))) / (q + k * k);
  vec3 d = normalize(uRot * vec3(t * p, t * k - uLens));
  vec2 uv;
  if (uProj == 0) {
    uv = vec2(0.5 + atan(d.x, d.z) / uCover, 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI);
    if (uv.x < 0.0 || uv.x > 1.0) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  } else {
    float r = acos(clamp(d.z, -1.0, 1.0)) / uHalfFov; // equidistant fisheye: radius grows with the angle
    if (r > 1.0) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    float l = length(d.xy);
    vec2 dir = l > 1e-6 ? d.xy / l : vec2(0.0);
    uv = vec2(uCircle.x + uCircle.z * r * dir.x, uCircle.y - uCircle.w * r * dir.y);
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  }
  outColor = vec4(textureLod(uTex, clamp(uEye.xy + uv * uEye.zw, uBounds.xy, uBounds.zw), 0.0).rgb, 1.0);
}`;

  const UNIFORMS = ["uTex", "uRot", "uTan", "uLens", "uProj", "uCover", "uHalfFov", "uEye", "uCircle", "uBounds"];
  const rad = (d) => (d * Math.PI) / 180;

  // Camera to video directions, column-major for uRot: yaw about y after pitch about x, then roll about the video's
  // forward axis, which levels a horizon the camera tilted (roll > 0 turns the picture clockwise).
  function viewMatrix(view) {
    const sy = Math.sin(rad(view.yaw)), cy = Math.cos(rad(view.yaw));
    const sp = Math.sin(rad(view.pitch)), cp = Math.cos(rad(view.pitch));
    const sr = Math.sin(rad(view.roll || 0)), cr = Math.cos(rad(view.roll || 0));
    const m = [cy, 0, -sy, -sy * sp, cp, -cy * sp, sy * cp, sp, cy * cp];
    for (let i = 0; i < 9; i += 3) [m[i], m[i + 1]] = [cr * m[i] - sr * m[i + 1], sr * m[i] + cr * m[i + 1]];
    return m;
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.onRestored = null;
      canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
      canvas.addEventListener("webglcontextrestored", () => {
        this.init();
        this.onRestored?.();
      });
      this.gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
      if (!this.gl) throw new Error("WebGL2 is not available");
      this.init();
    }

    init() {
      const gl = this.gl;
      const prog = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
        gl.attachShader(prog, s);
      }
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "link");
      this.prog = prog;
      this.loc = Object.fromEntries(UNIFORMS.map((u) => [u, gl.getUniformLocation(prog, u)]));
      this.vao = gl.createVertexArray();
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      this.texW = this.texH = 0;
    }

    // Copies the video's current frame into the texture. Throws a SecurityError for a video WebGL may not read.
    upload(video) {
      const gl = this.gl;
      let src = video, w = video.videoWidth, h = video.videoHeight;
      if (!w || !h || gl.isContextLost()) return;
      if (Math.max(w, h) > this.maxTex) {
        // above the GPU's texture limit: shrink through a 2D canvas
        const s = this.maxTex / Math.max(w, h);
        w = Math.floor(w * s);
        h = Math.floor(h * s);
        this.shrink ||= document.createElement("canvas");
        if (this.shrink.width !== w || this.shrink.height !== h) Object.assign(this.shrink, { width: w, height: h });
        this.shrink.getContext("2d").drawImage(video, 0, 0, w, h);
        src = this.shrink;
      }
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      this.texW = w;
      this.texH = h;
    }

    // view: { yaw, pitch, fov, roll } in degrees, fov vertical (horizontal on a portrait canvas).
    // format: { proj: "360" | "180" | "fisheye", fishFov, layout, eye, circle } from detect().
    draw(view, format) {
      const gl = this.gl, c = this.canvas;
      if (gl.isContextLost()) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(1, Math.round(c.clientWidth * dpr)), ch = Math.max(1, Math.round(c.clientHeight * dpr));
      if (c.width !== cw || c.height !== ch) Object.assign(c, { width: cw, height: ch });
      gl.viewport(0, 0, cw, ch);
      if (!this.texW) {
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return;
      }
      const aspect = cw / ch;
      // rectilinear (a true camera, straight lines) up to 100°; wider, blend to stereographic so the edges do not stretch
      const lens = Math.min(Math.max((view.fov - 100) / 20, 0), 1), half = rad(view.fov) / 2;
      let ty = ((1 + lens) * Math.sin(half)) / (Math.cos(half) + lens); // where the half fov lands on the plane

      if (aspect < 1) ty /= aspect;
      const e = NS.eyeRect(format.layout, format.eye);
      const hx = 0.5 / this.texW, hy = 0.5 / this.texH;
      const k = format.circle || { cx: 0.5, cy: 0.5, rx: 0.5, ry: 0.5 };
      const L = this.loc;
      gl.useProgram(this.prog);
      gl.bindVertexArray(this.vao);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.uniform1i(L.uTex, 0);
      gl.uniformMatrix3fv(L.uRot, false, viewMatrix(view));
      gl.uniform2f(L.uTan, ty * aspect, ty);
      gl.uniform1f(L.uLens, lens);
      gl.uniform1i(L.uProj, format.proj === "fisheye" ? 1 : 0);
      gl.uniform1f(L.uCover, rad(format.proj === "360" ? 360 : 180));
      gl.uniform1f(L.uHalfFov, rad(format.fishFov || 180) / 2);
      gl.uniform4f(L.uEye, e.x, e.y, e.w, e.h);
      gl.uniform4f(L.uCircle, k.cx, k.cy, k.rx, k.ry);
      gl.uniform4f(L.uBounds, e.x + hx, e.y + hy, e.x + e.w - hx, e.y + e.h - hy);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    dispose() {
      this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }

  NS.Renderer = Renderer;
  NS.viewMatrix = viewMatrix;
})();
