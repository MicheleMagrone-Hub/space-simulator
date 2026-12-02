// Physical constants. All simulation distances are in kilometres.
export const AU_KM = 149597870.7;
export const PC_KM = 3.0856775814913673e13;
export const LY_KM = 9.4607304725808e12;
export const C_KM_S = 299792.458;

// Mean obliquity of the ecliptic at J2000.
const EPS = (23.439291111 * Math.PI) / 180;
const COS_E = Math.cos(EPS);
const SIN_E = Math.sin(EPS);

/**
 * Equatorial J2000 (EQJ) -> scene coordinates.
 * The scene is ecliptic-aligned with +Y = ecliptic north, so the solar system
 * lies roughly in the XZ plane. This is a proper rotation (no mirroring).
 */
export function eqjToScene(x, y, z, out) {
  const ye = y * COS_E + z * SIN_E;
  const ze = -y * SIN_E + z * COS_E;
  out.x = x;
  out.y = ze;
  out.z = -ye;
  return out;
}

/** Row-major 3x3 that takes a scene direction back to EQJ. */
export const SCENE_TO_EQJ = [
  1, 0, 0,
  0, -SIN_E, -COS_E,
  0, COS_E, -SIN_E,
];
