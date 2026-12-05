export const tariffs = {
  hourly: { zone: 'pc', name: 'Почасовой ПК', hours: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
  package: { zone: 'pc', name: 'Пакет ПК', hours: [3, 5, 8, 12], prices: { 3: 300, 5: 450, 8: 790, 12: 1000 } },
  tv: { zone: 'ps', name: 'Аренда TV-зоны', hours: [1, 3, 5], prices: { 1: 350, 3: 800, 5: 1200 } }
};

export const zoneLabels = { pc: 'Игровые ПК', ps: 'TV-зона с PlayStation 5' };
export const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
const hour = 3600000;
const quarter = 900000;

export function quote({ zone, tariff, date, time, hours, places }) {
  const plan = Object.hasOwn(tariffs, tariff) ? tariffs[tariff] : null;
  if (!plan || plan.zone !== zone || !plan.hours.includes(hours) || !Number.isInteger(places) || places < 1 || places > 200 ||
      (zone === 'ps' && places !== 1) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const start = Date.parse(`${date}T${time}:00+08:00`);
  if (!Number.isFinite(start) || start % quarter || new Date(start + 8 * hour).toISOString().slice(0, 16) !== `${date}T${time}`) return null;
  const local = new Date(start + 8 * hour);
  const day = local.getUTCDay();
  const clock = local.getUTCHours() * 60 + local.getUTCMinutes();
  const late = day === 0 || day >= 5;
  const previousLate = day === 0 || day === 1 || day === 6;
  const endMinute = clock + hours * 60;
  if (!(clock < 60 && previousLate && endMinute <= 60) && (clock < 600 || endMinute > (late ? 1500 : 1380))) return null;

  let total;
  if (plan.prices) {
    total = plan.prices[hours] * places * 100;
  } else {
    let hourlySum = 0;
    for (let minute = clock; minute < endMinute; minute++) {
      const current = minute % 1440;
      hourlySum += current < 600 || current >= 1080 ? 120 : current < 780 ? 70 : 100;
    }
    total = Math.round(hourlySum * places * 100 / 60);
  }
  const deposit = Math.ceil(total / 2);
  return { start, end: start + hours * hour, total, deposit, balance: total - deposit };
}
