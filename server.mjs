import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const db = new DatabaseSync(process.env.PIXEL_DB || fileURLToPath(new URL('pixel.sqlite', import.meta.url)));
db.exec(`
  PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id), expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), zone TEXT, start INTEGER, minutes INTEGER, players INTEGER, status TEXT);
`);

const hash = (password, salt) => scryptSync(password, salt, 64);
const encode = password => {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + hash(password, salt).toString('hex');
};
const usernamePattern = /^[a-z0-9._-]{3,32}$/;
const validPassword = value => typeof value === 'string' && value.length >= 10 && value.length <= 128;
if (process.env.PIXEL_ADMIN_NAME || process.env.PIXEL_ADMIN_PASSWORD) {
  const name = process.env.PIXEL_ADMIN_NAME?.toLowerCase();
  const password = process.env.PIXEL_ADMIN_PASSWORD;
  if (!usernamePattern.test(name || '') || !validPassword(password)) throw Error('Invalid admin credentials');
  const existing = db.prepare('SELECT role FROM users WHERE name=?').get(name);
  if (!existing) db.prepare("INSERT INTO users(name,password,role) VALUES(?,?,'admin')").run(name, encode(password));
  else if (existing.role !== 'admin') throw Error('Admin name is already in use');
}

const guestHash = encode(randomBytes(24).toString('hex'));
const sessionTTL = 7 * 86400;
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const cookie = (value, age) => `pixel_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${process.env.PIXEL_SECURE === '1' ? '; Secure' : ''}`;
function currentUser(req) {
  const token = req.headers.cookie?.match(/(?:^|; )pixel_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!token) return {};
  const digest = tokenHash(token);
  const user = db.prepare('SELECT users.id,name,role FROM sessions JOIN users ON user_id=users.id WHERE token=? AND expires>?').get(digest, Date.now());
  return { user, digest };
}

const allowedFiles = /^(?:index\.html|style\.css|app\.js|account\.js|[a-z][a-z0-9-]*\.jpg)$/;
const types = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', jpg: 'image/jpeg' };
function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function failure(res, status, error) { send(res, status, { error }); }
async function readJson(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw Error('Неверный формат запроса.');
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw Error('Запрос слишком большой.');
  }
  return JSON.parse(body);
}

const attempts = new Map();
function limitAuth(req) {
  const now = Date.now();
  for (const [key, state] of attempts) if (state.until < now) attempts.delete(key);
  const key = req.socket.remoteAddress;
  const state = attempts.get(key) || { count: 0, until: now + 60_000 };
  attempts.set(key, state);
  return ++state.count > 16;
}

function bookingInput(data) {
  const { zone, date, time } = data;
  const players = Number(data.players);
  const minutes = Number(data.minutes);
  if (!['pc', 'ps'].includes(zone) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time) ||
      !Number.isInteger(players) || players < 1 || players > 30 || ![60, 120, 180, 300].includes(minutes)) return;
  const start = Date.parse(`${date}T${time}:00+08:00`);
  if (!Number.isFinite(start) || start < Date.now() || start > Date.now() + 90 * 86400000) return;
  const local = new Date(start + 8 * 3600000);
  if (local.toISOString().slice(0, 16) !== `${date}T${time}`) return;
  const day = local.getUTCDay();
  const hourMinute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const late = day === 0 || day >= 5;
  const yesterdayLate = day === 0 || day === 1 || day === 6;
  if (hourMinute < 60 && yesterdayLate && hourMinute + minutes <= 60) return { zone, players, minutes, start };
  if (hourMinute < 600 || hourMinute + minutes > (late ? 1500 : 1380)) return;
  return { zone, players, minutes, start };
}

createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const path = new URL(req.url, 'http://localhost').pathname;
  if (!path.startsWith('/api/')) {
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (!allowedFiles.test(file) || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404).end(); return; }
    const asset = new URL(file, import.meta.url);
    try { statSync(asset); } catch { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': types[file.split('.').at(-1)], 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') res.end(); else createReadStream(asset).pipe(res);
    return;
  }

  try {
    const { user, digest } = currentUser(req);
    if (req.method !== 'GET' && req.headers.origin) {
      const expected = process.env.PIXEL_ORIGIN || `http://${req.headers.host}`;
      if (req.headers.origin !== expected) return failure(res, 403, 'Запрос с другого сайта.');
    }
    if (path === '/api/session' && req.method === 'GET') return send(res, 200, { user: user || null });

    if (['/api/register','/api/login'].includes(path) && req.method === 'POST') {
      if (limitAuth(req)) return failure(res, 429, 'Слишком много попыток. Попробуй через минуту.');
      const data = await readJson(req);
      const name = typeof data.username === 'string' ? data.username.trim().toLowerCase() : '';
      const { password } = data;
      if (!usernamePattern.test(name) || !validPassword(password)) return failure(res, 400, 'Логин: 3–32 латинские буквы, цифры, точка, дефис или подчёркивание. Пароль: от 10 символов.');
      let account = db.prepare('SELECT * FROM users WHERE name=?').get(name);
      if (path === '/api/register') {
        if (account) return failure(res, 409, 'Такой логин уже занят.');
        const created = db.prepare("INSERT INTO users(name,password,role) VALUES(?,?,'user')").run(name, encode(password));
        account = { id: Number(created.lastInsertRowid) };
      } else {
        const [salt, stored] = (account?.password || guestHash).split(':');
        if (!timingSafeEqual(hash(password, salt), Buffer.from(stored, 'hex')) || !account) return failure(res, 401, 'Неверный логин или пароль.');
      }
      if (digest) db.prepare('DELETE FROM sessions WHERE token=?').run(digest);
      db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
      const token = randomBytes(32).toString('hex');
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(tokenHash(token), account.id, Date.now() + sessionTTL * 1000);
      res.setHeader('Set-Cookie', cookie(token, sessionTTL));
      return send(res, 200, { ok: true });
    }

    if (!user) return failure(res, 401, 'Войди или зарегистрируйся.');
    if (path === '/api/logout' && req.method === 'POST') {
      db.prepare('DELETE FROM sessions WHERE token=?').run(digest);
      res.setHeader('Set-Cookie', cookie('', 0));
      return send(res, 200, { ok: true });
    }
    if (path === '/api/bookings' && req.method === 'GET') {
      const fields = 'SELECT bookings.id, name, zone, start, minutes, players, status FROM bookings JOIN users ON user_id=users.id';
      const rows = user.role === 'admin'
        ? db.prepare(fields + " ORDER BY status='pending' DESC,start DESC LIMIT 200").all()
        : db.prepare(fields + ' WHERE user_id=? ORDER BY start DESC LIMIT 100').all(user.id);
      return send(res, 200, { rows });
    }
    if (path === '/api/bookings' && req.method === 'POST') {
      const booking = bookingInput(await readJson(req));
      if (!booking) return failure(res, 400, 'Выбери будущую дату и время в пределах графика клуба.');
      const { zone, start, minutes, players } = booking;
      if (db.prepare("SELECT id FROM bookings WHERE user_id=? AND zone=? AND start=? AND status IN ('pending','confirmed')").get(user.id,zone,start)) return failure(res,409,'Заявка на это время уже есть.');
      const row = db.prepare("INSERT INTO bookings(user_id,zone,start,minutes,players,status) VALUES(?,?,?,?,?,'pending')").run(user.id,zone,start,minutes,players);
      return send(res, 201, { id: Number(row.lastInsertRowid) });
    }
    if (path === '/api/decision' && req.method === 'POST') {
      if (user.role !== 'admin') return failure(res, 403, 'Нужны права администратора.');
      const { id, status } = await readJson(req);
      if (!Number.isInteger(id) || !['confirmed','declined'].includes(status)) return failure(res,400,'Неверный статус заявки.');
      const row = db.prepare("SELECT * FROM bookings WHERE id=? AND status='pending'").get(id);
      if (!row) return failure(res,409,'Заявка уже обработана.');
      if (status === 'confirmed' && row.start < Date.now()) return failure(res,409,'Время заявки уже прошло.');
      if (status === 'confirmed' && row.zone === 'ps' && db.prepare("SELECT id FROM bookings WHERE zone='ps' AND status='confirmed' AND start<? AND start+minutes*60000>?").get(row.start+row.minutes*60000,row.start)) return failure(res,409,'TV-зона уже забронирована на это время.');
      db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status,id);
      return send(res,200,{ ok:true });
    }
    return failure(res,404,'Раздел не найден.');
  } catch (error) {
    if (error instanceof SyntaxError || error.message.startsWith('Неверный формат') || error.message.startsWith('Запрос слишком')) return failure(res,400,'Неверный формат запроса.');
    console.error(error.message);
    return failure(res,500,'Сервис временно недоступен.');
  }
}).listen(Number(process.env.PORT || 8787), process.env.PIXEL_HOST || '127.0.0.1', () => {
  console.log(`PiXEL: http://localhost:${process.env.PORT || 8787}`);
});

