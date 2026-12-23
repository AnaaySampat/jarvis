/* shaders.js — how the orb moves. The strands and the dust are bent in the vertex shader, so
   nothing is uploaded per frame. uListen goes from 0 (a turning ball of silk) to 1 (a wave), and uVoice is how
   high the wave stands: the loudness of whoever is speaking. */

/** Every speed below is a whole number of hundredths, so the motion repeats exactly here. The
 *  clock wraps at this point; left to grow, the shader's sines would get coarse after hours. */
export const LOOP_SECONDS = 200 * Math.PI;

const HEAD = `precision highp float;
uniform vec2 uRes, uC;
uniform float uR, uT, uListen, uVoice, uAngle, uDpr, uGain, uFine;
uniform vec3 uA, uB;
varying vec4 vC;
const float TAU = 6.2831853;
vec3 strand(float a, float t, float L) {
  float h = 0.;
  if (uListen < 1.) h = L < 1.5
    ? .68*t + .36*sin(2.*a + 2.1*t + 2.*L + uT*.42) + .18*sin(3.*a + .4 + L + 2.*t - uT*.31) + (L < .5 ? -.21 : .21)
    : .28*t + .54*sin(2.*a + .67 + 2.5*t - uT*.36) + .08*cos(3.*a) - .1;
  if (uListen > 0.) {
    float s = sin(a);
    float loud = .42*t*(.06 + .94*s*s) + (.03 + .42*uVoice)*(1. + .4*sin(uT*3.1 + L)) * sin(12.*a + L + 3.*t + uT*5.) * s*s;
    h = mix(h, loud, uListen);
  }
  h = clamp(h, -.9994, .9994);
  float r = sqrt(1. - h*h) * (1. + .048*cos(4.*a + 3.*t + L));
  return vec3(r*cos(a), h, r*sin(a));
}
vec3 current(float u, float t, float b) {
  float f = sqrt(max(0., 1. - u*u));
  float w = 0.;
  if (uListen < 1.) w = .28*sin(4.3*u + 1.9*b + .2 + uT*.55) - .09*cos(6.*u - 3.*t + uT*.3);
  if (uListen > 0.) w = mix(w, (.05 + .62*uVoice)*sin(14.*u + 5.*t + b + uT*6.)*(.7 + .3*sin(uT*4.3 + u*3.)), uListen);
  float y = f*(w + (b > .5 ? .21 : -.08) + t*(.4 + .27*sin(5.*u + 2.*t + b)));
  y = clamp(y, -.97*f, .97*f); // a shout stays inside the ball
  return vec3(u, y, sqrt(max(0., 1. - u*u - y*y)));
}
vec2 place(vec3 p, float turn) {
  float c = cos(turn), s = sin(turn);
  vec2 at = uC + vec2(p.x*c - p.y*s, p.x*s + p.y*c)*uR;
  return vec2(at.x/uRes.x*2. - 1., 1. - at.y/uRes.y*2.);
}
`;

/** aV: along, across, sheet, whiteness (geometry.js). */
export const LINE_VERT = `${HEAD}attribute vec4 aV;
void main() {
  float L = aV.z, t = aV.y; vec3 p; float a; vec3 c;
  if (L < 2.5) {
    p = strand(aV.x, t, L);
    a = (L > 1.5 ? .05 : .082) + pow(abs(t*2.), 6.)*.15;
    a *= p.z > 0. ? 1. : .62;
    c = L < .5 ? uA : L < 1.5 ? uB : mix(uA, vec3(1.), aV.w);
  } else {
    float b = L - 3.;
    p = current(aV.x, t, b);
    a = .07 + .2*pow(t + .5, 3.);
    c = b > .5 ? uB : uA;
  }
  gl_Position = vec4(place(p, uAngle*(1. - uListen)), 0., 1.);
  vC = vec4(c, a*uGain);
}`;

export const LINE_FRAG = `precision mediump float;
varying vec4 vC;
void main() { gl_FragColor = vec4(vC.rgb*vC.a, vC.a); }`;

/** aV: x, y, z on the sphere (or along, across, band), kind; aS: size, light. */
export const DUST_VERT = `${HEAD}attribute vec4 aV;
attribute vec2 aS;
void main() {
  vec3 p; float a = aS.y; vec3 c; float turn = uAngle*(1. - uListen);
  if (aV.w < .5) {
    float s = uT*.07;
    p = vec3(aV.x*cos(s) + aV.z*sin(s), aV.y, aV.z*cos(s) - aV.x*sin(s));
    a *= .16 + 1.25*pow(1. - min(abs(p.z), 1.), 4.);
    c = p.y > 0. ? uB : uA;
    p *= 1. + .025*sin(6.*p.y + 3.*atan(p.z, p.x) + uT*.5);
  } else if (aV.w < 1.5) {
    p = current(aV.x, aV.y, aV.z);
    c = mix(aV.z > .5 ? uB : uA, vec3(1.), aS.y > .55 ? .7 : 0.);
  } else {
    p = vec3(aV.xy*(1. + .02*sin(uT*.4 + aV.x*9.)), 0.);
    a *= (.5 + .5*sin(uT*.7 + aV.y*20.))*uFine;
    c = aV.x > 0. ? uA : uB;
    turn = 0.;
  }
  gl_Position = vec4(place(p, turn), 0., 1.);
  gl_PointSize = max(1., aS.x*uDpr*(.45 + .55*uFine));
  vC = vec4(c, a*uGain);
}`;

export const DUST_FRAG = `precision mediump float;
varying vec4 vC;
void main() {
  float d = 1. - smoothstep(.25, .5, length(gl_PointCoord - .5));
  gl_FragColor = vec4(vC.rgb, 1.)*vC.a*d;
}`;

export const UNIFORMS = [
  "uRes",
  "uC",
  "uR",
  "uT",
  "uListen",
  "uVoice",
  "uAngle",
  "uDpr",
  "uGain",
  "uFine",
  "uA",
  "uB",
];
