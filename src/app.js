const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createApp(db, { secret = process.env.JWT_SECRET || 'dev-only-secret', loginLimit = 10 } = {}) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  // Tiny in-memory limiter for login/register: N attempts per minute per IP.
  const hits = new Map();
  const limiter = (req, res, next) => {
    const now = Date.now(), key = req.ip;
    const list = (hits.get(key) || []).filter((t) => now - t < 60000);
    if (list.length >= loginLimit) return res.status(429).json({ error: 'Too many attempts, try again in a minute' });
    list.push(now); hits.set(key, list); next();
  };

  const sign = (u) => jwt.sign({ sub: u.id }, secret, { expiresIn: '7d' });
  const auth = (req, res, next) => {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return res.status(401).json({ error: 'Missing token' });
    try { req.userId = jwt.verify(h.slice(7), secret).sub; next(); }
    catch { res.status(401).json({ error: 'Invalid or expired token' }); }
  };

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.post('/api/auth/register', limiter, (req, res) => {
    const { email, name, password } = req.body || {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Valid email required' });
    if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Name required' });
    if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const e = email.trim().toLowerCase();
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(e)) return res.status(409).json({ error: 'Email already registered' });
    const r = db.prepare('INSERT INTO users (email,name,password_hash) VALUES (?,?,?)').run(e, name.trim(), bcrypt.hashSync(password, 10));
    const user = { id: Number(r.lastInsertRowid), email: e, name: name.trim() };
    res.status(201).json({ token: sign(user), user });
  });

  app.post('/api/auth/login', limiter, (req, res) => {
    const { email, password } = req.body || {};
    const u = typeof email === 'string' && db.prepare('SELECT * FROM users WHERE email=?').get(email.trim().toLowerCase());
    if (!u || typeof password !== 'string' || !bcrypt.compareSync(password, u.password_hash)) return res.status(401).json({ error: 'Wrong email or password' });
    res.json({ token: sign(u), user: { id: u.id, email: u.email, name: u.name } });
  });

  app.get('/api/auth/me', auth, (req, res) => {
    const u = db.prepare('SELECT id,email,name FROM users WHERE id=?').get(req.userId);
    if (!u) return res.status(401).json({ error: 'User no longer exists' });
    res.json(u);
  });

  const cleanTags = (t) => [...new Set((Array.isArray(t) ? t : []).filter((x) => typeof x === 'string').map((x) => x.trim().toLowerCase()).filter(Boolean))].slice(0, 10);
  const present = (n) => ({
    id: n.id, title: n.title, body: n.body, pinned: !!n.pinned, archived: !!n.archived,
    tags: db.prepare('SELECT tag FROM tags WHERE note_id=? ORDER BY tag').all(n.id).map((r) => r.tag),
    created_at: n.created_at, updated_at: n.updated_at,
  });
  const own = (req) => db.prepare('SELECT * FROM notes WHERE id=? AND user_id=?').get(Number(req.params.id), req.userId);
  const setTags = (id, tags) => {
    db.prepare('DELETE FROM tags WHERE note_id=?').run(id);
    for (const t of tags) db.prepare('INSERT INTO tags (note_id,tag) VALUES (?,?)').run(id, t.slice(0, 30));
  };

  // GET /api/notes?q=&tag=&archived=true|false&page=&limit=
  app.get('/api/notes', auth, (req, res) => {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 10));
    const where = ['user_id = ?', 'archived = ?']; const args = [req.userId, req.query.archived === 'true' ? 1 : 0];
    if (req.query.q) { where.push('(title LIKE ? OR body LIKE ?)'); const q = `%${String(req.query.q)}%`; args.push(q, q); }
    if (req.query.tag) { where.push('id IN (SELECT note_id FROM tags WHERE tag = ?)'); args.push(String(req.query.tag).toLowerCase()); }
    const total = db.prepare(`SELECT COUNT(*) c FROM notes WHERE ${where.join(' AND ')}`).get(...args).c;
    const rows = db.prepare(`SELECT * FROM notes WHERE ${where.join(' AND ')} ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit);
    res.json({ notes: rows.map(present), page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) });
  });

  app.post('/api/notes', auth, (req, res) => {
    const { title, body = '', pinned = false, tags } = req.body || {};
    if (typeof title !== 'string' || !title.trim() || title.length > 200) return res.status(400).json({ error: 'Title required (max 200 chars)' });
    if (typeof body !== 'string' || body.length > 20000) return res.status(400).json({ error: 'Body must be text under 20000 chars' });
    const r = db.prepare('INSERT INTO notes (user_id,title,body,pinned) VALUES (?,?,?,?)').run(req.userId, title.trim(), body, pinned ? 1 : 0);
    const id = Number(r.lastInsertRowid); setTags(id, cleanTags(tags));
    res.status(201).json(present(db.prepare('SELECT * FROM notes WHERE id=?').get(id)));
  });

  app.get('/api/notes/:id', auth, (req, res) => {
    const n = own(req); if (!n) return res.status(404).json({ error: 'Note not found' });
    res.json(present(n));
  });

  app.patch('/api/notes/:id', auth, (req, res) => {
    const n = own(req); if (!n) return res.status(404).json({ error: 'Note not found' });
    const b = req.body || {};
    const title = b.title === undefined ? n.title : b.title;
    const body = b.body === undefined ? n.body : b.body;
    if (typeof title !== 'string' || !title.trim() || title.length > 200) return res.status(400).json({ error: 'Title required (max 200 chars)' });
    if (typeof body !== 'string' || body.length > 20000) return res.status(400).json({ error: 'Body must be text under 20000 chars' });
    const pinned = b.pinned === undefined ? n.pinned : (b.pinned ? 1 : 0);
    const archived = b.archived === undefined ? n.archived : (b.archived ? 1 : 0);
    db.prepare("UPDATE notes SET title=?,body=?,pinned=?,archived=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(title.trim(), body, pinned, archived, n.id);
    if (b.tags !== undefined) setTags(n.id, cleanTags(b.tags));
    res.json(present(db.prepare('SELECT * FROM notes WHERE id=?').get(n.id)));
  });

  app.delete('/api/notes/:id', auth, (req, res) => {
    const n = own(req); if (!n) return res.status(404).json({ error: 'Note not found' });
    db.prepare('DELETE FROM notes WHERE id=?').run(n.id);
    res.status(204).end();
  });

  app.get('/api/tags', auth, (req, res) => {
    const rows = db.prepare('SELECT tag, COUNT(*) count FROM tags t JOIN notes n ON n.id=t.note_id WHERE n.user_id=? AND n.archived=0 GROUP BY tag ORDER BY count DESC, tag').all(req.userId);
    res.json(rows);
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(err); res.status(500).json({ error: 'Server error' });
  });
  return app;
}
module.exports = { createApp };
