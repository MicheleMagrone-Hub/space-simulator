// Static data for every body in the simulation.
// radius = equatorial radius in km; flattening = (Re - Rp) / Re.
// albedo = geometric albedo (used for how bright the body looks from far away).
// frameRadius = distance (km) within which the ship co-moves with the body.
// period = orbital period in days (used only to draw the orbit line).

export const BODY_DEFS = [
  {
    id: 'sun', name: 'Sun', ae: 'Sun', kind: 'star',
    radius: 695700, flattening: 0, color: [1.0, 0.93, 0.8], albedo: 1,
    surfaceColor: [1.0, 0.76, 0.3], gain: 1.0, frameRadius: Infinity,
  },
  {
    id: 'mercury', name: 'Mercury', ae: 'Mercury',
    radius: 2440.5, flattening: 0, color: [0.6, 0.57, 0.54], albedo: 0.14,
    tex: '2k_mercury.jpg', frameRadius: 1.12e5, period: 87.969,
  },
  {
    id: 'venus', name: 'Venus', ae: 'Venus',
    radius: 6051.8, flattening: 0, color: [0.93, 0.85, 0.68], albedo: 0.69,
    tex: '2k_venus_atmosphere.jpg', soft: 0.15,
    atmo: { color: [1.0, 0.86, 0.6], strength: 0.9, height: 0.02 },
    frameRadius: 6.16e5, period: 224.701,
  },
  {
    id: 'earth', name: 'Earth', ae: 'Earth',
    radius: 6378.137, flattening: 0.0033528, color: [0.35, 0.5, 0.8], albedo: 0.43,
    tex: '2k_earth_daymap.jpg', texHi: '8k_earth_daymap.jpg',
    night: '2k_earth_nightmap.jpg', nightHi: '8k_earth_nightmap.jpg',
    clouds: '2k_earth_clouds.jpg', cloudsHi: '8k_earth_clouds.jpg',
    // (A live cloud map from weather satellites was tried here and dropped: it
    // is an infrared image, and cold land shows up in it as bright as cloud,
    // so the "clouds" traced the coastlines. planet.js still supports a
    // `cloudsLive` URL should a true cloud-cover source turn up.)
    spec: '2k_earth_specular_map.jpg', soft: 0.08,
    atmo: { color: [0.35, 0.6, 1.0], strength: 1.0, height: 0.025 },
    frameRadius: 9.25e5, period: 365.256,
  },
  {
    id: 'moon', name: 'Moon', ae: 'Moon', parent: 'earth',
    radius: 1737.4, flattening: 0.0012, color: [0.6, 0.6, 0.6], albedo: 0.12,
    tex: '2k_moon.jpg', texHi: '8k_moon.jpg', frameRadius: 6.6e4,
  },
  {
    id: 'mars', name: 'Mars', ae: 'Mars',
    radius: 3396.2, flattening: 0.00589, color: [0.8, 0.45, 0.3], albedo: 0.17,
    tex: '2k_mars.jpg', texHi: '8k_mars.jpg', soft: 0.03,
    atmo: { color: [0.95, 0.6, 0.4], strength: 0.3, height: 0.015 },
    frameRadius: 5.77e5, period: 686.98,
  },
  {
    id: 'phobos', name: 'Phobos', parent: 'mars', elements: true,
    radius: 11.08, flattening: 0, color: [0.45, 0.4, 0.36], albedo: 0.071,
    tint: [1.0, 0.9, 0.82], tex: '2k_phobos.jpg', texHi: '4k_phobos.jpg', frameRadius: 200,
  },
  {
    id: 'deimos', name: 'Deimos', parent: 'mars', elements: true,
    radius: 6.2, flattening: 0, color: [0.5, 0.46, 0.4], albedo: 0.068,
    tint: [1.0, 0.92, 0.83], tex: '2k_deimos.jpg', frameRadius: 150,
  },
  {
    id: 'jupiter', name: 'Jupiter', ae: 'Jupiter',
    radius: 71492, flattening: 0.06487, color: [0.85, 0.75, 0.6], albedo: 0.54,
    tex: '2k_jupiter.jpg', texHi: '8k_jupiter.jpg', soft: 0.1,
    atmo: { color: [0.9, 0.8, 0.65], strength: 0.16, height: 0.012 },
    frameRadius: 4.82e7, period: 4332.59,
  },
  // Small inner moons of Jupiter. Irregular lumps: drawn with their real shape
  // where one is known (data/moon-shapes.json), otherwise as a sphere of their
  // mean radius.
  {
    id: 'amalthea', name: 'Amalthea', parent: 'jupiter', elements: true,
    radius: 83.5, flattening: 0, color: [0.6, 0.4, 0.32], albedo: 0.09,
    tex: '2k_amalthea.jpg', frameRadius: 1600,
  },
  {
    id: 'thebe', name: 'Thebe', parent: 'jupiter', elements: true,
    radius: 49.3, flattening: 0, color: [0.5, 0.45, 0.42], albedo: 0.047,
    tex: '2k_thebe.jpg', frameRadius: 750,
  },
  {
    id: 'io', name: 'Io', parent: 'jupiter', jupiterMoon: 'io',
    radius: 1821.6, flattening: 0, color: [0.9, 0.82, 0.45], albedo: 0.63,
    tex: '2k_io.jpg', texHi: '4k_io.jpg', frameRadius: 1.5e4,
  },
  {
    id: 'europa', name: 'Europa', parent: 'jupiter', jupiterMoon: 'europa',
    radius: 1560.8, flattening: 0, color: [0.85, 0.8, 0.72], albedo: 0.67,
    tint: [1.0, 0.95, 0.86], tex: '2k_europa.jpg', texHi: '4k_europa.jpg', frameRadius: 1.5e4,
  },
  {
    id: 'ganymede', name: 'Ganymede', parent: 'jupiter', jupiterMoon: 'ganymede',
    radius: 2634.1, flattening: 0, color: [0.6, 0.56, 0.5], albedo: 0.43,
    tint: [1.0, 0.93, 0.83], tex: '2k_ganymede.jpg', texHi: '4k_ganymede.jpg', frameRadius: 3.0e4,
  },
  {
    id: 'callisto', name: 'Callisto', parent: 'jupiter', jupiterMoon: 'callisto',
    radius: 2410.3, flattening: 0, color: [0.42, 0.38, 0.33], albedo: 0.17,
    tint: [0.98, 0.88, 0.77], tex: '2k_callisto.jpg', texHi: '4k_callisto.jpg', frameRadius: 4.0e4,
  },
  // The largest of Jupiter's distant, captured moons. Its shape is not known: a sphere.
  {
    id: 'himalia', name: 'Himalia', parent: 'jupiter', elements: true,
    radius: 85, flattening: 0, color: [0.5, 0.5, 0.5], albedo: 0.05,
    tex: '2k_himalia.jpg', frameRadius: 1100,
    spinHours: 7.7819, // turns on its own axis: not locked to Jupiter
  },
  {
    id: 'saturn', name: 'Saturn', ae: 'Saturn',
    radius: 60268, flattening: 0.09796, color: [0.9, 0.82, 0.62], albedo: 0.5,
    tex: '2k_saturn.jpg', texHi: '8k_saturn.jpg', soft: 0.1,
    atmo: { color: [0.95, 0.85, 0.65], strength: 0.14, height: 0.012 },
    ring: {
      inner: 74500, outer: 140220,
      tex: '2k_saturn_ring_alpha.png', texHi: '8k_saturn_ring_alpha.png',
    },
    frameRadius: 5.45e7, period: 10759.22, minArrive: 5.5, // far enough back to take in the rings
  },
  // Small moons at the edge of Saturn's rings: the two shepherds of the F ring,
  // then the pair that share one orbit and swap places every four years.
  {
    id: 'prometheus', name: 'Prometheus', parent: 'saturn', elements: true,
    radius: 43.1, flattening: 0, color: [0.72, 0.72, 0.72], albedo: 0.5,
    tex: '2k_prometheus.jpg', frameRadius: 900,
  },
  {
    id: 'pandora', name: 'Pandora', parent: 'saturn', elements: true,
    radius: 40.6, flattening: 0, color: [0.8, 0.8, 0.79], albedo: 0.7,
    tex: '2k_pandora.jpg', frameRadius: 700,
  },
  {
    id: 'epimetheus', name: 'Epimetheus', parent: 'saturn', elements: true,
    radius: 58.2, flattening: 0, color: [0.78, 0.78, 0.78], albedo: 0.8,
    tex: '2k_epimetheus.jpg', frameRadius: 850,
  },
  {
    id: 'janus', name: 'Janus', parent: 'saturn', elements: true,
    radius: 89.2, flattening: 0, color: [0.8, 0.8, 0.8], albedo: 0.9,
    tex: '2k_janus.jpg', frameRadius: 1300,
  },
  {
    id: 'mimas', name: 'Mimas', parent: 'saturn', elements: true,
    radius: 198.2, flattening: 0, color: [0.8, 0.8, 0.8], albedo: 0.96,
    tex: '2k_mimas.jpg', texHi: '4k_mimas.jpg', frameRadius: 2500,
  },
  {
    id: 'enceladus', name: 'Enceladus', parent: 'saturn', elements: true,
    radius: 252.1, flattening: 0, color: [0.95, 0.96, 0.98], albedo: 1.38,
    tex: '2k_enceladus.jpg', texHi: '4k_enceladus.jpg', frameRadius: 3000,
  },
  {
    id: 'tethys', name: 'Tethys', parent: 'saturn', elements: true,
    radius: 531.1, flattening: 0, color: [0.9, 0.9, 0.9], albedo: 1.23,
    tex: '2k_tethys.jpg', texHi: '4k_tethys.jpg', frameRadius: 6000,
  },
  {
    id: 'dione', name: 'Dione', parent: 'saturn', elements: true,
    radius: 561.4, flattening: 0, color: [0.85, 0.85, 0.85], albedo: 1.0,
    tex: '2k_dione.jpg', texHi: '4k_dione.jpg', frameRadius: 6500,
  },
  {
    id: 'rhea', name: 'Rhea', parent: 'saturn', elements: true,
    radius: 763.8, flattening: 0, color: [0.82, 0.82, 0.8], albedo: 0.95,
    tex: '2k_rhea.jpg', texHi: '4k_rhea.jpg', frameRadius: 9000,
  },
  {
    // Titan's surface is hidden under a thick orange haze, so it has no surface map.
    id: 'titan', name: 'Titan', parent: 'saturn', elements: true,
    radius: 2574.7, flattening: 0, color: [0.8, 0.54, 0.2], albedo: 0.22, soft: 0.25,
    atmo: { color: [0.85, 0.5, 0.18], strength: 0.55, height: 0.08 },
    frameRadius: 30000,
  },
  // Hyperion tumbles chaotically: it has no fixed day and no fixed pole. It is
  // given a slow turn (NASA: roughly every 13 days) about an arbitrary tilted axis.
  {
    id: 'hyperion', name: 'Hyperion', parent: 'saturn', elements: true,
    radius: 135.0, flattening: 0, color: [0.66, 0.6, 0.52], albedo: 0.3,
    tex: '2k_hyperion.jpg', frameRadius: 2350,
    spinHours: 312, pole: [35, 25],
  },
  {
    id: 'iapetus', name: 'Iapetus', parent: 'saturn', elements: true,
    radius: 734.5, flattening: 0, color: [0.6, 0.55, 0.48], albedo: 0.3,
    tex: '2k_iapetus.jpg', texHi: '4k_iapetus.jpg', frameRadius: 9000,
  },
  // Phoebe orbits backwards, far out, and spins every 9.27 hours about its own
  // pole (IAU: right ascension 356.90, declination 77.80 degrees).
  {
    id: 'phoebe', name: 'Phoebe', parent: 'saturn', elements: true,
    radius: 106.5, flattening: 0, color: [0.4, 0.4, 0.4], albedo: 0.08,
    tex: '2k_phoebe.jpg', frameRadius: 1400,
    spinHours: 9.27365, pole: [356.9, 77.8],
  },
  {
    id: 'uranus', name: 'Uranus', ae: 'Uranus',
    radius: 25559, flattening: 0.02293, color: [0.65, 0.85, 0.9], albedo: 0.49,
    tex: '2k_uranus.jpg', soft: 0.12,
    atmo: { color: [0.6, 0.9, 0.95], strength: 0.5, height: 0.015 },
    frameRadius: 5.18e7, period: 30688.5,
  },
  {
    id: 'miranda', name: 'Miranda', parent: 'uranus', elements: true,
    radius: 235.8, flattening: 0, color: [0.7, 0.7, 0.7], albedo: 0.32,
    tex: '2k_miranda.jpg', frameRadius: 3000,
  },
  {
    id: 'ariel', name: 'Ariel', parent: 'uranus', elements: true,
    radius: 578.9, flattening: 0, color: [0.75, 0.74, 0.72], albedo: 0.53,
    tex: '2k_ariel.jpg', frameRadius: 7000,
  },
  {
    id: 'umbriel', name: 'Umbriel', parent: 'uranus', elements: true,
    radius: 584.7, flattening: 0, color: [0.45, 0.45, 0.46], albedo: 0.26,
    tex: '2k_umbriel.jpg', frameRadius: 7000,
  },
  {
    id: 'titania', name: 'Titania', parent: 'uranus', elements: true,
    radius: 788.4, flattening: 0, color: [0.68, 0.66, 0.62], albedo: 0.35,
    tex: '2k_titania.jpg', frameRadius: 9500,
  },
  {
    id: 'oberon', name: 'Oberon', parent: 'uranus', elements: true,
    radius: 761.4, flattening: 0, color: [0.62, 0.58, 0.56], albedo: 0.31,
    tex: '2k_oberon.jpg', frameRadius: 9000,
  },
  {
    id: 'neptune', name: 'Neptune', ae: 'Neptune',
    radius: 24764, flattening: 0.01708, color: [0.35, 0.5, 0.9], albedo: 0.44,
    tex: '2k_neptune.jpg', soft: 0.12,
    atmo: { color: [0.35, 0.55, 1.0], strength: 0.6, height: 0.015 },
    frameRadius: 8.66e7, period: 60182,
  },
  {
    id: 'triton', name: 'Triton', parent: 'neptune', elements: true,
    radius: 1353.4, flattening: 0, color: [0.85, 0.8, 0.78], albedo: 0.76,
    tex: '2k_triton.jpg', texHi: '4k_triton.jpg', frameRadius: 16000,
  },
  {
    id: 'pluto', name: 'Pluto', ae: 'Pluto',
    radius: 1188.3, flattening: 0, color: [0.75, 0.65, 0.55], albedo: 0.52,
    tex: '2k_pluto.jpg', texHi: '4k_pluto.jpg', frameRadius: 3.1e6, period: 90560,
  },
  {
    // Pluto and Charon use the "positive pole" convention: north = spin direction.
    id: 'charon', name: 'Charon', parent: 'pluto', elements: true, poleSpin: true,
    radius: 606.0, flattening: 0, color: [0.6, 0.58, 0.56], albedo: 0.37,
    tint: [1.0, 0.96, 0.92], tex: '2k_charon.jpg', texHi: '4k_charon.jpg', frameRadius: 6000,
  },
];
