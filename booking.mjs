import { tariffs, zoneLabels, quote, money } from './pricing.mjs?v=9';

const dialog = document.querySelector('#booking-dialog');
const form = document.querySelector('#booking-form');
const fields = form.elements;
const feedback = document.querySelector('#feedback');
const submit = document.querySelector('#booking-submit');
const call = document.querySelector('#booking-call');
const placesLabel = document.querySelector('#booking-places');
const note = document.querySelector('#quote-note');
const resultPanel = document.querySelector('#booking-result');
const pay = document.querySelector('#booking-pay');
const passPanel = document.querySelector('#booking-pass');
const passImage = document.querySelector('#booking-qr');
const passLink = document.querySelector('#booking-pass-link');
const todayInIrkutsk = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Irkutsk' });
let config = { ready: false };
let token = null;
let key;
let running = false;
let timer;
let checkingToken;

const fromForm = () => ({
  ...Object.fromEntries(new FormData(form)),
  places: fields.zone.value === 'ps' ? 1 : Number(fields.places.value),
  hours: Number(fields.hours.value),
  consent: fields.consent.checked
});

function setAmounts(prefix, amounts) {
  for (const [field, amount] of Object.entries({ total: amounts?.total, deposit: amounts?.deposit, balance: amounts?.balance })) {
    document.getElementById(prefix + '-' + field).textContent = amount == null ? '—' : money.format(amount / 100);
  }
}
function refreshQuote() {
  const values = fromForm();
  const price = quote(values);
  setAmounts('booking', price);
  submit.disabled = running || !config.ready || !price;
  if (!config.ready) note.textContent = 'Онлайн-оплата временно недоступна. Забронировать место можно по телефону клуба.';
  else if (!price) note.textContent = 'Выбери дату и время по графику клуба. Начало сессии — с шагом в 15 минут.';
  else note.textContent = config.testPayments ? 'Тестовый режим. Реальная оплата недоступна.' : 'QR-код появится после предоплаты. Бронь подтверждает администратор клуба.';
}
function option(text, value) { return new Option(text, value); }
function setHours() {
  const selected = Number(fields.hours.value);
  const plan = tariffs[fields.tariff.value];
  fields.hours.replaceChildren(...plan.hours.map(hours => option(hours + ' ч', hours)));
  if (plan.hours.includes(selected)) fields.hours.value = selected;
}
function setZone(zone, selectedTariff) {
  fields.zone.value = zone;
  const plans = Object.entries(tariffs).filter(([, plan]) => plan.zone === zone);
  fields.tariff.replaceChildren(...plans.map(([id, plan]) => option(plan.name, id)));
  if (plans.some(([id]) => id === selectedTariff)) fields.tariff.value = selectedTariff;
  placesLabel.hidden = zone === 'ps';
  fields.places.disabled = zone === 'ps';
  fields.places.max = zone === 'ps' ? 1 : config.pcPlaces || 200;
  if (zone === 'ps') fields.places.value = 1;
  document.querySelector('#booking-image').src = zone === 'ps' ? 'console.jpg' : 'club-pc.jpg';
  document.querySelector('#booking-zone').textContent = zoneLabels[zone];
  dialog.dataset.zone = zone;
  setHours();
  refreshQuote();
}

const configuredApi = document.querySelector('meta[name="pixel-booking-api"]')?.content.trim();
const apiOrigin = configuredApi && URL.canParse(configuredApi) && configuredApi.startsWith('https://')
  ? new URL(configuredApi).origin : location.origin;

async function api(endpoint, data) {
  const response = await fetch(`${apiOrigin}/api/${endpoint}`, data ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    signal: AbortSignal.timeout(20000)
  } : { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!response.headers.get('content-type')?.includes('application/json')) throw Error('Сервер бронирования недоступен.');
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
const loadConfig = /^https?:$/.test(location.protocol) && (apiOrigin !== location.origin || !location.hostname.endsWith('.github.io'))
  ? api('config').then(value => {
      config = value;
      submit.hidden = !config.ready;
      call.classList.toggle('button', !config.ready);
      call.textContent = config.ready ? 'Позвонить в клуб' : 'Позвонить для брони';
      document.querySelector('#booking-consent').hidden = !config.ready;
      fields.consent.disabled = !config.ready;
      if (config.privacyUrl) {
        const link = document.querySelector('#privacy-link');
        link.href = config.privacyUrl;
        link.hidden = false;
      }
    }).catch(() => {})
  : Promise.resolve();
loadConfig.then(() => {
  if (dialog.open && !form.hidden) {
    fields.places.max = fields.zone.value === 'ps' ? 1 : config.pcPlaces || 200;
    refreshQuote();
  }
});

function showResult(status) {
  document.querySelector('#booking-title').textContent = 'Статус брони';
  document.querySelector('#booking-number').textContent = 'Заявка №' + status.number;
  document.querySelector('#booking-state').textContent =
    `${status.status} · Предоплата: ${status.payment}` +
    (status.notified ? ' · Администратор получил заявку.' : ' · Уведомление администратору в очереди.');
  setAmounts('status', status);
  pay.hidden = !status.paymentUrl;
  if (status.paymentUrl) pay.href = status.paymentUrl;
  else pay.removeAttribute('href');
  passPanel.hidden = !status.pass;
  if (status.pass) {
    if (passImage.src !== status.pass.imageUrl) passImage.src = status.pass.imageUrl;
    passLink.href = status.pass.url;
  } else {
    passImage.removeAttribute('src');
    passLink.removeAttribute('href');
  }
  form.hidden = true;
  resultPanel.hidden = false;
}
async function refreshStatus() {
  if (!token || !dialog.open || checkingToken === token) return;
  const requestedToken = token;
  checkingToken = requestedToken;
  try {
    const status = await api('status', { token: requestedToken });
    if (dialog.open && token === requestedToken) { showResult(status); feedback.textContent = ''; }
  } catch (error) {
    if (dialog.open && token === requestedToken) feedback.textContent = error.message;
  } finally {
    if (checkingToken === requestedToken) checkingToken = undefined;
  }
}
function startPolling() {
  clearInterval(timer);
  timer = setInterval(refreshStatus, 6000);
}
function openBooking(button) {
  if (running) return;
  clearInterval(timer);
  token = null;
  key = undefined;
  resultPanel.hidden = true;
  form.hidden = false;
  feedback.textContent = '';
  document.querySelector('#booking-title').textContent = 'Бронирование';
  fields.date.min = todayInIrkutsk.format(new Date());
  fields.date.max = todayInIrkutsk.format(new Date(Date.now() + 30 * 86400000));
  if (fields.date.value < fields.date.min) fields.date.value = fields.date.min;
  const zone = button.dataset.preselect || document.querySelector('.zone[aria-pressed=true]')?.dataset.zone || 'pc';
  setZone(zone);
  dialog.showModal();
}
for (const button of document.querySelectorAll('.booking')) {
  button.addEventListener('click', () => openBooking(button));
}
fields.zone.addEventListener('change', () => setZone(fields.zone.value));
fields.tariff.addEventListener('change', () => { setHours(); refreshQuote(); });
form.addEventListener('input', () => { if (!running) key = undefined; refreshQuote(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (running || !config.ready) return;
  running = true;
  const payload = { ...fromForm(), key: key ||= crypto.randomUUID() };
  refreshQuote();
  feedback.textContent = 'Проверяем свободные места…';
  try {
    const status = await api('bookings', payload);
    token = status.token;
    history.replaceState(null, '', '#booking=' + token);
    showResult(status);
    startPolling();
    feedback.textContent = status.paymentUrl || status.paid ? '' : 'Обнови статус, чтобы проверить ссылку на предоплату.';
  } catch (error) { feedback.textContent = error.message; }
  finally { running = false; if (!form.hidden) refreshQuote(); }
});
dialog.querySelector('.close').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (running) event.preventDefault(); });
dialog.addEventListener('close', () => clearInterval(timer));
document.querySelector('#booking-refresh').addEventListener('click', refreshStatus);

const returnedToken = /^#booking=([a-f0-9]{48})$/.exec(location.hash)?.[1];
if (returnedToken) {
  loadConfig.then(async () => {
    token = returnedToken;
    form.hidden = true;
    feedback.textContent = 'Проверяем статус в системе бронирования…';
    document.querySelector('#booking-title').textContent = 'Статус брони';
    if (!dialog.open) dialog.showModal();
    await refreshStatus();
    startPolling();
  });
}

