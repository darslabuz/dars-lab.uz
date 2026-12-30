// O‘qituvchi akkauntlari, qurilmalararo sinxronlash, maktab (jamoa) va ulashish API’si: /api/t/*
// Kirish Authorization: Bearer kaliti bilan — sayt github.io’dan ham ishlashi uchun cookie ishlatilmaydi.

export const TEACHER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS schools (id INTEGER PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS teachers (id INTEGER PRIMARY KEY, login TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, pass_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL, school_id INTEGER, role TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_teachers_school ON teachers (school_id)`,
  `CREATE TABLE IF NOT EXISTS teacher_sessions (token_hash TEXT PRIMARY KEY, teacher_id INTEGER NOT NULL, expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS teacher_docs (teacher_id INTEGER PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS shares (id INTEGER PRIMARY KEY, school_id INTEGER NOT NULL, teacher_id INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_shares_school ON shares (school_id, id)`,
  `CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), used_at TEXT, used_by TEXT)`
];

const SESSION_DAYS = 30;
const MAX_DOC_BYTES = 1800000;
const MAX_SHARE_BYTES = 200000;
const MAX_SHARES_PER_TEACHER = 100;
const REG_PER_IP_DAY = 30, REG_TOTAL_DAY = 300;
const LOCKED = 'Urinishlar soni oshib ketdi. 15 daqiqadan keyin qayta urinib ko‘ring.';
const KINDS = new Set(['lesson', 'template', 'unit']);
const LOGIN_RE = /^[A-Za-z0-9._-]{3,40}$/;

export async function teacher(req, env, url, h, publicOrigins) {
  const origin = req.headers.get('Origin');
  const allowed = !!origin && (origin === url.origin || publicOrigins.includes(origin));
  const cors = allowed ? {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
  // Brauzer bir xil manbadagi GET so‘rovida Origin yubormaydi; yozuvchi so‘rovlarda esa shart.
  if (req.method !== 'GET' && !allowed) return h.json({ error: 'So‘rov manbasi ruxsat etilmagan.' }, 403);
  const res = await handle(req, env, url, h);
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
  out.headers.set('Cache-Control', 'no-store');
  return out;
}

async function handle(req, env, url, h) {
  const path = url.pathname.slice('/api/t/'.length), m = req.method;
  const body = m === 'GET' ? {} : (await h.readJson(req, path === 'sync' ? 2000000 : 300000)) || {};
  const fail = (status, error) => h.json({ error }, status);
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);

  // Muvaffaqiyatsiz urinishlar: bitta login uchun 8 ta, bitta IP uchun 40 ta (maktabda IP umumiy bo‘ladi).
  const ip = h.clientIp(req);
  const locked = async (key, max) => Number((await q(`SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND created_at > datetime('now', '-15 minutes')`, key).first()).n) >= max;
  const miss = (...keys) => env.DB.batch(keys.map(k => q(`INSERT INTO login_attempts (ip) VALUES (?)`, k)));
  const isLocked = async login => (await locked('t:' + ip, 40)) || (await locked('t:' + ip + ':' + login, 8));

  const newSession = async (t, extra) => {
    const token = h.token();
    await env.DB.batch([
      q(`DELETE FROM teacher_sessions WHERE expires_at < datetime('now')`),
      q(`INSERT INTO teacher_sessions (token_hash, teacher_id, expires_at) VALUES (?, ?, datetime('now', '+${SESSION_DAYS} days'))`, await h.sha256Hex(token), t.id)
    ]);
    return h.json({ token, login: t.login, name: t.name, ...extra });
  };

  if (path === 'register' && m === 'POST') {
    const login = String(body.login || '').trim().toLowerCase(), name = h.clean(body.name), password = String(body.password || '');
    if (!LOGIN_RE.test(login)) return fail(400, 'Login 3–40 belgi: lotin harfi, raqam, nuqta, chiziqcha.');
    if (!name) return fail(400, 'Ismingizni kiriting.');
    const bad = h.passwordProblem(password);
    if (bad) return fail(400, bad);
    const count = await q(`SELECT COUNT(*) AS total, SUM(ip = ?) AS mine FROM login_attempts WHERE ip LIKE 'reg:%' AND created_at > datetime('now', '-1 day')`, 'reg:' + ip).first();
    if (Number(count.mine) >= REG_PER_IP_DAY || Number(count.total) >= REG_TOTAL_DAY) return fail(429, 'Bugun yangi akkaunt ochish limiti tugadi. Ertaga urinib ko‘ring.');
    // Ro‘yxatdan o‘tish faqat taklif bilan: maktab kodi (ko‘p martalik) yoki administrator kodi (bir martalik).
    // Kod login bandligidan oldin tekshiriladi, aks holda begona odam loginlarni bilib olishi mumkin.
    const invite = String(body.invite || '').replace(/[\s-]/g, '').toUpperCase();
    if (!invite) return fail(400, 'Taklif kodini kiriting.');
    if (await isLocked('invite')) return fail(429, LOCKED);
    const school = await q(`SELECT id FROM schools WHERE code = ?`, invite).first();
    const single = !school && await q(`SELECT code FROM invites WHERE code = ? AND used_at IS NULL`, invite).first();
    if (!school && !single) { await miss('t:' + ip, 't:' + ip + ':invite'); return fail(403, 'Taklif kodi noto‘g‘ri yoki ishlatilgan.'); }
    if (await q(`SELECT id FROM teachers WHERE login = ?`, login).first()) return fail(409, 'Bu login band.');
    const recovery = code(12);
    const passHash = await h.hashPassword(password), recoveryHash = await h.sha256Hex(recovery);
    if (single) {
      const used = await q(`UPDATE invites SET used_at = datetime('now'), used_by = ? WHERE code = ? AND used_at IS NULL`, login, invite).run();
      if (!used.meta.changes) return fail(403, 'Taklif kodi noto‘g‘ri yoki ishlatilgan.');
    }
    const added = await q(`INSERT OR IGNORE INTO teachers (login, name, pass_hash, recovery_hash, school_id, role) VALUES (?, ?, ?, ?, ?, ?)`,
      login, name, passHash, recoveryHash, school ? school.id : null, school ? 'teacher' : null).run();
    if (!added.meta.changes) {
      if (single) await q(`UPDATE invites SET used_at = NULL, used_by = NULL WHERE code = ?`, invite).run();
      return fail(409, 'Bu login band.');
    }
    await miss('reg:' + ip);
    return newSession(await q(`SELECT id, login, name FROM teachers WHERE login = ?`, login).first(), { recovery });
  }

  if ((path === 'login' || path === 'recover') && m === 'POST') {
    const login = String(body.login || '').trim().toLowerCase(), password = String(body.password || '');
    if (!login || !password || password.length > 200) return fail(400, 'Login va parolni kiriting.');
    if (await isLocked(login)) return fail(429, LOCKED);
    const t = await q(`SELECT id, login, name, pass_hash, recovery_hash FROM teachers WHERE login = ?`, login).first();
    if (path === 'login') {
      const ok = t ? await h.verifyPassword(password, t.pass_hash) : (await h.hashPassword(password), false);
      if (!ok) { await miss('t:' + ip, 't:' + ip + ':' + login); return fail(401, 'Login yoki parol noto‘g‘ri.'); }
      return newSession(t);
    }
    const given = String(body.recovery || '').replace(/[\s-]/g, '').toUpperCase();
    if (!t || !(await h.sameSecret(await h.sha256Hex(given), t.recovery_hash))) {
      await miss('t:' + ip, 't:' + ip + ':' + login);
      return fail(401, 'Login yoki tiklash kodi noto‘g‘ri.');
    }
    const recovery = code(12);
    await env.DB.batch([
      q(`UPDATE teachers SET pass_hash = ?, recovery_hash = ? WHERE id = ?`, await h.hashPassword(password), await h.sha256Hex(recovery), t.id),
      q(`DELETE FROM teacher_sessions WHERE teacher_id = ?`, t.id)
    ]);
    return newSession(t, { recovery });
  }

  // ---------- Bundan keyingisi faqat kirgan o‘qituvchi uchun ----------
  const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
  const tokenHash = bearer && await h.sha256Hex(bearer);
  const me = bearer && await q(`SELECT t.id, t.login, t.name, t.school_id, t.role, t.pass_hash FROM teacher_sessions s JOIN teachers t ON t.id = s.teacher_id
    WHERE s.token_hash = ? AND s.expires_at > datetime('now')`, tokenHash).first();
  if (!me) return fail(401, 'Avval akkauntga kiring.');
  const director = me.school_id && me.role === 'director';

  if (path === 'logout' && m === 'POST') { await q(`DELETE FROM teacher_sessions WHERE token_hash = ?`, tokenHash).run(); return h.json({ ok: true }); }

  if ((path === 'password' || path === 'delete') && m === 'POST') {
    if (await isLocked(me.login)) return fail(429, LOCKED);
    if (!(await h.verifyPassword(String(body.current || ''), me.pass_hash))) { await miss('t:' + ip, 't:' + ip + ':' + me.login); return fail(401, 'Joriy parol noto‘g‘ri.'); }
    if (path === 'password') {
      const bad = h.passwordProblem(String(body.next || ''));
      if (bad) return fail(400, bad);
      await env.DB.batch([
        q(`UPDATE teachers SET pass_hash = ? WHERE id = ?`, await h.hashPassword(String(body.next)), me.id),
        q(`DELETE FROM teacher_sessions WHERE teacher_id = ? AND token_hash <> ?`, me.id, tokenHash)
      ]);
    } else {
      await leaveSchool(env, q, me);
      await env.DB.batch([
        q(`DELETE FROM teacher_docs WHERE teacher_id = ?`, me.id),
        q(`DELETE FROM teacher_sessions WHERE teacher_id = ?`, me.id),
        q(`DELETE FROM teachers WHERE id = ?`, me.id)
      ]);
    }
    return h.json({ ok: true });
  }

  if (path === 'me' && m === 'GET') {
    let school = null;
    if (me.school_id) {
      const s = await q(`SELECT name, code FROM schools WHERE id = ?`, me.school_id).first();
      if (s) {
        const members = (await q(`SELECT id, name, login, role FROM teachers WHERE school_id = ? ORDER BY role, name`, me.school_id).all()).results;
        school = { name: s.name, role: me.role, code: director ? s.code : null, members: members.map(x => ({ id: x.id, name: x.name, role: x.role, login: director ? x.login : undefined, me: x.id === me.id })) };
      }
    }
    return h.json({ login: me.login, name: me.name, school });
  }

  // ---------- Sinxronlash: bitta hujjat, versiya bilan ----------
  if (path === 'sync') {
    const current = async since => {
      const d = await q(`SELECT version, data, updated_at FROM teacher_docs WHERE teacher_id = ?`, me.id).first();
      if (!d) return { version: 0, data: null };
      return { version: d.version, data: d.version > since ? JSON.parse(d.data) : null, updatedAt: h.iso(d.updated_at) };
    };
    if (m === 'GET') return h.json(await current(Number(url.searchParams.get('since')) || 0));
    if (m !== 'PUT') return fail(405, 'Usul qo‘llab-quvvatlanmaydi.');
    const data = body.data, base = Number(body.base);
    if (!data || typeof data !== 'object' || !Array.isArray(data.lessons) || !Number.isInteger(base) || base < 0) return fail(400, 'Noto‘g‘ri so‘rov.');
    const text = JSON.stringify(data);
    if (new TextEncoder().encode(text).length > MAX_DOC_BYTES) return fail(413, 'Ma’lumotlar hajmi juda katta. Eski darslardan bir qismini o‘chiring.');
    const saved = base === 0
      ? await q(`INSERT OR IGNORE INTO teacher_docs (teacher_id, version, data) VALUES (?, 1, ?)`, me.id, text).run()
      : await q(`UPDATE teacher_docs SET version = version + 1, data = ?, updated_at = datetime('now') WHERE teacher_id = ? AND version = ?`, text, me.id, base).run();
    if (!saved.meta.changes) return h.json({ error: 'Boshqa qurilmada yangiroq o‘zgarish bor.', ...(await current(-1)) }, 409);
    return h.json({ version: base + 1 });
  }

  // ---------- Maktab ----------
  if (path === 'school/create' && m === 'POST') {
    const name = h.clean(body.name);
    if (!name) return fail(400, 'Maktab nomini kiriting.');
    if (me.school_id) return fail(409, 'Siz allaqachon maktabga a’zosiz.');
    const c = code(10);
    await q(`INSERT INTO schools (name, code) VALUES (?, ?)`, name, c).run();
    const s = await q(`SELECT id FROM schools WHERE code = ?`, c).first();
    await q(`UPDATE teachers SET school_id = ?, role = 'director' WHERE id = ?`, s.id, me.id).run();
    return h.json({ ok: true });
  }
  if (path === 'school/join' && m === 'POST') {
    if (me.school_id) return fail(409, 'Siz allaqachon maktabga a’zosiz.');
    if (await isLocked(me.login)) return fail(429, LOCKED);
    const s = await q(`SELECT id FROM schools WHERE code = ?`, String(body.code || '').replace(/[\s-]/g, '').toUpperCase()).first();
    if (!s) { await miss('t:' + ip, 't:' + ip + ':' + me.login); return fail(404, 'Bunday taklif kodi topilmadi.'); }
    await q(`UPDATE teachers SET school_id = ?, role = 'teacher' WHERE id = ?`, s.id, me.id).run();
    return h.json({ ok: true });
  }
  if (!me.school_id) return fail(403, 'Avval maktabga qo‘shiling.');

  if (path === 'school/leave' && m === 'POST') { await leaveSchool(env, q, me); return h.json({ ok: true }); }
  if (path === 'school/code' && m === 'POST') {
    if (!director) return fail(403, 'Faqat direktor uchun.');
    await q(`UPDATE schools SET code = ? WHERE id = ?`, code(10), me.school_id).run();
    return h.json({ ok: true });
  }
  if (path === 'school/remove' && m === 'POST') {
    const id = Number(body.id);
    if (!director || id === me.id) return fail(403, 'Ruxsat yo‘q.');
    await env.DB.batch([
      q(`DELETE FROM shares WHERE teacher_id = ? AND school_id = ?`, id, me.school_id),
      q(`UPDATE teachers SET school_id = NULL, role = NULL WHERE id = ? AND school_id = ?`, id, me.school_id)
    ]);
    return h.json({ ok: true });
  }
  if (path === 'school/teacher' && m === 'GET') {
    if (!director) return fail(403, 'Faqat direktor uchun.');
    const t = await q(`SELECT id, name FROM teachers WHERE id = ? AND school_id = ?`, Number(url.searchParams.get('id')) || 0, me.school_id).first();
    if (!t) return fail(404, 'O‘qituvchi topilmadi.');
    const d = await q(`SELECT data, updated_at FROM teacher_docs WHERE teacher_id = ?`, t.id).first();
    // Direktorga faqat haftalik rejaga tegishli qism beriladi; refleksiya, baholash va fayllar yuborilmaydi.
    const full = d ? JSON.parse(d.data) : {}, plan = {};
    for (const k of ['classes', 'slots', 'extras', 'units', 'cells', 'holidays', 'skips', 'cycle', 'sections']) if (full[k] !== undefined) plan[k] = full[k];
    return h.json({ name: t.name, plan, updatedAt: d ? h.iso(d.updated_at) : null });
  }

  if (path === 'school/shares' && m === 'GET') {
    const rows = (await q(`SELECT s.id, s.kind, s.title, s.created_at, s.teacher_id, t.name FROM shares s JOIN teachers t ON t.id = s.teacher_id
      WHERE s.school_id = ? ORDER BY s.id DESC LIMIT 200`, me.school_id).all()).results;
    return h.json({ items: rows.map(r => ({ id: r.id, kind: r.kind, title: r.title, author: r.name, at: h.iso(r.created_at), mine: r.teacher_id === me.id, canDelete: director || r.teacher_id === me.id })) });
  }
  if (path === 'school/share' && m === 'GET') {
    const r = await q(`SELECT kind, title, data FROM shares WHERE id = ? AND school_id = ?`, Number(url.searchParams.get('id')) || 0, me.school_id).first();
    return r ? h.json({ kind: r.kind, title: r.title, data: JSON.parse(r.data) }) : fail(404, 'Material topilmadi.');
  }
  if (path === 'school/share' && m === 'POST') {
    const kind = String(body.kind), title = String(body.title || '').trim().slice(0, 200);
    const text = JSON.stringify(body.data || null);
    if (!KINDS.has(kind) || !title || !body.data || typeof body.data !== 'object') return fail(400, 'Noto‘g‘ri so‘rov.');
    if (new TextEncoder().encode(text).length > MAX_SHARE_BYTES) return fail(413, 'Material hajmi juda katta.');
    const n = await q(`SELECT COUNT(*) AS n FROM shares WHERE teacher_id = ?`, me.id).first();
    if (Number(n.n) >= MAX_SHARES_PER_TEACHER) return fail(429, 'Ulashilgan materiallar soni chegaraga yetdi.');
    await q(`INSERT INTO shares (school_id, teacher_id, kind, title, data) VALUES (?, ?, ?, ?, ?)`, me.school_id, me.id, kind, title, text).run();
    return h.json({ ok: true });
  }
  if (path === 'school/unshare' && m === 'POST') {
    await q(`DELETE FROM shares WHERE id = ? AND school_id = ? AND (teacher_id = ? OR ?)`, Number(body.id), me.school_id, me.id, director ? 1 : 0).run();
    return h.json({ ok: true });
  }
  return fail(404, 'Topilmadi.');
}

// Direktor ketsa, rahbarlik eng avval qo‘shilgan a’zoga o‘tadi; a’zo qolmasa maktab o‘chiriladi.
async function leaveSchool(env, q, me) {
  if (!me.school_id) return;
  await env.DB.batch([
    q(`DELETE FROM shares WHERE teacher_id = ? AND school_id = ?`, me.id, me.school_id),
    q(`UPDATE teachers SET school_id = NULL, role = NULL WHERE id = ?`, me.id)
  ]);
  const next = await q(`SELECT id FROM teachers WHERE school_id = ? ORDER BY role = 'director' DESC, id LIMIT 1`, me.school_id).first();
  if (next) await q(`UPDATE teachers SET role = 'director' WHERE id = ?`, next.id).run();
  else await env.DB.batch([q(`DELETE FROM shares WHERE school_id = ?`, me.school_id), q(`DELETE FROM schools WHERE id = ?`, me.school_id)]);
}

// Administrator panelidan bir martalik taklif kodlari (sessiya index.js da tekshiriladi).
export async function invites(req, env, h) {
  if (req.method === 'POST') {
    const b = (await h.readJson(req, 1000)) || {};
    if (b.remove) await env.DB.prepare(`DELETE FROM invites WHERE code = ? AND used_at IS NULL`).bind(String(b.remove)).run();
    else await env.DB.prepare(`INSERT INTO invites (code) VALUES (?)`).bind(code(10)).run();
  }
  const rows = (await env.DB.prepare(`SELECT code, created_at, used_at, used_by FROM invites ORDER BY used_at IS NOT NULL, created_at DESC LIMIT 100`).all()).results;
  return h.json({ items: rows.map(r => ({ code: r.code, at: h.iso(r.created_at), usedAt: h.iso(r.used_at), usedBy: r.used_by })) }, 200, { 'Cache-Control': 'no-store' });
}

// Chalkashmaydigan belgilar (0/O, 1/I yo‘q).
function code(n) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), b => abc[b % abc.length]).join('');
}
