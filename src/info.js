// The information card: the main astronomical facts about a body, as plain
// label/value rows. Solar-system figures come from data/body-facts.json
// (NASA and JPL tables); stars from the HYG catalogue; nebulae and galaxies
// from their own catalogue files.
import facts from './data/body-facts.json';
import { AU_KM, LY_KM, PC_KM } from './constants.js';
import { formatDistance } from './format.js';

const EARTH_MASS_KG = 5.9722e24;
const EARTH_RADIUS_KM = 6371.0;
const EARTH_GRAVITY = 9.80665;
const SUN_RADIUS_KM = 695700;
const SUN_ABS_MAG = 4.83;

const sig = (n, digits = 3) => new Intl.NumberFormat('en-GB', { maximumSignificantDigits: digits }).format(n);
const whole = (n) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(n);
const SUPER = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };

/** 5.97e24 -> "5.97 × 10²⁴" */
function sci(n) {
  const exp = Math.floor(Math.log10(Math.abs(n)));
  const mantissa = n / 10 ** exp;
  return `${sig(mantissa)} × 10${String(exp).split('').map((c) => SUPER[c]).join('')}`;
}

/** "(1.52 × Earth)", with small and large ratios kept readable. */
function versus(ratio, name) {
  if (ratio >= 1000) return `${whole(Number(ratio.toPrecision(3)))} × ${name}`;
  if (ratio >= 0.001) return `${sig(ratio)} × ${name}`;
  return `${sci(ratio)} × ${name}`;
}

function duration(hours) {
  if (hours < 48) return `${sig(hours)} hours`;
  const days = hours / 24;
  if (days < 730) return `${sig(days, 4)} days`;
  return `${sig(days / 365.25)} years`;
}

function period(days) {
  if (days < 2) return `${sig(days * 24)} hours`;
  if (days < 730) return `${sig(days, 5)} days`;
  return `${sig(days / 365.25, 4)} years`;
}

const kelvin = (k) => `${whole(k)} K (${whole(k - 273.15).replace('-', '−')} °C)`;

function lightYears(ly, uncertainty) {
  const value = ly >= 1e6 ? `${sig(ly / 1e6)} million` : ly >= 100 ? whole(Number(ly.toPrecision(3))) : sig(ly);
  if (!uncertainty) return `${value} light-years`;
  const plus = ly >= 1e6 ? `${sig(uncertainty / 1e6, 2)} million` : whole(Number(uncertainty.toPrecision(2)));
  return `${value} ± ${plus} light-years`;
}

// --- stars ---

const CONSTELLATIONS = {
  And: 'Andromeda', Ant: 'Antlia', Aps: 'Apus', Aqr: 'Aquarius', Aql: 'Aquila', Ara: 'Ara', Ari: 'Aries',
  Aur: 'Auriga', Boo: 'Boötes', Cae: 'Caelum', Cam: 'Camelopardalis', Cnc: 'Cancer', CVn: 'Canes Venatici',
  CMa: 'Canis Major', CMi: 'Canis Minor', Cap: 'Capricornus', Car: 'Carina', Cas: 'Cassiopeia', Cen: 'Centaurus',
  Cep: 'Cepheus', Cet: 'Cetus', Cha: 'Chamaeleon', Cir: 'Circinus', Col: 'Columba', Com: 'Coma Berenices',
  CrA: 'Corona Australis', CrB: 'Corona Borealis', Crv: 'Corvus', Crt: 'Crater', Cru: 'Crux', Cyg: 'Cygnus',
  Del: 'Delphinus', Dor: 'Dorado', Dra: 'Draco', Equ: 'Equuleus', Eri: 'Eridanus', For: 'Fornax', Gem: 'Gemini',
  Gru: 'Grus', Her: 'Hercules', Hor: 'Horologium', Hya: 'Hydra', Hyi: 'Hydrus', Ind: 'Indus', Lac: 'Lacerta',
  Leo: 'Leo', LMi: 'Leo Minor', Lep: 'Lepus', Lib: 'Libra', Lup: 'Lupus', Lyn: 'Lynx', Lyr: 'Lyra', Men: 'Mensa',
  Mic: 'Microscopium', Mon: 'Monoceros', Mus: 'Musca', Nor: 'Norma', Oct: 'Octans', Oph: 'Ophiuchus', Ori: 'Orion',
  Pav: 'Pavo', Peg: 'Pegasus', Per: 'Perseus', Phe: 'Phoenix', Pic: 'Pictor', Psc: 'Pisces', PsA: 'Piscis Austrinus',
  Pup: 'Puppis', Pyx: 'Pyxis', Ret: 'Reticulum', Sge: 'Sagitta', Sgr: 'Sagittarius', Sco: 'Scorpius', Scl: 'Sculptor',
  Sct: 'Scutum', Ser: 'Serpens', Sex: 'Sextans', Tau: 'Taurus', Tel: 'Telescopium', Tri: 'Triangulum',
  TrA: 'Triangulum Australe', Tuc: 'Tucana', UMa: 'Ursa Major', UMi: 'Ursa Minor', Vel: 'Vela', Vir: 'Virgo',
  Vol: 'Volans', Vul: 'Vulpecula',
};
const STAR_COLOURS = { O: 'blue', B: 'blue-white', A: 'white', F: 'yellow-white', G: 'yellow', K: 'orange', M: 'red' };
const STAR_SIZES = [
  [/^.[0-9.]*\s*(Ia|Ib|I)(?![IV])/, 'supergiant'],
  [/^.[0-9.]*\s*II(?!I)/, 'bright giant'],
  [/^.[0-9.]*\s*III/, 'giant'],
  [/^.[0-9.]*\s*IV/, 'subgiant'],
  [/^.[0-9.]*\s*V/, 'main-sequence star'],
];

/** "A1V" -> "A1V — white main-sequence star" */
function spectralClass(spect) {
  if (!spect) return null;
  if (/^D/.test(spect)) return `${spect} — white dwarf`;
  // Old-style prefixes (d = dwarf, sd = subdwarf), a lone lower-case m, and
  // uncertainty marks or ranges after the subclass ("K2:III", "B8/B9V") are
  // set aside so the class letter and the luminosity class can be read.
  const plain = spect.replace(/^(sd|d)/, '').replace(/^m$/, 'M');
  const core = plain.replace(/^([OBAFGKM][0-9.]*):?(?:\/[OBAFGKM]?[0-9.]*)?/, '$1');
  const colour = STAR_COLOURS[core[0]];
  if (!colour) return spect;
  const size = STAR_SIZES.find(([re]) => re.test(core));
  return `${spect} — ${colour} ${size ? size[1] : 'star'}`;
}

// --- nebulae and galaxies ---

const NEBULA_TYPES = {
  emission: 'Emission nebula (glowing gas)', reflection: 'Reflection nebula (dust lit by stars)',
  planetary: 'Planetary nebula (shell cast off by a dying star)', remnant: 'Supernova remnant',
  dark: 'Dark nebula (dust blocking the light behind)',
};
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function pictureRows(photo, rows) {
  if (!photo) return;
  if (photo.credit) rows.push(['Picture', `${photo.credit}${photo.licence ? ` (${photo.licence})` : ''}`]);
  if (photo.colourNote) rows.push(['Colours', capital(photo.colourNote)]);
}

// --- the card ---

/**
 * @returns {{ title, subtitle, rows: [label, value][], live: [label, () => string][], note }}
 * `rows` never change; `live` rows are re-read while the card is open.
 */
export function describeBody(body, { ship, byId }) {
  const rows = [];
  const live = [['Distance from ship', () => formatDistance(Math.max(0, ship.distanceTo(body) - (body.cloud ? 0 : body.radius)))]];
  let subtitle = '';
  let note = '';
  const f = facts[body.id];

  if (body.kind === 'galaxy') {
    const e = body.entry ?? {};
    subtitle = body.isMilkyWay ? 'Barred spiral galaxy — our own' : `${capital(e.type ?? 'galaxy')} galaxy${e.morphology ? ` (${e.morphology})` : ''}`;
    const aka = (e.catalog ?? []).filter((c) => c !== body.name); // not the name already in the title
    if (aka.length) rows.push(['Also known as', aka.join(', ')]);
    rows.push([body.isMilkyWay ? 'Distance to its centre' : 'Distance from the Sun', lightYears(body.distanceLy, e.distanceUncertaintyLy)]);
    // For our own galaxy the figure is the width of the artist's map, not a measured diameter.
    rows.push([body.isMilkyWay ? 'Width of the map shown' : 'Diameter', lightYears(body.sizeLy)]);
    if (e.inclinationDeg != null) rows.push(['Tilt to our line of sight', `${sig(e.inclinationDeg)}° (0° = face-on)`]);
    pictureRows(e.photo, rows);
    note = body.isMilkyWay
      ? 'Seen from outside, the Milky Way is drawn from an artist’s map based on survey data: nobody has photographed it from out there.'
      : `${e.notes ? `${e.notes} ` : ''}Position, distance and size are real. It is shown as its photograph, taken from Earth: flying round it does not reveal other sides.`;
  } else if (body.kind === 'nebula') {
    const e = body.entry ?? {};
    subtitle = NEBULA_TYPES[body.nebulaType] ?? 'Nebula';
    const aka = (e.catalog ?? []).filter((c) => c !== body.name); // not the name already in the title
    if (aka.length) rows.push(['Also known as', aka.join(', ')]);
    // A nebula in another galaxy (the Tarantula, NGC 604).
    if (e.host && byId[e.host]) rows.push(['In the galaxy', byId[e.host].name]);
    // A close-up of part of a bigger nebula (the Pillars of Creation, Eta Carinae).
    if (e.within && byId[e.within]) rows.push(['Part of', byId[e.within].name]);
    rows.push(['Distance from the Sun', lightYears(body.distanceLy, e.distanceUncertaintyLy)]);
    const across = sig(body.sizeLy);
    rows.push(['Size', `${across} light-year${across === '1' ? '' : 's'} across`]);
    pictureRows(e.photo, rows);
    note = `${e.notes ? `${e.notes} ` : ''}Position, distance and size are real. It is shown as its photograph, taken from Earth: flying round it does not reveal other sides.`;
  } else if (body.kind === 'star' && body.id !== 'sun') {
    const s = body.star ?? {};
    subtitle = spectralClass(body.spect) ?? 'Star';
    if (s.con && CONSTELLATIONS[s.con]) rows.push(['Constellation', CONSTELLATIONS[s.con]]);
    if (s.dist) rows.push(['Distance from the Sun', lightYears(s.dist * PC_KM / LY_KM)]);
    if (s.mag != null) rows.push(['Brightness seen from Earth', `magnitude ${sig(s.mag)}`]);
    rows.push(['Absolute magnitude', sig(body.absMag)]);
    rows.push(['Luminosity (visible light)', versus(10 ** (0.4 * (SUN_ABS_MAG - body.absMag)), 'Sun')]);
    // Both are worked out from the star's colour: not shown where the
    // catalogue has no colour for it.
    if (s.ci != null) {
      rows.push(['Surface temperature', `about ${whole(Number(body.temperature.toPrecision(2)))} K`]);
      rows.push(['Radius', `about ${versus(body.radius / SUN_RADIUS_KM, 'Sun')}`]);
    }
    note = 'Position and brightness are from the HYG star catalogue. Temperature and radius are estimated from the star’s colour and brightness.';
  } else {
    // Sun, planets and moons.
    subtitle = f?.type ?? (body.id === 'sun' ? 'Star' : body.parent ? `Moon of ${byId[body.parent].name}` : 'Planet');
    if (f) {
      if (f.spectralType) rows.push(['Spectral type', f.spectralType]);
      // Compared with Earth, unless the body is Earth or so small that the
      // comparison is just a string of zeros.
      const vsEarth = (ratio) => (body.id === 'earth' || ratio < 0.001 ? '' : ` (${versus(ratio, 'Earth')})`);
      if (f.meanRadiusKm) rows.push(['Radius', `${sig(f.meanRadiusKm, 5)} km${vsEarth(f.meanRadiusKm / EARTH_RADIUS_KM)}`]);
      if (f.massKg) rows.push(['Mass', `${sci(f.massKg)} kg${vsEarth(f.massKg / EARTH_MASS_KG)}`]);
      if (f.densityGcm3) rows.push(['Density', `${sig(f.densityGcm3)} g/cm³`]);
      if (f.surfaceGravityMs2) rows.push(['Surface gravity', `${sig(f.surfaceGravityMs2)} m/s² (${sig(f.surfaceGravityMs2 / EARTH_GRAVITY, 2)} g)`]);
      if (f.escapeVelocityKmS) rows.push(['Escape velocity', `${sig(f.escapeVelocityKmS)} km/s`]);
      if (f.luminosityW) rows.push(['Luminosity', `${sci(f.luminosityW)} W`]);
      if (f.surfaceTemperatureK) rows.push(['Surface temperature', kelvin(f.surfaceTemperatureK)]);
      if (f.ageYears) rows.push(['Age', `${sig(f.ageYears / 1e9)} billion years`]);
      if (f.rotationPeriodHours) {
        const partner = body.parent ? byId[body.parent].name : 'its moon Charon';
        const extra = [f.retrograde ? 'backwards' : '', f.tidallyLocked ? `same face always towards ${partner}` : ''].filter(Boolean).join(', ');
        rows.push(['Turns once in', `${duration(f.rotationPeriodHours)}${extra ? ` (${extra})` : ''}`]);
      }
      // No steady spin to quote (Hyperion tumbles chaotically).
      if (!f.rotationPeriodHours && f.rotationNote) rows.push(['Rotation', capital(f.rotationNote.split(/[;(]/)[0].trim())]);
      if (f.solarDayHours) rows.push(['Day and night cycle', duration(f.solarDayHours)]);
      if (f.axialTiltDeg != null) rows.push(['Axial tilt', `${sig(f.axialTiltDeg)}°`]);
      if (f.semiMajorAxisKm) {
        const au = f.semiMajorAxisKm / AU_KM;
        rows.push([`Orbit around ${f.orbits === 'Sun' ? 'the Sun' : f.orbits}`, au >= 0.05 ? `${sig(f.semiMajorAxisKm / 1e6, 4)} million km (${sig(au)} AU)` : `${whole(f.semiMajorAxisKm)} km`]);
      }
      if (f.orbitalPeriodDays) rows.push([f.orbits === 'Sun' ? 'Year' : 'One orbit takes', `${period(f.orbitalPeriodDays)}${f.backwardOrbit ? ' (backwards)' : ''}`]);
      if (f.eccentricity != null) rows.push(['Orbit shape (eccentricity)', `${sig(f.eccentricity)} (0 = circle)`]);
      if (f.meanTemperatureK && !f.surfaceTemperatureK) {
        // Only the short reading of the note: where the temperature is taken.
        // (and not a second copy of the figure in other units).
        let where = (f.temperatureNote ?? '').split(/[;(,]/)[0].trim();
        if (/^about\b|\d\s*C\b/.test(where)) where = '';
        rows.push(['Temperature', `${kelvin(f.meanTemperatureK)}${where ? `, ${where}` : ''}`]);
      }
      if (f.atmosphere) rows.push([body.id === 'sun' ? 'Made of' : 'Atmosphere', f.atmosphere]);
      if (f.knownMoons != null) rows.push(['Known moons', whole(f.knownMoons)]);
      if (f.discovered) rows.push(['Discovered', f.discovered]);
      note = f.summary ?? '';
    } else {
      rows.push(['Radius', `${sig(body.radius, 5)} km`]);
    }
    if (body.id !== 'sun') live.push(['Distance from the Sun now', () => formatDistance(body.pos.distanceTo(byId.sun.pos))]);
    if (body.id !== 'earth') live.push(['Distance from Earth now', () => formatDistance(body.pos.distanceTo(byId.earth.pos))]);
  }
  return { title: body.name, subtitle, rows, live, note };
}
