/* set.js — the room at the top of the page, drawn with WebGL2: a phone, a PC monitor and a
   TV on a dotted floor, lit by their own screens. Units are CSS pixels with y pointing down
   and z toward the viewer, the same space the camera numbers in stage.js are written in.
   Screens are 2D canvases (screens.js) uploaded as textures only when they change; the
   phone's sphere is drawn here as points, so it can turn every frame for free. */

export const P = 1400; // focal length, px
export const FLOOR = 400;

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

// Each device: where it stands, its shell, its screen (w, h, corner, centre offset y) and
// the light its screen throws on the floor in front of it.
export const DEVICES = {
  tv: {
    at: [760, -100, -1650, -28],
    w: 1320, h: 760, rad: 10, depth: 18, edge: 3,
    shell: "#08090a", side: "#3a3b3f", back: "#2d2e31",
    screen: [1296, 736, 3, 0],
    glow: [1900, 980, 420], shadow: [1500, 380],
  },
  pc: {
    at: [-470, -50, -1250, 32],
    w: 960, h: 590, rad: 16, depth: 20, edge: 4,
    shell: "#101113", side: "#9d988e", back: "#c9c4ba",
    screen: [932, 514, 4, -24],
    glow: [1400, 760, 330], shadow: [820, 330],
  },
  phone: {
    at: [0, 30, 0, 0],
    w: 320, h: 668, rad: 50, depth: 12, edge: 5,
    shell: "#0d0e10", side: "#8a8c92", back: "#2a2b2e",
    screen: [300, 648, 40, 0],
    glow: [640, 420, 120], shadow: [360, 140],
  },
};

/* ---------- matrices (column-major, CSS rotation conventions) ---------- */

const I = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  return o;
}
const T = (x, y, z) => {
  const m = I();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};
const rad = (deg) => (deg * Math.PI) / 180;
function RY(deg) {
  const m = I(),
    c = Math.cos(rad(deg)),
    s = Math.sin(rad(deg));
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}
function RX(deg) {
  const m = I(),
    c = Math.cos(rad(deg)),
    s = Math.sin(rad(deg));
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}
function RZ(deg) {
  const m = I(),
    c = Math.cos(rad(deg)),
    s = Math.sin(rad(deg));
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}
const chain = (...ms) => ms.reduce(mul);

// The camera: look at t from distance d, turned by yaw then pitch, with the target drawn
// at (X, Y) on a W×H canvas. Same projection the CSS version used (perspective P).
export function viewProj(tx, ty, tz, d, yaw, pitch, X, Y, W, H) {
  const n = 40,
    f = 30000,
    p = new Float32Array(16);
  p[0] = (2 * P) / W;
  p[5] = (-2 * P) / H;
  p[8] = -((2 * X) / W - 1);
  p[9] = (2 * Y) / H - 1;
  p[10] = -(f + n) / (f - n);
  p[11] = -1;
  p[14] = (-2 * f * n) / (f - n);
  return mul(p, chain(T(0, 0, -d), RX(pitch), RY(yaw), T(-tx, -ty, -tz)));
}
// Where the eye is, in world space (for rim light).
function eye(tx, ty, tz, d, yaw, pitch) {
  const a = rad(yaw),
    b = rad(pitch);
  // inverse rotation of (0, 0, d): transpose of RX then RY
  const y1 = Math.sin(b) * d,
    z1 = Math.cos(b) * d;
  return [tx - Math.sin(a) * z1, ty + y1, tz + Math.cos(a) * z1];
}

/* ---------- meshes ---------- */

// A rounded slab: a rounded rectangle w×h (front at z = 0) extruded back by `depth`, with
// its edges rounded by `e`. Vertices: position, normal, and the normal's z in the slab's own
// space (front / side / back pick the shell, side and back colours).
function slab(w, h, r, depth, e, seg = 8, ring = 4) {
  r = Math.max(r, e + 0.5);
  const outline = [];
  const corners = [
    [w / 2 - r, h / 2 - r, 0],
    [-(w / 2 - r), h / 2 - r, 90],
    [-(w / 2 - r), -(h / 2 - r), 180],
    [w / 2 - r, -(h / 2 - r), 270],
  ];
  for (const [cx, cy, a0] of corners)
    for (let i = 0; i <= seg; i++) {
      const a = rad(a0 + (90 * i) / seg);
      outline.push([cx, cy, Math.cos(a), Math.sin(a)]);
    }
  const v = [],
    idx = [];
  const put = (x, y, z, nx, ny, nz) => v.push(x, y, z, nx, ny, nz) - 1;
  // profile: front bevel 0..90°, back bevel 90..180°
  const prof = [];
  for (let i = 0; i <= ring; i++) prof.push([(90 * i) / ring, 0]);
  for (let i = 0; i <= ring; i++) prof.push([90 + (90 * i) / ring, 1]);
  const rings = prof.map(([deg, back]) => {
    const t = rad(deg),
      s = Math.sin(t),
      c = Math.cos(t);
    const z = back ? -depth + e * (1 + c) : -e * (1 - c);
    const base = v.length / 6;
    for (const [cx, cy, nx, ny] of outline) put(cx + nx * (r - e + e * s), cy + ny * (r - e + e * s), z, nx * s, ny * s, c);
    return base;
  });
  const n = outline.length;
  const front = v.length / 6;
  put(0, 0, 0, 0, 0, 1);
  const back = v.length / 6;
  put(0, 0, -depth, 0, 0, -1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(front, rings[0] + i, rings[0] + j);
    idx.push(back, rings.at(-1) + j, rings.at(-1) + i);
    for (let k = 0; k + 1 < rings.length; k++) {
      const a = rings[k],
        b = rings[k + 1];
      idx.push(a + i, b + i, b + j, a + i, b + j, a + j);
    }
  }
  return { v: new Float32Array(v), i: new Uint16Array(idx) };
}

// Unit sphere (Fibonacci points) plus two dotted rings, as in the app's home screen.
function spherePoints() {
  const pts = [];
  for (let i = 0; i < 560; i++) {
    const y = 1 - (i / 559) * 2,
      r = Math.sqrt(1 - y * y),
      a = i * 2.399963;
    pts.push(Math.cos(a) * r, y, Math.sin(a) * r, 0);
  }
  for (const [ring, n] of [
    [1.42, 110],
    [1.7, 140],
  ])
    for (let i = 0; i < n; i++) if (i % 11 > 2) pts.push(ring, (i / n) * Math.PI * 2, 0, 1);
  return new Float32Array(pts);
}

/* ---------- shaders ---------- */

const ROUND = `
float sdRound(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r;
}`;

const SH = {
  body: [
    `#version 300 es
    in vec3 aPos; in vec3 aNor;
    uniform mat4 uVP, uM;
    out vec3 vPos, vNor; out float vFace;
    void main() {
      vec4 w = uM * vec4(aPos, 1.);
      vPos = w.xyz; vNor = mat3(uM) * aNor; vFace = aNor.z;
      gl_Position = uVP * w;
    }`,
    `#version 300 es
    precision highp float;
    in vec3 vPos, vNor; in float vFace;
    uniform vec3 uShell, uSide, uBack, uEye;
    uniform vec3 uLP[3], uLC[3], uLN[3];
    uniform float uAmb, uKey;
    out vec4 o;
    void main() {
      vec3 n = normalize(vNor);
      vec3 base = mix(uSide, uShell, smoothstep(.55, .95, vFace));
      base = mix(base, uBack, smoothstep(-.55, -.95, vFace));
      vec3 L = normalize(vec3(-.35, -.85, .45));
      vec3 V = normalize(uEye - vPos);
      float dif = max(dot(n, L), 0.);
      float rim = pow(1. - max(dot(n, V), 0.), 3.);
      vec3 c = base * (uAmb + uKey * dif) + rim * .05;
      for (int i = 0; i < 3; i++) {
        vec3 d = uLP[i] - vPos;
        float r = length(d);
        float f = max(dot(n, d / r), 0.) / (1. + r * r / 810000.);
        f *= clamp((120. - dot(uLN[i], d)) / 80., 0., 1.); // a screen lights only what's in front of it
        c += uLC[i] * f * (base * 1.4 + .04);
      }
      o = vec4(c, 1.);
    }`,
  ],
  // a flat rounded rectangle: the screens (textured) and their halos
  quad: [
    `#version 300 es
    in vec2 aUV;
    uniform mat4 uVP, uM; uniform vec2 uSize;
    out vec2 vUV;
    void main() { vUV = aUV; gl_Position = uVP * uM * vec4((aUV - .5) * uSize, 0., 1.); }`,
    `#version 300 es
    precision highp float;
    in vec2 vUV;
    uniform sampler2D uTex;
    uniform vec2 uSize, uInner; uniform float uRad, uHalo; uniform vec3 uCol; uniform float uA;
    out vec4 o;
    ${ROUND}
    void main() {
      vec2 p = (vUV - .5) * uSize;
      if (uHalo > 0.) {
        // glow around the screen: a box-shadow with a 24px spread and a wide blur
        float d = sdRound(p, uInner * .5, uRad);
        float a = d < 0. ? 0. : uA * exp(-pow(max(d - 24., 0.), 2.) / (2. * uHalo * uHalo));
        o = vec4(uCol * a, a);
        return;
      }
      float d = sdRound(p, uSize * .5, uRad);
      float a = clamp(.5 - d / max(fwidth(d), 1e-4), 0., 1.);
      vec4 t = texture(uTex, vUV);
      o = vec4(t.rgb * a, a);
    }`,
  ],
  floor: [
    `#version 300 es
    in vec2 aUV;
    uniform mat4 uVP;
    out vec2 vP;
    void main() {
      vP = vec2(-3600., -4800.) + aUV * vec2(7200., 7200.);
      gl_Position = uVP * vec4(vP.x, ${FLOOR}., vP.y, 1.);
    }`,
    `#version 300 es
    precision highp float;
    in vec2 vP;
    uniform vec3 uInk;
    uniform vec4 uL[3], uLS[3], uS[3], uSS[3], uPool;
    uniform vec3 uLC[3];
    out vec4 o;
    float ell(vec2 p, vec4 c, vec2 h) {
      vec2 d = p - c.xy;
      return length(vec2(dot(d, vec2(c.z, -c.w)), dot(d, vec2(c.w, c.z))) / h);
    }
    void main() {
      // dots every 60px, fading out with distance and once they're smaller than a pixel
      vec2 q = mod(vP + 1500., 60.) - 30.;
      float dd = length(q);
      float fp = length(fwidth(vP));
      float dots = 1. - smoothstep(2.6 - fp * .5, 3.4 + fp * .5, dd);
      dots *= (1. - smoothstep(4., 14., fp)) * .42;
      dots *= 1. - clamp((length(vP - vec2(0., -1000.)) / 1500. - .3) / .7, 0., 1.);
      vec4 acc = vec4(uInk * dots, dots);
      for (int i = 0; i < 3; i++) {
        float r = ell(vP, uS[i], uSS[i].xy);
        float a = (r < .6 ? mix(.42, .12, r / .6) : mix(.12, 0., clamp((r - .6) / .4, 0., 1.))) * uSS[i].z;
        acc = vec4(vec3(.118, .094, .055) * a, a) + acc * (1. - a);
      }
      for (int i = 0; i < 3; i++) {
        float r = ell(vP, uL[i], uLS[i].xy);
        float a = (r < .55 ? mix(.6, .14, r / .55) : mix(.14, 0., clamp((r - .55) / .45, 0., 1.))) * uLS[i].z;
        acc = vec4(uLC[i] * a, a) + acc * (1. - a);
      }
      float r = length(vP - uPool.xy) / uPool.z;
      float a = (r < .5 ? mix(.75, .22, r / .5) : mix(.22, 0., clamp((r - .5) / .5, 0., 1.))) * uPool.w;
      acc = vec4(vec3(1., .89, .69) * a, a) + acc * (1. - a);
      o = acc;
    }`,
  ],
  points: [
    `#version 300 es
    in vec4 aP;
    uniform mat4 uVP, uM;
    uniform float uR, uRot, uScale, uA;
    uniform vec2 uC;
    out float vA;
    void main() {
      vec2 q; float a, s;
      if (aP.w > .5) {
        float ang = aP.y + (aP.x > 1.5 ? -uRot : uRot) * .7;
        q = vec2(cos(ang), sin(ang) * .96) * aP.x * uR;
        float k = sin(ang * 2. + uRot * 3.);
        a = .3 + .25 * k * k;
        s = 1.25;
      } else {
        float sn = sin(uRot), cs = cos(uRot);
        float X = aP.x * cs + aP.z * sn, Z = -aP.x * sn + aP.z * cs;
        q = vec2(X, aP.y) * uR;
        a = .16 + .84 * pow((Z + 1.) * .5, 1.6);
        s = (1.8 + .9 * (Z + 1.)) * .57;
      }
      vec4 c = uVP * uM * vec4(uC + q, 4., 1.);
      gl_Position = c;
      gl_PointSize = max(1., s * uScale / c.w);
      vA = a * uA;
    }`,
    `#version 300 es
    precision highp float;
    in float vA; out vec4 o;
    void main() { o = vec4(vec3(.275, .851, .918) * vA, vA); }`,
  ],
};

/* ---------- the renderer ---------- */

export function createSet(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) return null;
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  const maxAniso = aniso ? Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;
  let progs, meshes, quadBuf, pointBuf, nPoints, textures;

  function compile([vs, fs]) {
    const p = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, "");
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u, a: (name) => gl.getAttribLocation(p, name) };
  }

  function mesh({ v, i }) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    const b = progs.body;
    gl.enableVertexAttribArray(b.a("aPos"));
    gl.vertexAttribPointer(b.a("aPos"), 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(b.a("aNor"));
    gl.vertexAttribPointer(b.a("aNor"), 3, gl.FLOAT, false, 24, 12);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, i, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, n: i.length };
  }

  function init() {
    progs = Object.fromEntries(Object.entries(SH).map(([k, s]) => [k, compile(s)]));
    meshes = {};
    for (const [k, d] of Object.entries(DEVICES)) meshes[k] = mesh(slab(d.w, d.h, d.rad, d.depth, d.edge));
    meshes.neck = mesh(slab(120, 260, 12, 26, 6));
    meshes.base = mesh(slab(380, 230, 34, 9, 4));
    meshes.leg = mesh(slab(16, 150, 7, 16, 4));
    meshes.chin = mesh(slab(46, 6, 3, 1, 0.5, 4, 1));
    quadBuf = gl.createVertexArray();
    gl.bindVertexArray(quadBuf);
    const qb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    for (const k of ["quad", "floor"]) {
      const loc = progs[k].a("aUV");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }
    pointBuf = gl.createVertexArray();
    gl.bindVertexArray(pointBuf);
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    const pts = spherePoints();
    nPoints = pts.length / 4;
    gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(progs.points.a("aP"));
    gl.vertexAttribPointer(progs.points.a("aP"), 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    textures = {};
    for (const k of Object.keys(DEVICES)) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([6, 8, 10, 255]));
      textures[k] = t;
    }
  }
  init();

  // Upload a screen's canvas (only call when it changed).
  function upload(name, source) {
    const w = source.width,
      h = source.height;
    let t = textures[name];
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    if (t.w !== w || t.h !== h) {
      // fixed-size storage, so a repaint only copies pixels instead of reallocating
      gl.deleteTexture(t);
      t = textures[name] = Object.assign(gl.createTexture(), { w, h });
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    } else gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  // Each device's model matrix, given where the phone stands this frame.
  function models(f) {
    const m = {};
    for (const [k, d] of Object.entries(DEVICES)) {
      const [x, y, z, r] = k === "phone" ? [f.phone[0], 30 + f.phone[3], f.phone[1], f.phone[2]] : d.at;
      m[k] = chain(T(x, y, z), RY(r));
    }
    return m;
  }

  /* f: { cam: [tx,ty,tz,d,yaw,pitch,X,Y], W, H, dpr, phone: [x, z, turn, bob],
          amb, lights: { tv, pc, phone } colours, glow (0..1), lit (0..1), sphere: { a, R, rot } } */
  function render(f) {
    const { W, H, dpr } = f;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const [tx, ty, tz, d, yaw, pitch, X, Y] = f.cam;
    const vp = viewProj(tx, ty, tz, d, yaw, pitch, X, Y, W, H);
    const ey = eye(tx, ty, tz, d, yaw, pitch);
    const M = models(f);
    const devs = Object.entries(DEVICES);
    // where each screen's light comes from, and its colour this frame
    const lightPos = [],
      lightCol = [],
      lightNor = [];
    for (const [k, dv] of devs) {
      const m = M[k];
      const sy = dv.screen[3];
      lightPos.push(m[12] + m[8] * 120, m[13] + sy, m[14] + m[10] * 120);
      lightNor.push(m[8], m[9], m[10]);
      const c = f.lights[k];
      lightCol.push(c[0] * f.glow, c[1] * f.glow, c[2] * f.glow);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // floor: dots, contact shadows, the light pools in front of each screen, the torch
    let p = progs.floor;
    gl.useProgram(p.p);
    gl.uniformMatrix4fv(p.u.uVP, false, vp);
    gl.uniform3f(p.u.uInk, 0.941, 0.914, 0.867);
    const L = [],
      LS = [],
      S = [],
      SS = [];
    for (const [k, dv] of devs) {
      const m = M[k];
      const c = m[0],
        s = m[8]; // cos r, sin r
      const [gw, gh, gz] = dv.glow;
      L.push(m[12] + s * gz, m[14] + c * gz, c, s);
      LS.push(gw / 2, gh / 2, 0.85 * f.glow, 0);
      S.push(m[12], m[14], c, s);
      SS.push(dv.shadow[0] / 2, dv.shadow[1] / 2, k === "phone" ? 1 - 0.3 * f.phone[4] : 1, 0);
    }
    gl.uniform4fv(p.u.uL, L);
    gl.uniform4fv(p.u.uLS, LS);
    gl.uniform4fv(p.u.uS, S);
    gl.uniform4fv(p.u.uSS, SS);
    gl.uniform3fv(p.u.uLC, devs.flatMap(([k]) => f.lights[k]));
    gl.uniform4f(p.u.uPool, f.phone[0] + 40, f.phone[1] - 420, 650, f.lit);
    gl.depthMask(true);
    gl.bindVertexArray(quadBuf);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // bodies
    p = progs.body;
    gl.useProgram(p.p);
    gl.uniformMatrix4fv(p.u.uVP, false, vp);
    gl.uniform3fv(p.u.uEye, ey);
    gl.uniform3fv(p.u.uLP, lightPos);
    gl.uniform3fv(p.u.uLC, lightCol);
    gl.uniform3fv(p.u.uLN, lightNor);
    gl.uniform1f(p.u.uAmb, f.amb);
    gl.uniform1f(p.u.uKey, f.key);
    const draw = (mesh, m, shell, side, back) => {
      gl.uniformMatrix4fv(p.u.uM, false, m);
      gl.uniform3fv(p.u.uShell, hex(shell));
      gl.uniform3fv(p.u.uSide, hex(side));
      gl.uniform3fv(p.u.uBack, hex(back));
      gl.bindVertexArray(mesh.vao);
      gl.drawElements(gl.TRIANGLES, mesh.n, gl.UNSIGNED_SHORT, 0);
    };
    for (const [k, dv] of devs) draw(meshes[k], M[k], dv.shell, dv.side, dv.back);
    const silver = ["#e8e3d9", "#bdb7ac", "#b7b1a5"];
    draw(meshes.neck, chain(M.pc, T(0, 320, -57)), ...silver);
    draw(meshes.base, chain(M.pc, T(0, 441, -70), RX(90)), "#ece7dd", "#c9c3b7", "#b7b1a5");
    draw(meshes.chin, chain(M.pc, T(0, 592 / 2 - 27, 0.6)), "#2a2b2f", "#2a2b2f", "#2a2b2f");
    draw(meshes.leg, chain(M.tv, T(-532, 430, -30), RZ(14)), "#2a2b2e", "#3a3b3f", "#1a1b1d");
    draw(meshes.leg, chain(M.tv, T(532, 430, -30), RZ(-14)), "#2a2b2e", "#3a3b3f", "#1a1b1d");

    // screens
    p = progs.quad;
    gl.useProgram(p.p);
    gl.uniformMatrix4fv(p.u.uVP, false, vp);
    gl.uniform1i(p.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(quadBuf);
    for (const [k, dv] of devs) {
      const [sw, sh, sr, sy] = dv.screen;
      gl.bindTexture(gl.TEXTURE_2D, textures[k]);
      gl.uniformMatrix4fv(p.u.uM, false, chain(M[k], T(0, sy, 3)));
      gl.uniform2f(p.u.uSize, sw, sh);
      gl.uniform1f(p.u.uRad, sr);
      gl.uniform1f(p.u.uHalo, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // the phone's sphere
    if (f.sphere.a > 0.01) {
      p = progs.points;
      gl.useProgram(p.p);
      gl.uniformMatrix4fv(p.u.uVP, false, vp);
      gl.uniformMatrix4fv(p.u.uM, false, M.phone);
      gl.uniform1f(p.u.uR, f.sphere.R);
      gl.uniform1f(p.u.uRot, f.sphere.rot);
      gl.uniform1f(p.u.uScale, P * dpr);
      gl.uniform1f(p.u.uA, f.sphere.a);
      gl.uniform2f(p.u.uC, 0, -147);
      gl.depthMask(false);
      gl.bindVertexArray(pointBuf);
      gl.drawArrays(gl.POINTS, 0, nPoints);
    }

    // halos: light around each screen, drawn last, not written to depth
    if (f.glow > 0.01) {
      p = progs.quad;
      gl.useProgram(p.p);
      gl.uniformMatrix4fv(p.u.uVP, false, vp);
      gl.depthMask(false);
      gl.bindVertexArray(quadBuf);
      for (const [k, dv] of devs) {
        const [sw, sh, sr, sy] = dv.screen;
        const m = 24 + 70 * 3;
        gl.uniformMatrix4fv(p.u.uM, false, chain(M[k], T(0, sy, 2)));
        gl.uniform2f(p.u.uSize, sw + 2 * m, sh + 2 * m);
        gl.uniform2f(p.u.uInner, sw, sh);
        gl.uniform1f(p.u.uRad, sr);
        gl.uniform1f(p.u.uHalo, 70);
        gl.uniform3fv(p.u.uCol, f.lights[k]);
        gl.uniform1f(p.u.uA, 0.3 * f.glow);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  return { gl, render, upload, init };
}
