import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-generator';
import { quote, tariffs, zoneLabels, money } from './pricing.mjs';

const env = process.env;
const port = Number(env.PORT || 8787);
const origin = new URL(env.PIXEL_ORIGIN || `http://localhost:${port}`).origin;
const site = new URL(env.PIXEL_SITE_URL || `${origin}/`);
const siteOrigins = new Set([origin, site.origin]);
const pcPlaces = Number(env.PIXEL_PC_PLACES);
const admins = new Set((env.TELEGRAM_ADMIN_IDS || '').split(',').map(id => id.trim()).filter(id => /^\d+$/.test(id)));
const chat = env.TELEGRAM_ADMIN_CHAT_ID;
const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET;
const shopAuth = 'Basic ' + Buffer.from(`${env.YOOKASSA_SHOP_ID || ''}:${env.YOOKASSA_SECRET_KEY || ''}`).toString('base64');
const sandbox = env.NODE_ENV === 'test';
const testPayments = sandbox || env.PIXEL_TEST_PAYMENTS === '1';
const privacyUrl = /^https:\/\//.test(env.PIXEL_PRIVACY_URL || '') ? env.PIXEL_PRIVACY_URL : '';
const ready = Boolean(((origin.startsWith('https://') && site.protocol === 'https:') || sandbox) && Number.isInteger(pcPlaces) && pcPlaces >= 1 && pcPlaces <= 200 &&
  admins.size && /^-?\d+$/.test(chat || '') && /^[\w-]{24,256}$/.test(webhookSecret || '') &&
  env.TELEGRAM_BOT_TOKEN && env.YOOKASSA_SHOP_ID && env.YOOKASSA_SECRET_KEY && (privacyUrl || sandbox));
function serviceUrl(fallback, mock) {
  if (!sandbox || !mock) return fallback;
  const url = new URL(mock);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw Error('Test provider must be local.');
  return url.href.replace(/\/$/, '');
}
const telegramBase = serviceUrl('https://api.telegram.org', env.TEST_TELEGRAM_BASE);
const checkoutBase = serviceUrl('https://api.yookassa.ru/v3', env.TEST_PAYMENT_BASE);

const db = new DatabaseSync(env.PIXEL_DB || fileURLToPath(new URL('reservations.sqlite', import.meta.url)));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS reservations (
    id TEXT PRIMARY KEY, client_token TEXT UNIQUE NOT NULL, request_key TEXT UNIQUE NOT NULL,
    fingerprint TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, telegram TEXT NOT NULL,
    zone TEXT NOT NULL, tariff TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
    hours INTEGER NOT NULL, places INTEGER NOT NULL, comment TEXT NOT NULL,
    total INTEGER NOT NULL, deposit INTEGER NOT NULL, created INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', payment_status TEXT NOT NULL DEFAULT 'creating',
    payment_id TEXT UNIQUE, payment_url TEXT, message_id INTEGER,
    revision INTEGER NOT NULL DEFAULT 1, delivered INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS assignments (
    booking TEXT NOT NULL REFERENCES reservations(id), zone TEXT NOT NULL, seat INTEGER NOT NULL,
    PRIMARY KEY (booking, seat)
  );
  CREATE INDEX IF NOT EXISTS assignments_seat ON assignments(zone,seat);
  CREATE TABLE IF NOT EXISTS edit_prompts (admin TEXT PRIMARY KEY, booking TEXT NOT NULL, message_id INTEGER NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS booking_passes (
    booking TEXT PRIMARY KEY REFERENCES reservations(id), code TEXT UNIQUE NOT NULL
  );
  INSERT INTO booking_passes (booking, code)
    SELECT id, lower(hex(randomblob(24))) FROM reservations
    WHERE payment_status='paid' AND status<>'cancelled'
    ON CONFLICT(booking) DO NOTHING;
`);
const getBooking = db.prepare('SELECT * FROM reservations WHERE id=?');
const addPass = db.prepare('INSERT INTO booking_passes (booking,code) VALUES (?,?) ON CONFLICT(booking) DO NOTHING');
const getPassCode = db.prepare('SELECT code FROM booking_passes WHERE booking=?');
const getActivePass = db.prepare(`
  SELECT reservations.created FROM booking_passes
  JOIN reservations ON reservations.id=booking_passes.booking
  WHERE booking_passes.code=? AND reservations.payment_status='paid' AND reservations.status<>'cancelled'
`);
const formatDate = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Irkutsk', dateStyle: 'medium', timeStyle: 'short' });
const statusLabels = { pending: 'Ждёт подтверждения', confirmed: 'Подтверждена', cancelled: 'Отменена' };
const paymentLabels = { creating: 'Готовится', pending: 'Ожидает оплаты', paid: 'Оплачена', cancelled: 'Платёж отменён', refund_due: 'Оплачена, требуется возврат' };
const pretty = kopeks => money.format(kopeks / 100);
const minor = amount => {
  const match = /^(\d+)\.(\d{2})$/.exec(amount || '');
  return match ? Number(match[1]) * 100 + Number(match[2]) : NaN;
};

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const stop = (status, message) => { throw new RequestError(status, message); };
function transaction(run) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = run(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function seatsFor({ id, zone, places, start, end }) {
  const max = zone === 'ps' ? 1 : pcPlaces;
  const occupied = db.prepare(`
    SELECT DISTINCT seat FROM assignments JOIN reservations ON assignments.booking=reservations.id
    WHERE assignments.zone=? AND id<>? AND status<>'cancelled' AND start<? AND end>?
  `).all(zone, id, end, start);
  const taken = new Set(occupied.map(row => row.seat));
  const seats = Array.from({ length: max }, (_, i) => i + 1).filter(seat => !taken.has(seat)).slice(0, places);
  if (seats.length < places) stop(409, 'На это время недостаточно свободных мест. Выбери другое время.');
  return seats;
}
function addSeats(id, zone, seats) {
  const insert = db.prepare('INSERT INTO assignments(booking,zone,seat) VALUES(?,?,?)');
  for (const seat of seats) insert.run(id, zone, seat);
}
function inputText(value, max) {
  return typeof value === 'string' ? value.trim().replace(/[\x00-\x09\x0B-\x1F\x7F]/g, '').slice(0, max) : '';
}
function validate(data) {
  if (!data || typeof data !== 'object' || data.website || data.consent !== true) stop(400, 'Подтверди согласие на обработку контактных данных.');
  const name = inputText(data.name, 80).replace(/\s+/g,' ');
  const phone = inputText(data.phone, 32).replace(/[^\d+]/g,'');
  const telegram = inputText(data.telegram, 40).replace(/^@/,'');
  const comment = inputText(data.comment, 500);
  if (name.length < 2 || !/^\+?\d{10,15}$/.test(phone) || (telegram && !/^[a-zA-Z0-9_]{5,32}$/.test(telegram))) stop(400, 'Проверь имя, номер телефона и имя пользователя Telegram.');
  const key = inputText(data.key, 40);
  if (!/^[\da-f-]{36}$/.test(key)) stop(400, 'Обнови страницу и попробуй снова.');
  const { zone, tariff, date, time } = data;
  return { key, name, phone, telegram, comment, zone, tariff, date, time, hours: Number(data.hours), places: Number(data.places) };
}
function validateTime(input) {
  const result = quote(input);
  const now = Date.now();
  if (!result || result.start < now + 15 * 60000 || result.start > now + 30 * 86400000) stop(400, 'Выбери время в пределах графика клуба, минимум за 15 минут и не более чем на 30 дней вперёд.');
  return result;
}
function saveBooking(input) {
  const { key, name, phone, telegram, comment, zone, tariff, hours, places } = input;
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  return transaction(() => {
    const existing = db.prepare('SELECT * FROM reservations WHERE request_key=?').get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) stop(409, 'Данные заявки изменились. Подготовь новую заявку.');
      return existing;
    }
    const price = validateTime(input);
    const open = db.prepare("SELECT count(*) AS n FROM reservations WHERE phone=? AND end>? AND status='pending'").get(phone, Date.now()).n;
    if (open >= 3) stop(429, 'На этот номер уже есть три необработанные заявки.');
    const id = randomUUID();
    const token = randomBytes(24).toString('hex');
    const seats = seatsFor({ id, zone, places, ...price });
    db.prepare(`
      INSERT INTO reservations(id,client_token,request_key,fingerprint,name,phone,telegram,comment,zone,tariff,hours,places,start,end,total,deposit,created)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(id,token,key,fingerprint,name,phone,telegram,comment,zone,tariff,hours,places,price.start,price.end,price.total,price.deposit,Date.now());
    addSeats(id,zone,seats);
    return getBooking.get(id);
  });
}

async function external(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
  const result = await response.json();
  if (!response.ok) throw new RequestError(502, 'Внешний сервис временно недоступен.');
  return result;
}
async function tg(method, body) {
  const result = await external(`${telegramBase}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  if (!result.ok) throw new RequestError(502, 'Telegram не принял запрос.');
  return result.result;
}
function payment(method, id = '', body, key) {
  const headers = { Authorization: shopAuth, 'Content-Type': 'application/json' };
  if (key) headers['Idempotence-Key'] = key;
  return external(checkoutBase + '/payments' + (id ? '/' + encodeURIComponent(id) : ''), { method, headers, body: body && JSON.stringify(body) });
}
function inspectPayment(row, value) {
  if (!value?.id || value.metadata?.booking !== row.id || value.amount?.currency !== 'RUB' || minor(value.amount.value) !== row.deposit ||
      (row.payment_id && row.payment_id !== value.id) || Boolean(value.test) !== testPayments) {
    stop(502, 'Провайдер вернул платёж с несовпадающими данными.');
  }
}
function applyPayment(id, value) {
  return transaction(() => {
    const row = getBooking.get(id);
    inspectPayment(row, value);
    let status = row.status;
    let pay = row.payment_status;
    if (value.status === 'succeeded' && value.paid === true) pay = status === 'cancelled' ? 'refund_due' : 'paid';
    else if (value.status === 'canceled' && !['paid','refund_due'].includes(pay)) {
      pay = 'cancelled';
      status = 'cancelled';
    } else if (value.status === 'pending' && pay === 'creating') pay = 'pending';
    let url = row.payment_url;
    if (value.confirmation?.confirmation_url && /^https:\/\//.test(value.confirmation.confirmation_url)) url = value.confirmation.confirmation_url;
    if (row.payment_id !== value.id || row.payment_status !== pay || row.status !== status || row.payment_url !== url) {
      db.prepare('UPDATE reservations SET payment_id=?,payment_url=?,payment_status=?,status=?,revision=revision+1 WHERE id=?').run(value.id,url,pay,status,id);
    }
    if (pay === 'paid' && row.payment_status !== 'paid') addPass.run(id,randomBytes(24).toString('hex'));
    return getBooking.get(id);
  });
}

const creating = new Map();
async function preparePayment(row) {
  if (row.payment_id || row.status === 'cancelled') return row;
  if (creating.has(row.id)) return creating.get(row.id);
  if (Date.now() - row.created > 20 * 3600000 || row.start <= Date.now()) return row;
  const request = (async () => {
    const body = {
      amount: { value: (row.deposit / 100).toFixed(2), currency: 'RUB' },
      capture: true,
      confirmation: { type: 'redirect', return_url: new URL(`#booking=${row.client_token}`, site).href },
      description: `Предоплата брони PiXEL ${row.id.slice(0,8).toUpperCase()}`,
      metadata: { booking: row.id }
    };
    if (env.YOOKASSA_VAT_CODE) {
      body.receipt = { customer: { phone: row.phone.replace(/^\+/, '') }, items: [{
        description: body.description, quantity: '1.00', amount: body.amount, vat_code: Number(env.YOOKASSA_VAT_CODE),
        payment_mode: 'prepayment', payment_subject: 'service'
      }] };
    }
    const result = await payment('POST', '', body, row.id);
    return applyPayment(row.id, result);
  })();
  creating.set(row.id, request);
  try { return await request; } finally { creating.delete(row.id); }
}
async function refreshPayment(row) {
  if (!row.payment_id) return ready ? preparePayment(row) : row;
  return applyPayment(row.id, await payment('GET', row.payment_id));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>]/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;' })[char]);
}
function bookingMessage(row) {
  const seats = db.prepare('SELECT seat FROM assignments WHERE booking=? ORDER BY seat').all(row.id).map(item => item.seat);
  const telegram = row.telegram ? '@' + row.telegram : '—';
  return [
    `🎮 <b>PiXEL · Бронь ${row.id.slice(0,8).toUpperCase()}</b>`,
    `📌 <b>${statusLabels[row.status]}</b> · 💳 ${paymentLabels[row.payment_status]}`,
    '', `👤 ${escapeHtml(row.name)}`, `📞 ${escapeHtml(row.phone)} · ${telegram}`,
    `🖥 ${zoneLabels[row.zone]} · ${tariffs[row.tariff].name}`,
    `🗓 ${formatDate.format(row.start)} · ${row.hours} ч · Иркутск`,
    `🎟 Мест: ${row.places} · № ${seats.join(', ')}`,
    '', `💵 Стоимость: <b>${pretty(row.total)}</b>`,
    `Предоплата: <b>${pretty(row.deposit)}</b> · остаток: ${pretty(row.total-row.deposit)}`,
    `💬 ${escapeHtml(row.comment || 'Без комментария')}`,
    testPayments ? 'Тестовый режим оплаты' : ''
  ].join('\n').trimEnd();
}
function keyboard(row) {
  const callback = (text, action) => ({ text, callback_data: `${action}:${row.id}` });
  const contact = row.telegram ? { text:'💬 Связаться с клиентом', url:`https://t.me/${row.telegram}` } : callback('💬 Телефон клиента','contact');
  return { inline_keyboard: [
    ...(row.status === 'cancelled' ? [] : [[callback('✅ Подтвердить','confirm'), callback('✏️ Редактировать','edit')],[callback('❌ Отменить','cancel')]]),
    [contact, callback('💳 Проверить оплату','payment')]
  ] };
}

const delivering = new Map();
async function deliver(id) {
  if (delivering.has(id)) return delivering.get(id);
  const task = (async () => {
    const row = getBooking.get(id);
    if (!row || row.revision === row.delivered) return;
    const body = { chat_id: chat, text: bookingMessage(row), parse_mode: 'HTML', reply_markup: keyboard(row) };
    if (row.message_id) {
      await tg('editMessageText', { ...body, message_id: row.message_id });
      db.prepare('UPDATE reservations SET delivered=? WHERE id=?').run(row.revision,id);
    } else {
      const result = await tg('sendMessage',body);
      db.prepare('UPDATE reservations SET message_id=?, delivered=? WHERE id=?').run(result.message_id,row.revision,id);
    }
  })();
  delivering.set(id,task);
  try { await task; } finally { delivering.delete(id); }
}
function syncSoon(id) { void deliver(id).catch(() => {}); }
async function telegramUpdate(update) {
  const callback = update.callback_query;
  const message = update.message;
  const from = String((callback || message)?.from?.id || '');
  if (!admins.has(from) || String((callback?.message || message)?.chat?.id) !== chat) {
    if (callback) await tg('answerCallbackQuery',{ callback_query_id: callback.id, text:'Доступ закрыт.' });
    return;
  }
  if (message) {
    const prompt = db.prepare('SELECT * FROM edit_prompts WHERE admin=? AND expires>?').get(from,Date.now());
    if (!prompt || prompt.message_id !== message.reply_to_message?.message_id) return;
    const move = /^(\d{4}-\d{2}-\d{2})[ \t]+(\d{2}:\d{2})(?:\s*\|\s*([\s\S]{1,500}))?$/.exec((message.text || '').trim());
    try {
      if (!move) stop(400,'Ответь на исходное сообщение в формате: ГГГГ-ММ-ДД ЧЧ:ММ | комментарий (необязательно).');
      transaction(() => {
        const row = getBooking.get(prompt.booking);
        if (!row || row.status === 'cancelled') stop(409, 'Бронь недоступна для изменения.');
        const price = validateTime({ ...row, date: move[1], time: move[2] });
        if (row.total !== price.total) stop(400,'Новая дата меняет цену. Оформи новую бронь по соответствующему тарифу.');
        const seats = seatsFor({ ...row, ...price });
        const comment = move[3] ? inputText(move[3],500) : row.comment;
        db.prepare('UPDATE reservations SET start=?,end=?,comment=?,revision=revision+1 WHERE id=?').run(price.start,price.end,comment,row.id);
        db.prepare('DELETE FROM assignments WHERE booking=?').run(row.id);
        addSeats(row.id,row.zone,seats);
        db.prepare('DELETE FROM edit_prompts WHERE admin=?').run(from);
      });
      syncSoon(prompt.booking);
      await tg('sendMessage',{ chat_id:chat, text:'Дата и время изменены.' });
    } catch (error) {
      await tg('sendMessage',{ chat_id:chat, text:error instanceof RequestError ? error.message : 'Изменение не выполнено.' });
    }
    return;
  }
  if (!callback) return;
  const [action,id] = String(callback.data || '').split(':');
  let row = getBooking.get(id || '');
  let response = 'Действие недоступно.';
  try {
    if (!row) stop(404, 'Бронь не найдена.');
    if (action === 'contact') response = row.phone;
    if (action === 'payment') {
      row = await refreshPayment(row);
      response = paymentLabels[row.payment_status];
    }
    if (action === 'edit' && row.status !== 'cancelled') {
      const prompt = await tg('sendMessage',{
        chat_id:chat, text:`Перенос брони ${id.slice(0,8).toUpperCase()}\nОтветь на это сообщение: ГГГГ-ММ-ДД ЧЧ:ММ | комментарий (необязательно).\nВремя иркутское. Цена при переносе должна остаться прежней.`,
        reply_markup:{ force_reply:true, input_field_placeholder:'ГГГГ-ММ-ДД ЧЧ:ММ' }
      });
      db.prepare('REPLACE INTO edit_prompts VALUES(?,?,?,?)').run(from,id,prompt.message_id,Date.now()+10*60000);
      response = 'Ответь на сообщение бота с новым временем.';
    }
    if (action === 'confirm') {
      const result = db.prepare("UPDATE reservations SET status='confirmed',revision=revision+1 WHERE id=? AND status='pending' AND payment_status='paid' AND start>?").run(id,Date.now());
      response = result.changes ? 'Бронь подтверждена.' : 'Подтверждение доступно для будущей брони с оплаченной предоплатой.';
    }
    if (action === 'cancel') {
      const result = db.prepare("UPDATE reservations SET status='cancelled',payment_status=CASE WHEN payment_status='paid' THEN 'refund_due' ELSE payment_status END,revision=revision+1 WHERE id=? AND status<>'cancelled'").run(id);
      response = result.changes ? 'Бронь отменена. Для оплаченной брони проверь возврат.' : 'Бронь уже отменена.';
    }
  } catch (error) { response = error instanceof RequestError ? error.message : 'Действие не выполнено.'; }
  if (row) syncSoon(row.id);
  await tg('answerCallbackQuery',{ callback_query_id:callback.id, text:response });
}

const limits = new Map();
function limit(req, group, max) {
  const now = Date.now();
  for (const [key,value] of limits) if (value.until < now) limits.delete(key);
  const ip = req.socket.remoteAddress;
  const key = `${group}:${ip}`;
  const count = limits.get(key) || { value: 0, until: now + 60000 };
  limits.set(key,count);
  if (++count.value > max) stop(429,'Слишком много запросов. Попробуй через минуту.');
}
async function readJson(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) stop(415,'Неверный формат запроса.');
  let count = 0;
  const chunks = [];
  for await (const chunk of req) {
    count += chunk.length;
    if (count > 16000) stop(413,'Запрос слишком большой.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { stop(400,'Неверный формат запроса.'); }
}
function json(res, code, payload) {
  res.writeHead(code,{ 'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store' }).end(JSON.stringify(payload));
}
function secretMatches(value, expected) {
  if (!expected || typeof value !== 'string') return false;
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a,b);
}
function publicStatus(row) {
  const passCode = row.payment_status === 'paid' && row.status !== 'cancelled' ? getPassCode.get(row.id)?.code : null;
  const passUrl = passCode ? `${origin}/pass/${passCode}` : null;
  return {
    number: row.id.slice(0,8).toUpperCase(), status: statusLabels[row.status], payment: paymentLabels[row.payment_status],
    paid: row.payment_status === 'paid', total: row.total, deposit: row.deposit, balance: row.total-row.deposit,
    notified: Boolean(row.message_id), paymentUrl: row.status !== 'cancelled' && row.start > Date.now() && row.payment_status === 'pending' ? row.payment_url : null,
    pass: passUrl ? { url:passUrl, imageUrl:`${passUrl}.svg` } : null
  };
}
function sendPass(res, code, image) {
  const pass = getActivePass.get(code);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (image) {
    if (!pass) return res.writeHead(404).end();
    const qr = qrcode(0, 'M');
    qr.addData(`${origin}/pass/${code}`);
    qr.make();
    return res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' }).end(qr.createSvgTag(5, 20));
  }
  const title = pass ? 'Время регистрации брони' : 'QR-код недействителен';
  const date = pass ? `<p><time datetime="${new Date(pass.created).toISOString()}">${formatDate.format(pass.created)}</time> · Иркутск</p>` : '';
  res.writeHead(pass ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · PiXEL</title><link rel="stylesheet" href="/style.css?v=11"></head>
<body><main class="pass-check"><h1>${title}</h1>${date}</main></body></html>`);
}
const assets = /^(?:index\.html|style\.css|booking(?:-demo)?\.mjs|pricing\.mjs|qrcode-browser\.mjs|booking-browser\.js|app\.js|[a-z][a-z0-9-]*\.jpg)$/;
const types = { html:'text/html; charset=utf-8', css:'text/css; charset=utf-8', js:'text/javascript; charset=utf-8', mjs:'text/javascript; charset=utf-8', jpg:'image/jpeg' };
const browserRoutes = new Map([['/api/config', 'GET'], ['/api/bookings', 'POST'], ['/api/status', 'POST']]);

const server = createServer(async (req,res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  try {
    const url = new URL(req.url,'http://localhost');
    const path = url.pathname;
    const pass = /^\/pass\/([a-f0-9]{48})(\.svg)?$/.exec(path);
    if (pass && req.method === 'GET') {
      limit(req,'pass',120);
      return sendPass(res,pass[1],Boolean(pass[2]));
    }
    if (!path.startsWith('/api/')) {
      const file = path === '/' ? 'index.html' : path.slice(1);
      if (!assets.test(file) || !['GET','HEAD'].includes(req.method)) { res.writeHead(404).end(); return; }
      const asset = new URL(file,import.meta.url);
      try { statSync(asset); } catch { res.writeHead(404).end(); return; }
      res.writeHead(200,{ 'Content-Type':types[file.split('.').at(-1)], 'Cache-Control':'no-cache' });
      if (req.method === 'HEAD') res.end(); else createReadStream(asset).pipe(res);
      return;
    }
    const browserMethod = browserRoutes.get(path);
    const requestOrigin = req.headers.origin;
    const trustedOrigin = siteOrigins.has(requestOrigin);
    if (browserMethod) {
      res.setHeader('Vary', 'Origin');
      if (trustedOrigin) res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      if (req.method === 'OPTIONS') {
        if (!trustedOrigin || req.headers['access-control-request-method'] !== browserMethod) stop(403,'Запрос с другого сайта.');
        res.writeHead(204, { 'Access-Control-Allow-Methods': browserMethod, 'Access-Control-Allow-Headers': 'Content-Type' }).end();
        return;
      }
    }
    if (path === '/api/config' && req.method === 'GET') return json(res,200,{ ready,pcPlaces:ready ? pcPlaces : null,privacyUrl,testPayments });
    if (!ready) stop(503,'Онлайн-бронирование пока не подключено.');
    if (path === '/api/telegram' && req.method === 'POST') {
      if (!secretMatches(req.headers['x-telegram-bot-api-secret-token'],webhookSecret)) stop(403,'Доступ закрыт.');
      await telegramUpdate(await readJson(req));
      return json(res,200,{ ok:true });
    }
    if (path === '/api/payment' && req.method === 'POST') {
      limit(req,'hook',180);
      const event = await readJson(req);
      const object = event?.object;
      if (!/^[\da-f-]{36}$/.test(object?.id || '')) stop(400,'Неизвестный платёж.');
      const row = db.prepare('SELECT * FROM reservations WHERE payment_id=?').get(object.id) || getBooking.get(object.metadata?.booking || '');
      if (row) {
        const value = await payment('GET',object.id);
        applyPayment(row.id,value);
        syncSoon(row.id);
      }
      return json(res,200,{ ok:true });
    }
    if (path === '/api/bookings' && req.method === 'POST') {
      if (!trustedOrigin) stop(403,'Запрос с другого сайта.');
      limit(req,'booking',10);
      let row = saveBooking(validate(await readJson(req)));
      syncSoon(row.id);
      try { row = await preparePayment(row); } catch { row = getBooking.get(row.id); }
      syncSoon(row.id);
      return json(res,201,{ token:row.client_token,...publicStatus(row) });
    }
    if (path === '/api/status' && req.method === 'POST') {
      if (!trustedOrigin) stop(403,'Запрос с другого сайта.');
      limit(req,'status',60);
      const { token } = await readJson(req);
      const row = db.prepare('SELECT * FROM reservations WHERE client_token=?').get(typeof token === 'string' ? token : '');
      if (!row) stop(404,'Заявка не найдена.');
      return json(res,200,publicStatus(row));
    }
    stop(404,'Раздел не найден.');
  } catch (error) {
    if (!(error instanceof RequestError)) console.error('[PiXEL] Internal request error');
    if (!res.headersSent) json(res,error.status || 500,{ error:error instanceof RequestError ? error.message : 'Сервис временно недоступен.' });
  }
});
server.requestTimeout = 15000;

let busy = false;
if (ready) setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    const rows = db.prepare("SELECT id FROM reservations WHERE delivered<>revision LIMIT 20").all();
    const payments = db.prepare(`
      SELECT * FROM reservations WHERE (payment_status IN ('creating','pending') AND status<>'cancelled' AND start>?)
      OR (status='cancelled' AND payment_status IN ('creating','pending') AND payment_id IS NOT NULL AND created>?)
      ORDER BY created LIMIT 20
    `).all(Date.now(),Date.now()-3*86400000);
    await Promise.allSettled([...rows.map(row=>deliver(row.id)),...payments.map(row=>refreshPayment(row))]);
  } finally { busy = false; }
}, 7000).unref();

server.listen(port,env.PIXEL_HOST || '127.0.0.1',() => {
  console.log(`PiXEL · port ${port} · booking ${ready ? 'enabled' : 'awaiting configuration'}`);
});

