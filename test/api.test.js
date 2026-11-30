const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

let server, base;
test.before(async () => {
  const app = createApp(openDb(':memory:'), { secret: 'test', loginLimit: 100 });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const call = async (method, path, body, token) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
};
const signup = async (email) => (await call('POST', '/api/auth/register', { email, name: 'T', password: 'password123' })).data.token;

test('register validates input and rejects duplicates', async () => {
  assert.strictEqual((await call('POST', '/api/auth/register', { email: 'bad', name: 'x', password: 'password123' })).status, 400);
  assert.strictEqual((await call('POST', '/api/auth/register', { email: 'a@x.io', name: 'x', password: 'short' })).status, 400);
  assert.strictEqual((await call('POST', '/api/auth/register', { email: 'a@x.io', name: 'x', password: 'password123' })).status, 201);
  assert.strictEqual((await call('POST', '/api/auth/register', { email: 'A@x.io', name: 'x', password: 'password123' })).status, 409);
});

test('login works and wrong password is rejected', async () => {
  await signup('l@x.io');
  assert.strictEqual((await call('POST', '/api/auth/login', { email: 'l@x.io', password: 'nope' })).status, 401);
  const ok = await call('POST', '/api/auth/login', { email: 'l@x.io', password: 'password123' });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual((await call('GET', '/api/auth/me', null, ok.data.token)).data.email, 'l@x.io');
});

test('notes require a valid token', async () => {
  assert.strictEqual((await call('GET', '/api/notes')).status, 401);
  assert.strictEqual((await call('GET', '/api/notes', null, 'garbage')).status, 401);
});

test('create, read, update, delete a note with tags', async () => {
  const t = await signup('c@x.io');
  const c = await call('POST', '/api/notes', { title: 'Groceries', body: 'milk', tags: ['Home', 'home', ' errands '] }, t);
  assert.strictEqual(c.status, 201);
  assert.deepStrictEqual(c.data.tags, ['errands', 'home']);
  const id = c.data.id;
  const p = await call('PATCH', `/api/notes/${id}`, { body: 'milk, eggs', pinned: true, tags: ['food'] }, t);
  assert.strictEqual(p.data.body, 'milk, eggs'); assert.strictEqual(p.data.pinned, true); assert.deepStrictEqual(p.data.tags, ['food']);
  assert.strictEqual((await call('POST', '/api/notes', { title: '  ' }, t)).status, 400);
  assert.strictEqual((await call('DELETE', `/api/notes/${id}`, null, t)).status, 204);
  assert.strictEqual((await call('GET', `/api/notes/${id}`, null, t)).status, 404);
});

test('users cannot see or change each other\'s notes', async () => {
  const a = await signup('o1@x.io'), b = await signup('o2@x.io');
  const n = (await call('POST', '/api/notes', { title: 'secret' }, a)).data;
  assert.strictEqual((await call('GET', `/api/notes/${n.id}`, null, b)).status, 404);
  assert.strictEqual((await call('PATCH', `/api/notes/${n.id}`, { title: 'x' }, b)).status, 404);
  assert.strictEqual((await call('DELETE', `/api/notes/${n.id}`, null, b)).status, 404);
  assert.strictEqual((await call('GET', '/api/notes', null, b)).data.total, 0);
});

test('search, tag filter, archive and pagination', async () => {
  const t = await signup('s@x.io');
  for (let i = 1; i <= 12; i++) await call('POST', '/api/notes', { title: `Note ${i}`, body: i % 2 ? 'odd' : 'even', tags: i <= 3 ? ['work'] : [] }, t);
  const p1 = (await call('GET', '/api/notes?limit=5', null, t)).data;
  assert.strictEqual(p1.notes.length, 5); assert.strictEqual(p1.total, 12); assert.strictEqual(p1.pages, 3);
  assert.strictEqual((await call('GET', '/api/notes?limit=5&page=3', null, t)).data.notes.length, 2);
  assert.strictEqual((await call('GET', '/api/notes?q=odd&limit=50', null, t)).data.total, 6);
  assert.strictEqual((await call('GET', '/api/notes?tag=work', null, t)).data.total, 3);
  const id = p1.notes[0].id;
  await call('PATCH', `/api/notes/${id}`, { archived: true }, t);
  assert.strictEqual((await call('GET', '/api/notes?limit=50', null, t)).data.total, 11);
  assert.strictEqual((await call('GET', '/api/notes?archived=true', null, t)).data.total, 1);
  const tags = (await call('GET', '/api/tags', null, t)).data;
  assert.ok(tags.find((x) => x.tag === 'work'));
});

test('malformed JSON gives 400, unknown route 404', async () => {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.strictEqual(res.status, 400);
  assert.strictEqual((await call('GET', '/api/nope')).status, 404);
});
