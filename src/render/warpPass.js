// Full-screen effect for the jump drive: stars smear into streaks from the
// point the ship is flying towards, a flowing tunnel covers interstellar
// jumps, and a flash marks the moment of jumping and of dropping out.
import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const WarpShader = {
  uniforms: {
    tDiffuse: { value: null },
    uWarp: { value: 0 }, // 0..1 streak strength
    uTunnel: { value: 0 }, // 0..1 tunnel opacity
    uFlash: { value: 0 }, // 0..1 white-out
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uTwist: { value: 0 }, // radians of swirl in the streaks
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uWarp;
    uniform float uTunnel;
    uniform float uFlash;
    uniform float uTime;
    uniform float uAspect;
    uniform float uTwist;
    varying vec2 vUv;

    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

    // Value noise that repeats every "period" cells along x (so it can wrap round a circle).
    float pnoise(vec2 p, float period) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float x0 = mod(i.x, period);
      float x1 = mod(i.x + 1.0, period);
      float a = hash(vec2(x0, i.y));
      float b = hash(vec2(x1, i.y));
      float c = hash(vec2(x0, i.y + 1.0));
      float d = hash(vec2(x1, i.y + 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    vec3 tunnel(vec2 c) {
      vec2 p = vec2(c.x * uAspect, c.y);
      float r = length(p) + 1e-4;
      float ang = atan(p.y, p.x) / 6.2831853 + 0.5;
      float depth = 0.35 / r + uTime * 2.6;
      // A light touch: a deep, dark tint, thin sparse threads of light and a
      // small glow ahead. The streaking stars stay visible underneath.
      float s1 = pnoise(vec2(ang * 520.0, depth * 2.4), 520.0);
      float s2 = pnoise(vec2(ang * 260.0 + 7.0, depth * 1.3), 260.0);
      float threads = pow(s1, 14.0) * 0.55 + pow(s2, 11.0) * 0.25;
      float cloud = pnoise(vec2(ang * 6.0, depth * 0.3), 6.0);
      vec3 col = mix(vec3(0.002, 0.006, 0.025), vec3(0.014, 0.01, 0.045), cloud);
      col += vec3(0.5, 0.72, 1.0) * threads * smoothstep(0.03, 0.5, r);
      col += vec3(0.6, 0.8, 1.0) * exp(-r * r * 220.0) * 0.3; // faint light ahead
      return col;
    }

    void main() {
      vec2 c = vUv - 0.5;
      vec3 col;
      if (uWarp > 0.002) {
        // Each pixel gathers light from points nearer the centre: streaks radiate outwards.
        vec3 sum = vec3(0.0);
        float total = 0.0;
        // A per-pixel random offset turns the separate taps into a continuous streak.
        float jitter = hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5;
        vec2 p = vec2(c.x * uAspect, c.y);
        float r = length(p);
        for (int i = 0; i < 30; i++) {
          float t = clamp((float(i) + jitter) / 29.0, 0.0, 1.0);
          float w = 1.0 - 0.65 * t;
          // Twist the sampling a little more with each step: the streaks bend
          // into a slow, shifting swirl instead of dead-straight lines.
          float a = uTwist * t * (0.35 + 1.4 * r);
          float ca = cos(a);
          float sa = sin(a);
          vec2 q = vec2(ca * p.x - sa * p.y, sa * p.x + ca * p.y) * (1.0 - uWarp * 0.38 * t);
          vec2 uv = 0.5 + vec2(q.x / uAspect, q.y);
          sum += texture2D(tDiffuse, uv).rgb * w;
          total += w;
        }
        col = sum / total * (1.0 + 2.2 * uWarp);
        // Faint rings of brightness racing outwards.
        col *= 1.0 + 0.16 * uWarp * sin(34.0 * r - uTime * 11.0) * smoothstep(0.05, 0.4, r);
        // A cool tint and darker corners sell the speed.
        col = mix(col, col * vec3(0.8, 0.92, 1.15), uWarp * 0.6);
        col *= 1.0 - uWarp * 0.55 * dot(c, c) * 2.0;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }
      if (uTunnel > 0.002) col = mix(col, col * 0.4 + tunnel(c), uTunnel);
      col += vec3(0.85, 0.93, 1.0) * uFlash * 2.5;
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export function createWarpPass() {
  return new ShaderPass(WarpShader);
}
