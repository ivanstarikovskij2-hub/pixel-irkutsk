import { quote, tariffs } from './pricing.mjs?v=9';
import qrcode from './qrcode-browser.mjs';

const minute = 60_000;
const irkutskOffset = 8 * 60 * minute;
const codePattern = /^PX1\.([a-f0-9]{12})\.([0-9a-z]{5,8})\.([0-9a-z]{5,8})\.(hourly|package|tv)\.(\d{1,2})$/;
export const demoHash = '#demo-booking=';

export function newDemoCode(tariff, hours, startsAt, now = Date.now()) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('');
  const registered = Math.floor(now / minute).toString(36);
  const visit = Math.floor(startsAt / minute).toString(36);
  return `PX1.${id}.${registered}.${visit}.${tariff}.${hours}`;
}

export function readDemoCode(value) {
  const input = value.trim();
  const hash = /^https?:\/\//i.test(input) && URL.canParse(input) ? new URL(input).hash : input;
  const code = hash.startsWith(demoHash) ? hash.slice(demoHash.length) : hash;
  const match = codePattern.exec(code);
  if (!match) return null;

  const [, id, registered, visit, tariff, duration] = match;
  const created = parseInt(registered, 36) * minute;
  const start = parseInt(visit, 36) * minute;
  if (!Number.isSafeInteger(created) || !Number.isSafeInteger(start) || start <= created || start - created > 31 * 24 * 60 * minute) return null;

  const date = new Date(start + irkutskOffset);
  if (!Number.isFinite(date.getTime())) return null;
  const localStart = date.toISOString();
  const zone = tariffs[tariff].zone;
  const price = quote({ zone, tariff, date: localStart.slice(0, 10), time: localStart.slice(11, 16), hours: Number(duration), places: 1 });
  return price ? { id, created, start, zone, tariff, deposit: price.deposit } : null;
}

export function demoQrImage(url) {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qr.createSvgTag(5, 20));
}
