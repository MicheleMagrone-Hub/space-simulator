// Milky Way backdrop. The texture is an equirectangular map in GALACTIC
// coordinates with the south galactic pole at the top and longitude growing
// to the left (checked against the 300 brightest catalogue stars):
//   u = (0.5 - l/360) mod 1,  v(top->bottom) = 0.5 + b/180
import * as THREE from 'three';
import { textureUrl } from '../device.js';
import { SCENE_TO_EQJ } from '../constants.js';
import { GLARE_GLSL } from './glare.js';

// Equatorial J2000 -> galactic rotation (rows).
const EQJ_TO_GAL = [
  -0.0548755604, -0.8734370902, -0.4838350155,
  0.4941094279, -0.44482963, 0.7469822445,
  -0.867666149, -0.1980763734, 0.4559837762,
];

const vert = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec3 p = mat3(viewMatrix) * position;
  gl_Position = projectionMatrix * vec4(p, 1.0);
  gl_Position.z = gl_Position.w * 0.9999995;
}`;

const frag = /* glsl */ `
uniform sampler2D uMap;
uniform mat3 uSceneToGal;
uniform float uBrightness;
uniform float uFade;
${GLARE_GLSL}
varying vec3 vDir;
void main() {
  vec3 g = normalize(uSceneToGal * normalize(vDir));
  float l = atan(g.y, g.x);
  float b = asin(clamp(g.z, -1.0, 1.0));
  vec2 uv = vec2(fract(0.5 - l / 6.283185307), 0.5 - b / 3.141592654);
  vec3 c = textureLod(uMap, uv, 0.0).rgb;
  // The Milky Way is faint: glare from anything bright hides it quickly.
  float dim = pow(10.0, -0.4 * 0.8 * glarePenalty(normalize(vDir)));
  gl_FragColor = vec4(c * uBrightness * uFade * dim, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createSky(scene, glareUniforms) {
  const sceneToEqj = new THREE.Matrix3().set(...SCENE_TO_EQJ);
  const sceneToGal = new THREE.Matrix3().set(...EQJ_TO_GAL).multiply(sceneToEqj);

  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uMap: { value: null },
      uSceneToGal: { value: sceneToGal },
      uBrightness: { value: 0 },
      uFade: { value: 1 }, // 1 inside our galaxy, 0 once outside it
      ...glareUniforms,
    },
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
  });

  new THREE.TextureLoader().load(textureUrl('8k_stars_milky_way.jpg'), (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    mat.uniforms.uMap.value = tex;
    mat.uniforms.uBrightness.value = 1.3;
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -200;
  scene.add(mesh);
  return mesh;
}
