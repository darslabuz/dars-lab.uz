// DARS LAB — Cloudflare Worker: anonim statistika va markaziy admin API.
// Statik sahifalar (index.html, admin/) Workers Assets orqali beriladi; bu kod faqat /api/* ga javob beradi.

import { teacher, invites, TEACHER_SCHEMA } from './teacher.js';

const SESSION_COOKIE = '__Host-dl_admin';
const SESSION_SECONDS = 8 * 60 * 60;
const PBKDF2_ITER = 100000;
const MAX_FAILED_LOGINS = 8;
const MAX_EVENTS_PER_DEVICE_DAY = 300;
const AI_MODEL = '@cf/openai/gpt-oss-120b';
const AI_PER_IP_DAY = 40;
const AI_TOTAL_DAY = 200;
const IMG_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const IMG_PER_IP_DAY = 30, IMG_TOTAL_DAY = 120;
const EVENT_TYPES = new Set(['visit', 'lesson_created', 'plan_added', 'assessment_created', 'resource_saved', 'reflection_saved']);
const PUBLIC_ORIGINS = ['https://darslabuz.github.io'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LOGIN_RE = /^[A-Za-z0-9._-]{3,40}$/;

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY, login TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE, expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_attempts_ip ON login_attempts (ip, created_at)`,
  `CREATE TABLE IF NOT EXISTS ai_usage (ip TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_ai_usage ON ai_usage (created_at, ip)`,
  `CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, device TEXT NOT NULL, type TEXT NOT NULL, subject TEXT, grade TEXT, edu TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_events_device ON events (device, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_events_type ON events (type, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_events_created ON events (created_at)`,
  ...TEACHER_SCHEMA
];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return new Response('Topilmadi', { status: 404 });
    try {
      return await route(req, env, url);
    } catch (err) {
      console.error(err && err.stack || err);
      return json({ error: 'Serverda kutilmagan xatolik yuz berdi.' }, 500);
    }
  }
};

async function route(req, env, url) {
  const p = url.pathname, m = req.method;
  if (p === '/api/events') return events(req, env, url);
  if (p === '/api/ai') return ai(req, env, url);
  if (p === '/api/health' && m === 'GET') return json({ status: 'ok' });
  if (p.startsWith('/api/t/')) return teacher(req, env, url, {
    json, readJson, clientIp, clean, iso, passwordProblem, hashPassword, verifyPassword, sameSecret, sha256Hex,
    token: () => b64url(crypto.getRandomValues(new Uint8Array(32)))
  }, PUBLIC_ORIGINS);
  if (m !== 'GET' && req.headers.get('Origin') !== url.origin) return json({ error: 'So‘rov manbasi ruxsat etilmagan.' }, 403);
  if (p === '/api/auth/status' && m === 'GET') return authStatus(req, env);
  if (p === '/api/auth/setup' && m === 'POST') return setup(req, env);
  if (p === '/api/auth/login' && m === 'POST') return login(req, env);
  if (p === '/api/auth/logout' && m === 'POST') return logout(req, env);
  if (p === '/api/auth/password' && m === 'POST') return changePassword(req, env);
  if (p === '/api/admin/summary' && m === 'GET') return summary(req, env);
  if (p === '/api/admin/invites' && (m === 'GET' || m === 'POST')) {
    if (!(await getSession(req, env))) return json({ error: 'Avval tizimga kiring.' }, 401);
    return invites(req, env, { json, readJson, iso });
  }
  return json({ error: 'Topilmadi.' }, 404);
}

// ---------- Anonim hodisalar (asosiy saytdan) ----------
async function events(req, env, url) {
  const origin = req.headers.get('Origin');
  const allowed = !!origin && (origin === url.origin || PUBLIC_ORIGINS.includes(origin));
  const cors = allowed ? {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
  if (req.method !== 'POST') return json({ error: 'Faqat POST.' }, 405, cors);
  if (!allowed) return json({ error: 'So‘rov manbasi ruxsat etilmagan.' }, 403);
  const body = await readJson(req, 2048);
  const device = String(body && body.device || '');
  const type = String(body && body.type || '');
  if (!UUID_RE.test(device) || !EVENT_TYPES.has(type)) return json({ error: 'Noto‘g‘ri so‘rov.' }, 400, cors);

  const today = await env.DB.prepare(
    `SELECT COUNT(*) AS n, SUM(type = 'visit') AS visits FROM events WHERE device = ? AND created_at >= date('now')`
  ).bind(device).first();
  if (Number(today.n) >= MAX_EVENTS_PER_DEVICE_DAY) return json({ error: 'Kunlik limit.' }, 429, cors);
  if (type === 'visit' && Number(today.visits) > 0) return new Response(null, { status: 204, headers: cors });

  const lesson = type === 'lesson_created';
  await env.DB.prepare(`INSERT INTO events (device, type, subject, grade, edu) VALUES (?, ?, ?, ?, ?)`)
    .bind(device, type, lesson ? clean(body.subject) : null, lesson ? clean(body.grade) : null, lesson ? clean(body.edu) : null)
    .run();
  return new Response(null, { status: 204, headers: cors });
}

// ---------- AI yordamchi (Cloudflare Workers AI) ----------
const AI_SYSTEM = 'Siz o‘zbek o‘qituvchilariga yordam beruvchi tajribali metodistsiz. Faqat o‘zbek tilida, lotin yozuvida, sodda va aniq yozing. Ilmiy faktlar va formulalarda xato qilmang, ishonchingiz komil bo‘lmasa shuni ayting. Jadval, Markdown va LaTeX ishlatmang: kasrni 2/5, ildizni √ ko‘rinishida oddiy matnda yozing. Fizikada kuchlanishni U bilan belgilang.';

async function ai(req, env, url) {
  const origin = req.headers.get('Origin');
  const allowed = !!origin && (origin === url.origin || PUBLIC_ORIGINS.includes(origin));
  const cors = allowed ? {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
  if (req.method !== 'POST') return json({ error: 'Faqat POST.' }, 405, cors);
  if (!allowed) return json({ error: 'So‘rov manbasi ruxsat etilmagan.' }, 403);
  if (!env.AI) return json({ error: 'AI yordamchi ulanmagan.' }, 503, cors);
  const body = await readJson(req, 12000);
  if (body && body.mode === 'image') return aiImage(req, env, body, cors);
  const task = body && aiTask(body);
  if (!task) return json({ error: 'Noto‘g‘ri so‘rov.' }, 400, cors);

  const ip = clientIp(req);
  const used = await env.DB.prepare(
    `SELECT COUNT(*) AS total, SUM(ip = ?) AS mine FROM ai_usage WHERE created_at >= date('now') AND ip NOT LIKE 'img:%'`
  ).bind(ip).first();
  if (Number(used.mine) >= AI_PER_IP_DAY || Number(used.total) >= AI_TOTAL_DAY) {
    return json({ error: 'Bugungi AI so‘rovlari limiti tugadi. Ertaga qayta urinib ko‘ring.' }, 429, cors);
  }
  await env.DB.prepare(`INSERT INTO ai_usage (ip) VALUES (?)`).bind(ip).run();

  let text = '';
  try {
    const r = await env.AI.run(AI_MODEL, { messages: task.messages, max_tokens: task.maxTokens, reasoning_effort: task.effort || 'low' });
    text = String(r?.choices?.[0]?.message?.content || r?.response || '').trim();
  } catch (err) {
    console.error('AI', err && err.message || err);
  }
  const result = text && task.parse(text);
  if (!result) return json({ error: 'AI javob bera olmadi. Birozdan so‘ng qayta urinib ko‘ring.' }, 502, cors);
  return json(result, 200, cors);
}

// Slayd rasmlari matn so‘rovlaridan alohida limitlanadi (ai_usage jadvalida “img:” belgisi bilan).
async function aiImage(req, env, b, cors) {
  const prompt = cut(b.prompt, 300);
  if (!prompt) return json({ error: 'Noto‘g‘ri so‘rov.' }, 400, cors);
  const key = 'img:' + clientIp(req);
  const used = await env.DB.prepare(
    `SELECT COUNT(*) AS total, SUM(ip = ?) AS mine FROM ai_usage WHERE created_at >= date('now') AND ip LIKE 'img:%'`
  ).bind(key).first();
  if (Number(used.mine) >= IMG_PER_IP_DAY || Number(used.total) >= IMG_TOTAL_DAY) {
    return json({ error: 'Bugungi rasm limiti tugadi. Ertaga qayta urinib ko‘ring.' }, 429, cors);
  }
  await env.DB.prepare(`INSERT INTO ai_usage (ip) VALUES (?)`).bind(key).run();
  try {
    const r = await env.AI.run(IMG_MODEL, { prompt: 'Minimalist flat vector art, soft colors, plain light background, pure picture without any writing, captions, logos or watermarks. Scene: ' + prompt, steps: 4 });
    if (r && r.image) return json({ image: r.image }, 200, cors);
  } catch (err) {
    console.error('AI image', err && err.message || err);
  }
  return json({ error: 'Rasm yaratilmadi. Birozdan so‘ng qayta urinib ko‘ring.' }, 502, cors);
}

function cut(v, n) { return String(v ?? '').trim().slice(0, n); }
// Model taqiqqa qaramay LaTeX yozib qo‘yishi mumkin: oddiy matnga o‘giramiz.
const LATEX = { times: '×', cdot: '·', div: '÷', pm: '±', approx: '≈', neq: '≠', le: '≤', leq: '≤', ge: '≥', geq: '≥', Omega: 'Ω', pi: 'π', Delta: 'Δ', alpha: 'α', beta: 'β', rightarrow: '→', to: '→', Rightarrow: '⇒', circ: '°', degree: '°', infty: '∞' };
function plain(v) {
  let s = String(v ?? '');
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|boxed)\s*\{([^{}]*)\}/g, '$1');
  const part = x => /^[\p{L}\p{N}.,]+$/u.test(x.trim()) ? x.trim() : '(' + x.trim() + ')';
  for (let i = 0; i < 3; i++) {
    s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (m, a, b) => part(a) + '/' + part(b));
    s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, (m, a) => '√' + part(a));
  }
  return s.replace(/\\[\[\]()]/g, '')
    .replace(/\$\$?([^$\n]+)\$\$?/g, '$1')
    .replace(/\\(?:left|right)(?![a-z])/g, '')
    .replace(/\\([A-Za-z]+)/g, (m, w) => Object.hasOwn(LATEX, w) ? LATEX[w] : m)
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/\\%/g, '%')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function strings(v, max) { return Array.isArray(v) ? v.map(x => cut(plain(x).replace(/^\s*\d{1,2}[.)]\s+/, ''), 4000)).filter(Boolean).slice(0, max) : []; }
function jsonIn(text) {
  try { return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { return null; }
}

const ASSESS_RULES = {
  'Test savollari': 'Aynan 5 ta test savoli tuzing: har birida A–D variantlar va to‘g‘ri javob.',
  'Amaliy topshiriq': '5 ta amaliy topshiriq tuzing: o‘quvchi o‘zi bajaradi, hisoblaydi yoki biror narsa yasaydi. A, B, C, D variantli test tuzmang. Har birida vazifa va kutilayotgan natija bo‘lsin.',
  'Baholash rubrikasi': '4–5 ta baholash mezonidan iborat rubrika tuzing: har bir bandda mezon nomi va 3, 2, 1 ball uchun tavsif. Test savoli tuzmang. Har bir mezon "questions" massivining alohida elementi bo‘lsin, sarlavha yozmang.',
  'Formativ baholash': '5 ta formativ baholash savoli yoki qisqa topshirig‘ini tuzing: ochiq savollar, tushunishni tekshiradi. A, B, C, D variantli test tuzmang.'
};

function aiTask(b) {
  const sys = extra => ({ role: 'system', content: extra ? AI_SYSTEM + ' ' + extra : AI_SYSTEM });
  if (b.mode === 'chat') {
    const list = (Array.isArray(b.messages) ? b.messages : []).slice(-6)
      .map(m => ({ role: m && m.role === 'assistant' ? 'assistant' : 'user', content: cut(m && m.content, 1200) }))
      .filter(m => m.content);
    if (!list.length || list[list.length - 1].role !== 'user') return null;
    const about = cut(b.about, 200);
    return {
      messages: [sys('Javob 180 so‘zdan oshmasin.' + (about ? ' O‘qituvchi hozir ishlayotgan dars: ' + about : '')), ...list],
      maxTokens: 1200,
      parse: t => ({ reply: plain(t).slice(0, 4000) })
    };
  }
  if (b.mode === 'lesson') {
    const l = {
      talim_turi: cut(b.edu, 60), fan: cut(b.subject, 80), sinf: cut(b.grade, 40), mavzu: cut(b.topic, 200),
      davomiylik: cut(b.duration, 20), yondashuv: cut(b.approach, 60), daraja: cut(b.level, 40), talab: cut(b.needs, 600)
    };
    if (!l.fan || !l.sinf || !l.mavzu) return null;
    return {
      messages: [sys('Faqat bitta JSON obyekt qaytaring, boshqa matn yozmang.'), { role: 'user', content:
        'Quyidagi dars uchun ishlanma tuzing: ' + JSON.stringify(l) + '. JSON shakli: {"goals":"maqsad","outcomes":["3-4 natija"],"stages":[["bosqich nomi",daqiqa]],"activities":"o‘qituvchi va o‘quvchi faoliyati, topshiriqlar","assessment":"baholash usuli","criteria":["3-4 mezon"]}. Bosqich daqiqalari yig‘indisi dars davomiyligiga teng bo‘lsin.' }],
      maxTokens: 3000,
      parse: t => {
        const j = jsonIn(t);
        if (!j) return null;
        const stages = (Array.isArray(j.stages) ? j.stages : [])
          .filter(s => Array.isArray(s) && s[0]).map(s => [cut(plain(s[0]), 200), parseInt(s[1], 10) || 0]).slice(0, 10);
        const out = { goals: cut(plain(j.goals), 800), outcomes: strings(j.outcomes, 6), stages, activities: cut(plain(j.activities), 3000),
          assessment: cut(plain(j.assessment), 1200), criteria: strings(j.criteria, 6) };
        return out.goals && out.outcomes.length && stages.length ? out : null;
      }
    };
  }
  if (b.mode === 'slides') {
    const l = {
      fan: cut(b.subject, 80), sinf: cut(b.grade, 40), mavzu: cut(b.topic, 200), davomiylik: cut(b.duration, 20), maqsad: cut(b.goals, 800),
      natijalar: cut(b.outcomes, 1200), bosqichlar: cut(b.stages, 1200), faoliyat: cut(b.activities, 3000), baholash: cut(b.assessment, 1000)
    };
    if (!l.mavzu) return null;
    return {
      messages: [sys('Faqat bitta JSON obyekt qaytaring, boshqa matn yozmang.'), { role: 'user', content:
        'Quyidagi dars uchun o‘quvchilarga ko‘rsatiladigan taqdimot tuzing: ' + JSON.stringify(l) + '. 8–10 ta slayd: dars maqsadi, avvalgi bilimlarni eslash, yangi mavzu tushuntirishi (2–4 slayd, aniq ta’rif, formula va misollar bilan), amaliy topshiriq, tekshirish savollari, xulosa va uyga vazifa. Mavzu sarlavhasi slaydini yozmang. Har slaydda qisqa sarlavha va 2–5 ta qisqa band (har biri 120 belgidan oshmasin). "note" — o‘qituvchi uchun 1–2 gapli izoh. "image" — faqat 3–4 ta eng mos slaydda: slayd mazmuniga mos rasm tavsifi INGLIZ tilida, aniq buyumlar va manzara (oddiy manzara yoki buyum; sxema, diagramma, tenglama, formula, yozuv, harf va raqam so‘ramang). "cover" — butun mavzuga mos muqova rasmi tavsifi ingliz tilida. O‘zbek adabiy tilida, maktab darsligidagi atamalar bilan (masalan, “o‘nli kasr”) to‘g‘ri gap tuzing; savol va topshiriqlar mantiqan aniq bo‘lsin. Har bir fakt va hisob-kitobni tekshiring. JSON shakli: {"cover":"...","slides":[{"title":"...","bullets":["..."],"note":"...","image":"..."}]}' }],
      maxTokens: 8000,
      effort: 'medium',
      parse: t => {
        const j = jsonIn(t);
        const slides = (Array.isArray(j?.slides) ? j.slides : [])
          .map(x => ({ title: cut(plain(x?.title), 150), bullets: strings(x?.bullets, 7).map(v => cut(v.replace(/\s*\n\s*/g, ' '), 300)), note: cut(plain(x?.note).replace(/\s*\n\s*/g, ' '), 600), image: cut(String(x?.image || '').replace(/\s+/g, ' '), 300) }))
          .filter(x => x.title && x.bullets.length).slice(0, 12);
        return slides.length ? { slides, cover: cut(String(j.cover || '').replace(/\s+/g, ' '), 300) } : null;
      }
    };
  }
  if (b.mode === 'assessment') {
    const topic = cut(b.topic, 200), type = cut(b.type, 60);
    if (!topic) return null;
    return {
      messages: [sys('Faqat bitta JSON obyekt qaytaring, boshqa matn yozmang.'), { role: 'user', content:
        'Mavzu: ' + topic + '. Baholash turi: ' + type + '. ' + (ASSESS_RULES[type] || ASSESS_RULES['Formativ baholash']) + ' Bandlar boshiga tartib raqami qo‘ymang. Har bir hisob-kitobni o‘zingiz qayta yechib, to‘g‘ri javob harfi mos kelishini tekshiring. JSON shakli: {"questions":["..."]}' }],
      maxTokens: 6000,
      effort: 'medium',
      parse: t => { const q = strings(jsonIn(t)?.questions, 8); return q.length ? { questions: q } : null; }
    };
  }
  return null;
}

// ---------- Admin autentifikatsiyasi ----------
async function authStatus(req, env) {
  const admins = await adminCount(env);
  const session = await getSession(req, env);
  return json({
    needsSetup: admins === 0,
    setupEnabled: admins === 0 && !!env.ADMIN_SETUP_CODE,
    authenticated: !!session,
    admin: session ? { login: session.login, lastLoginAt: iso(session.last_login_at) } : null
  });
}

async function setup(req, env) {
  if (await adminCount(env) > 0) return json({ error: 'Administrator allaqachon yaratilgan.' }, 409);
  if (!env.ADMIN_SETUP_CODE) return json({ error: 'Sozlash kodi Cloudflare’da o‘rnatilmagan.' }, 403);
  const ip = clientIp(req);
  if (await tooManyAttempts(env, ip)) return json({ error: 'Urinishlar soni oshib ketdi. 15 daqiqadan keyin qayta urinib ko‘ring.' }, 429);
  const b = await readJson(req, 4096) || {};
  if (!(await sameSecret(String(b.code || '').trim(), String(env.ADMIN_SETUP_CODE).trim()))) {
    await recordFailure(env, ip);
    return json({ error: 'Sozlash kodi noto‘g‘ri.' }, 401);
  }
  const loginName = String(b.login || '').trim();
  const password = String(b.password || '');
  if (!LOGIN_RE.test(loginName)) return json({ error: 'Login 3–40 belgi: lotin harfi, raqam, nuqta, chiziqcha.' }, 400);
  const pwError = passwordProblem(password);
  if (pwError) return json({ error: pwError }, 400);
  const res = await env.DB.prepare(
    `INSERT INTO admins (login, pass_hash) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM admins)`
  ).bind(loginName, await hashPassword(password)).run();
  if (!res.meta || !res.meta.changes) return json({ error: 'Administrator allaqachon yaratilgan.' }, 409);
  const admin = await env.DB.prepare(`SELECT id, login FROM admins WHERE login = ?`).bind(loginName).first();
  return startSession(env, admin);
}

async function login(req, env) {
  const ip = clientIp(req);
  if (await tooManyAttempts(env, ip)) return json({ error: 'Urinishlar soni oshib ketdi. 15 daqiqadan keyin qayta urinib ko‘ring.' }, 429);
  const b = await readJson(req, 4096) || {};
  const loginName = String(b.login || '').trim();
  const password = String(b.password || '');
  if (!loginName || !password || password.length > 200) return json({ error: 'Login va parolni kiriting.' }, 400);
  const admin = await env.DB.prepare(`SELECT id, login, pass_hash FROM admins WHERE login = ?`).bind(loginName).first();
  const ok = admin ? await verifyPassword(password, admin.pass_hash) : (await hashPassword(password), false);
  if (!ok) {
    await recordFailure(env, ip);
    return json({ error: 'Login yoki parol noto‘g‘ri.' }, 401);
  }
  await env.DB.prepare(`DELETE FROM login_attempts WHERE ip = ? OR created_at < datetime('now', '-1 day')`).bind(ip).run();
  return startSession(env, admin);
}

async function logout(req, env) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(await sha256Hex(token)).run();
  return json({ authenticated: false }, 200, { 'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
}

async function changePassword(req, env) {
  const session = await getSession(req, env);
  if (!session) return json({ error: 'Avval tizimga kiring.' }, 401);
  const ip = clientIp(req);
  if (await tooManyAttempts(env, ip)) return json({ error: 'Urinishlar soni oshib ketdi. 15 daqiqadan keyin qayta urinib ko‘ring.' }, 429);
  const b = await readJson(req, 4096) || {};
  const admin = await env.DB.prepare(`SELECT pass_hash FROM admins WHERE id = ?`).bind(session.admin_id).first();
  if (!admin || !(await verifyPassword(String(b.current || ''), admin.pass_hash))) {
    await recordFailure(env, ip);
    return json({ error: 'Joriy parol noto‘g‘ri.' }, 401);
  }
  const pwError = passwordProblem(String(b.next || ''));
  if (pwError) return json({ error: pwError }, 400);
  const tokenHash = await sha256Hex(readCookie(req, SESSION_COOKIE));
  await env.DB.batch([
    env.DB.prepare(`UPDATE admins SET pass_hash = ? WHERE id = ?`).bind(await hashPassword(String(b.next)), session.admin_id),
    env.DB.prepare(`DELETE FROM sessions WHERE admin_id = ? AND token_hash <> ?`).bind(session.admin_id, tokenHash)
  ]);
  return json({ ok: true });
}

async function startSession(env, admin) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`),
    env.DB.prepare(`INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, ?, datetime('now', '+${SESSION_SECONDS} seconds'))`)
      .bind(await sha256Hex(token), admin.id),
    env.DB.prepare(`UPDATE admins SET last_login_at = datetime('now') WHERE id = ?`).bind(admin.id)
  ]);
  return json({ authenticated: true, admin: { login: admin.login } }, 200, {
    'Set-Cookie': `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`
  });
}

async function getSession(req, env) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    `SELECT s.admin_id, a.login, a.last_login_at FROM sessions s JOIN admins a ON a.id = s.admin_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
  ).bind(await sha256Hex(token)).first();
}

// ---------- Statistika ----------
async function summary(req, env) {
  if (!(await getSession(req, env))) return json({ error: 'Avval tizimga kiring.' }, 401);
  const q = (sql) => env.DB.prepare(sql);
  const [totals, devices, monthly, daily, subjects, edu, grades, recent] = await env.DB.batch([
    q(`SELECT type, COUNT(*) AS n FROM events WHERE type <> 'visit' GROUP BY type`),
    q(`SELECT COUNT(DISTINCT device) AS total,
              COUNT(DISTINCT CASE WHEN created_at >= date('now') THEN device END) AS today,
              COUNT(DISTINCT CASE WHEN created_at >= datetime('now', '-7 days') THEN device END) AS d7,
              COUNT(DISTINCT CASE WHEN created_at >= datetime('now', '-30 days') THEN device END) AS d30
       FROM events`),
    q(`SELECT strftime('%Y-%m', created_at) AS month, SUM(type = 'lesson_created') AS lessons, COUNT(DISTINCT device) AS devices
       FROM events WHERE created_at >= date('now', 'start of month', '-11 months') GROUP BY month ORDER BY month`),
    q(`SELECT date(created_at) AS day, COUNT(DISTINCT device) AS devices, SUM(type <> 'visit') AS actions
       FROM events WHERE created_at >= date('now', '-29 days') GROUP BY day ORDER BY day`),
    q(`SELECT MIN(subject) AS name, COUNT(*) AS n FROM events WHERE type = 'lesson_created' AND subject IS NOT NULL
       GROUP BY lower(subject) ORDER BY n DESC LIMIT 15`),
    q(`SELECT MIN(edu) AS name, COUNT(*) AS n FROM events WHERE type = 'lesson_created' AND edu IS NOT NULL
       GROUP BY lower(edu) ORDER BY n DESC LIMIT 10`),
    q(`SELECT MIN(grade) AS name, COUNT(*) AS n FROM events WHERE type = 'lesson_created' AND grade IS NOT NULL
       GROUP BY lower(grade) ORDER BY n DESC LIMIT 15`),
    q(`SELECT type, subject, grade, created_at FROM events WHERE type <> 'visit' ORDER BY created_at DESC, id DESC LIMIT 12`)
  ]);
  const rows = (r) => (r && r.results) || [];
  const d = rows(devices)[0] || {};
  return json({
    totals: Object.fromEntries(rows(totals).map((r) => [r.type, Number(r.n)])),
    devices: { total: Number(d.total || 0), today: Number(d.today || 0), d7: Number(d.d7 || 0), d30: Number(d.d30 || 0) },
    monthly: rows(monthly).map((r) => ({ month: r.month, lessons: Number(r.lessons || 0), devices: Number(r.devices || 0) })),
    daily: rows(daily).map((r) => ({ day: r.day, devices: Number(r.devices || 0), actions: Number(r.actions || 0) })),
    subjects: rows(subjects).map(named),
    edu: rows(edu).map(named),
    grades: rows(grades).map(named),
    recent: rows(recent).map((r) => ({ type: r.type, subject: r.subject, grade: r.grade, at: iso(r.created_at) })),
    generatedAt: new Date().toISOString()
  }, 200, { 'Cache-Control': 'no-store' });
}

// ---------- Yordamchilar ----------
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers }
  });
}

async function readJson(req, maxBytes) {
  try {
    const text = await req.text();
    if (text.length > maxBytes) return null;
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function clean(v) {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || null;
}

function named(r) { return { name: r.name, count: Number(r.n) }; }
function iso(sqlTime) { return sqlTime ? String(sqlTime).replace(' ', 'T') + 'Z' : null; }
function clientIp(req) { return req.headers.get('CF-Connecting-IP') || 'unknown'; }

async function adminCount(env) {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM admins`).first();
  return Number(r && r.n || 0);
}

async function tooManyAttempts(env, ip) {
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND created_at > datetime('now', '-15 minutes')`
  ).bind(ip).first();
  return Number(r && r.n || 0) >= MAX_FAILED_LOGINS;
}

async function recordFailure(env, ip) {
  await env.DB.prepare(`INSERT INTO login_attempts (ip) VALUES (?)`).bind(ip).run();
}

function passwordProblem(pw) {
  if (!pw) return 'Parolni kiriting.';
  if (pw.length > 200) return 'Parol juda uzun.';
  return null;
}

function readCookie(req, name) {
  const header = req.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITER}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ITER))}`;
}

async function verifyPassword(password, stored) {
  const [alg, iter, salt, hash] = String(stored).split('$');
  if (alg !== 'pbkdf2' || !salt || !hash) return false;
  return bytesEqual(await pbkdf2(password, unb64(salt), Number(iter)), unb64(hash));
}

async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return bytesEqual(new Uint8Array(ha), new Uint8Array(hb));
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function sha256Hex(s) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
}

function b64(bytes) { return btoa(String.fromCharCode(...bytes)); }
function unb64(s) { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); }
function b64url(bytes) { return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
