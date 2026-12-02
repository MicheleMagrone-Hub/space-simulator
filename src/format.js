import { AU_KM, LY_KM, C_KM_S } from './constants.js';

const nf3 = new Intl.NumberFormat('en-GB', { maximumSignificantDigits: 3 });
const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

export function formatDistance(km) {
  if (!Number.isFinite(km)) return '—';
  if (km < 1e6) return `${nf0.format(km)} km`;
  if (km < 0.05 * AU_KM) return `${nf3.format(km / 1e6)} million km`;
  if (km < 3000 * AU_KM) return `${nf3.format(km / AU_KM)} AU`;
  return `${nf3.format(km / LY_KM)} light-years`;
}

export function formatSpeed(kmS) {
  if (kmS < 0.0005) return '0 km/s';
  if (kmS < 1) return `${nf3.format(kmS * 1000)} m/s`;
  if (kmS < 0.01 * C_KM_S) return `${nf3.format(kmS)} km/s`;
  return `${nf3.format(kmS / C_KM_S)} c  (${nf3.format(kmS)} km/s)`;
}

const nfCompact = new Intl.NumberFormat('en-GB', { notation: 'compact', maximumSignificantDigits: 3 });

/** One-unit speed readout for tight spaces: km/s below light speed, multiples of c above. */
export function formatSpeedShort(kmS) {
  if (kmS < C_KM_S) return `${nf3.format(kmS)} km/s`;
  return `${nfCompact.format(kmS / C_KM_S)} c`;
}

const dateFmt = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});
export function formatDate(ms) {
  return dateFmt.format(new Date(ms));
}
