/* gl.js — what the WebGL pieces of the home share (Depth.jsx, Orb.jsx, homeOrb/).
   mountGL makes a fresh canvas per effect run and frees its context on dispose: the
   orb remounts every time the bar switches to Send/Stop, and Chrome kills the OLDEST
   context (the 3D background) once ~16 are alive. A fresh canvas also keeps StrictMode's
   mount→unmount→mount from getting a dead context back. */

/** A canvas with a WebGL context, appended to `host`; null when WebGL isn't there.
 *  `antialias` is for thin lines only: it costs fill-rate the shaded pieces don't need. */
export function mountGL(host, className, { antialias = false } = {}) {
  if (!host) return null;
  const canvas = document.createElement("canvas");
  canvas.className = className;
  canvas.setAttribute("aria-hidden", "true");
  let gl = null;
  try {
    gl = canvas.getContext("webgl", { antialias, alpha: true, premultipliedAlpha: true });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  host.appendChild(canvas);
  return {
    canvas,
    gl,
    dispose() {
      canvas.remove();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** A linked program from two shader sources; throws with the compiler's log. */
export function compile(gl, vert, frag) {
  const prog = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vert],
    [gl.FRAGMENT_SHADER, frag],
  ]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(prog, sh);
    gl.deleteShader(sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  return prog;
}

/** Like compile, but without making the page wait for the driver: returns a function that
 *  gives null until the program is linked, then the program (or throws with the log).
 *  `attribs` pins attribute names to locations, so programs can share vertex arrays. */
export function compileLater(gl, vert, frag, attribs = {}) {
  const ext = gl.getExtension("KHR_parallel_shader_compile");
  const prog = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vert],
    [gl.FRAGMENT_SHADER, frag],
  ].map(([type, src]) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    gl.attachShader(prog, sh);
    return sh;
  });
  for (const name in attribs) gl.bindAttribLocation(prog, attribs[name], name);
  gl.linkProgram(prog);
  return () => {
    // Any other question about the program blocks until the driver is done with it.
    if (ext && !gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR)) return null;
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = [gl.getProgramInfoLog(prog), ...shaders.map((sh) => gl.getShaderInfoLog(sh))];
      throw new Error(log.filter(Boolean).join("\n") || "shader program did not link");
    }
    shaders.forEach((sh) => gl.deleteShader(sh));
    return prog;
  };
}
