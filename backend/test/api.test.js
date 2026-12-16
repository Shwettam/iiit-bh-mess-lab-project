// API tests against a real Postgres. Needs DATABASE_URL pointing at a throwaway database: its tables are dropped first.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');

let base, server;
before(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query('DROP TABLE IF EXISTS docs, files'); await pool.end();
  server = require('../server').listen(0); await new Promise(r => server.on('listening', r));
  base = `http://localhost:${server.address().port}/api`;
});
after(() => server.close());

const call = async (method, path, body, token) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const day = n => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);   // IST date, n days ahead

test('config is public, menu needs a login', async () => {
  assert.equal((await call('GET', '/config')).status, 200);
  assert.equal((await call('GET', '/menu')).status, 401);
});

test('student login checks the roll number format', async () => {
  assert.equal((await call('POST', '/student/login', { roll: 'nope' })).status, 400);
  const r = await call('POST', '/student/login', { roll: 'b522001' });
  assert.equal(r.status, 200); assert.equal(r.body.user.roll, 'B522001');
});

test('order flow: order, no duplicate, admin sees it, mess finds it by roll', async () => {
  const stu = (await call('POST', '/student/login', { roll: 'B522002' })).body.token;
  const date = day(2);
  const o = await call('POST', '/orders', { date, orders: [{ meal: 'lunch' }], method: 'Cash' }, stu);
  assert.equal(o.status, 200); assert.equal(o.body[0].payment, 'pending');
  assert.equal((await call('POST', '/orders', { date, orders: [{ meal: 'lunch' }] }, stu)).status, 409);
  assert.equal((await call('POST', '/orders', { date: day(10), orders: [{ meal: 'lunch' }] }, stu)).status, 400);

  const mine = await call('GET', '/orders/mine', null, stu);
  assert.equal(mine.body.orders.length, 1);

  assert.equal((await call('GET', '/orders', null, stu)).status, 401);   // students can't see everyone's orders
  const admin = (await call('POST', '/demo', { role: 'admin' })).body.token;
  const all = await call('GET', '/orders', null, admin);
  assert.ok(all.body.some(x => x.id === o.body[0].id));

  const mess = (await call('POST', '/demo', { role: 'mess' })).body.token;
  const v = await call('POST', '/verify', { code: 'B522002' }, mess);
  assert.equal(v.status, 200); assert.equal(v.body.orders[0].state, 'upcoming');
  assert.equal((await call('POST', '/serve', { id: o.body[0].id }, mess)).status, 409);   // not serving time yet
});

test('menu edits are staff-only and saved', async () => {
  const stu = (await call('POST', '/student/login', { roll: 'B522003' })).body.token;
  assert.equal((await call('PUT', '/menu', { day: 'Monday', meal: 'lunch', items: 'X' }, stu)).status, 401);
  const mess = (await call('POST', '/demo', { role: 'mess' })).body.token;
  assert.equal((await call('PUT', '/menu', { day: 'Monday', meal: 'lunch', items: 'Khichdi\nPapad | Salad' }, mess)).status, 200);
  const m = await call('GET', '/menu', null, stu);
  assert.deepEqual(m.body.parsed.Monday.lunch, [[{ n: 'Khichdi', v: true }], [{ n: 'Papad', v: true }, { n: 'Salad', v: true }]]);
});
