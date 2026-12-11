import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { connectDatabase } from '../server/database.js';
import { newRoom } from '../server/game.js';
import { makeApp } from '../server/index.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test('После запуска с прежней базой данные сохраняются, а истёкшие сессии удаляются', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'quiz-audit-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const owner = { id: randomUUID(), name: 'Ведущий' };
  const quizId = randomUUID();
  const assetId = randomUUID();
  const bytes = Buffer.from('данные вложения');
  const token = 'a'.repeat(64);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const quiz = { title: 'Проверка', rounds: [{ multiplier: 1, topics: [{
    name: 'Тема', questions: [{ id: randomUUID(), prompt: 'Тестовый вопрос', answer: 'Ответ', value: 100 }],
  }] }] };
  let db = await connectDatabase({ dataDir });
  try {
    await db.query('INSERT INTO users VALUES ($1, $2, $3, $4)', [owner.id, owner.name, 'owner', 'unused']);
    await db.query('INSERT INTO quizzes (id, user_id, revision, content) VALUES ($1, $2, 1, $3)',
      [quizId, owner.id, JSON.stringify(quiz)]);
    await db.query('INSERT INTO media VALUES ($1, $2, $3, $4)', [assetId, owner.id, 'image/png', bytes]);
    await db.query(`INSERT INTO sessions VALUES ($1, $2, now() + interval '1 day'),
      ('expired', $2, now() - interval '1 day'), ('expires-soon', $2, now() + interval '4 seconds')`, [tokenHash, owner.id]);
    for (const [code, phase] of [['ABCDE2', 'buzz'], ['ABCDE3', 'lobby'], ['ABCDE4', 'finished'], ['ABCDE5', 'roundsComplete']]) {
      const room = newRoom({ code, owner, quiz, passwordHash: 'unused' });
      room.phase = phase;
      room.members[0].score = 100;
      if (phase === 'buzz') room.deadlineAt = Date.now() + 10_000;
      if (phase === 'finished') room.final = { stageId: 'done', eligible: [], votes: [], bets: [], answers: [], winners: [] };
      await db.query('INSERT INTO rooms VALUES ($1, 0, $2)', [code, JSON.stringify(room)]);
    }
  } finally { await db.close(); }
  const app = await makeApp({ dataDir, sessionCleanupInterval: 50 });
  try {
    const url = await listen(app.http);
    const get = path => fetch(url + '/api' + path, { headers: { Cookie: 'quiz_session=' + token } });
    const me = await (await get('/me')).json();
    assert.equal(me.id, owner.id);
    assert.equal((await (await get('/quizzes/' + quizId)).json()).title, quiz.title);
    assert.deepEqual(Buffer.from(await (await get('/media/' + assetId)).arrayBuffer()), bytes);
    for (const [code, phase] of [['ABCDE2', 'interrupted'], ['ABCDE3', 'lobby'], ['ABCDE4', 'finished'], ['ABCDE5', 'roundsComplete']]) {
      const room = await (await get('/rooms/' + code)).json();
      assert.equal(room.phase, phase);
      assert.equal(room.deadlineAt, null);
      assert.equal(room.members[0].score, 100);
    }
    await delay(4_200);
  } finally { await app.close(); }
  db = await connectDatabase({ dataDir });
  try {
    const { rows } = await db.query('SELECT token_hash FROM sessions');
    assert.deepEqual(rows.map(row => row.token_hash), [tokenHash]);
  } finally { await db.close(); }
});

test('За прокси лимиты входа учитывают логин и не объединяют разных пользователей по IP', async () => {
  const app = await makeApp({ dataDir: 'memory://', behindProxy: true });
  const target = await listen(app.http);
  const proxy = createServer((incoming, outgoing) => {
    const forwarded = request(target + incoming.url, { method: incoming.method, headers: incoming.headers }, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    incoming.pipe(forwarded);
  });
  try {
    const origin = await listen(proxy);
    async function login(name) {
      const response = await fetch(origin + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: name, password: 'valid-length' }),
      });
      await response.text();
      return response.status;
    }
    for (let attempt = 0; attempt < 15; attempt++) assert.equal(await login('First'), 401);
    assert.equal(await login('FIRST'), 429);
    assert.equal(await login('second'), 401);
  } finally {
    await new Promise(resolve => proxy.close(resolve));
    await app.close();
  }
});
