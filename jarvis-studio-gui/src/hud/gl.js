/* gl.js — what the WebGL pieces of the home share (Depth.jsx, Orb.jsx).
   mountGL makes a fresh canvas per effect run and frees its context on dispose: the
   orb remounts every time the bar switches to Send/Stop, and Chrome kills the OLDEST
   context (the 3D background) once ~16 are alive. A fresh canvas also keeps StrictMode's
   mount→unmount→mount from getting a dead context back. */

/** A canvas with a WebGL context, appended to `host`; null when WebGL isn't there. */
export function mountGL(host, className) {
  if (!host) return null;
  const canvas = document.createElement("canvas");
  canvas.className = className;
  canvas.setAttribute("aria-hidden", "true");
  let gl = null;
  try {
    gl = canvas.getContext("webgl", { antialias: false, alpha: true, premultipliedAlpha: true });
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
