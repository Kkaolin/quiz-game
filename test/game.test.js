import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { io } from 'socket.io-client';
import { applyCommand, expire, newMember, newRoom, projectRoom, setHostOnline } from '../server/game.js';
import { makeApp } from '../server/index.js';

const quiz = {
  title: 'Пробный квиз',
  rounds: [{
    multiplier: 2,
    topics: [{ name: 'Наука', questions: [
      { id: 'one', prompt: 'Как называется спутник Земли?', answer: 'Луна', value: 100 },
    ] }],
  }],
};

test('Сервер сохраняет остаток времени при паузе и возвращает право ответа после ошибки', () => {
  const host = { id: 'host', name: 'Ведущий' };
  const first = { id: 'first', name: 'Первый' };
  const second = { id: 'second', name: 'Второй' };
  const online = new Set([host.id, first.id, second.id]);
  const room = newRoom({ code: 'ABC234', owner: host, passwordHash: 'unused', quiz });
  room.members.push(newMember(first), newMember(second));
  const run = (actor, action, payload, time) => applyCommand(room, actor.id, action, payload, time, online);

  run(host, 'start', {}, 0);
  run(host, 'open', { questionId: 'one' }, 100);
  const questionId = room.current.id;
  run(first, 'buzz', { questionId }, 200);
  run(host, 'enable', { questionId }, 500);
  assert.throws(() => run(first, 'buzz', { questionId }, 600), /блокировки/u);
  assert.equal(projectRoom(room, first.id, online, 600).current.answer, undefined);
  run(second, 'buzz', { questionId }, 2000);
  const attemptId = room.current.attemptId;
  setHostOnline(room, false, 3000);
  assert.equal(room.paused.remainingMs, 14_000);
  assert.equal(expire(room, 60_000), false);
  setHostOnline(room, true, 60_000);
  assert.equal(room.deadlineAt, 74_000);
  assert.equal(expire(room, 74_000), true);
  assert.equal(room.members[2].score, -200);
  assert.equal(room.deadlineAt, 82_500);
  run(first, 'buzz', { questionId }, 75_000);
  assert.throws(() => run(host, 'judge', { questionId, attemptId, correct: true }, 75_500), /закрыта/u);
  run(host, 'judge', { questionId, attemptId: room.current.attemptId, correct: true }, 76_000);
  assert.equal(room.members[1].score, 200);
  assert.equal(room.scoreLog.length, 2);
});

test('HTTP и Socket.IO проводят вопрос с тремя аккаунтами и реконнектом', { timeout: 25_000 }, async t => {
  const app = await makeApp({ dataDir: 'memory://' });
  app.http.listen(0, '127.0.0.1');
  await once(app.http, 'listening');
  const base = 'http://127.0.0.1:' + app.http.address().port;
  const clients = [];
  t.after(async () => {
    for (const peer of clients) peer.client.disconnect();
    await app.close();
  });

  async function request(path, { method = 'GET', body, cookie } = {}) {
    const response = await fetch(base + '/api' + path, {
      method,
      headers: { ...(cookie && { cookie }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    return {
      status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0],
      data: await response.json(),
    };
  }
  const users = [];
  for (const name of ['Ведущий', 'Игрок 1', 'Игрок 2']) {
    const result = await request('/auth/register', {
      method: 'POST', body: { name, login: 'test-' + users.length, password: 'valid-password' },
    });
    assert.equal(result.status, 200);
    users.push({ ...result.data, cookie: result.cookie });
  }
  const [host, first, second] = users;
  const authored = await request('/quizzes', { method: 'POST', body: quiz, cookie: host.cookie });
  assert.equal(authored.status, 201);
  assert.equal((await request('/quizzes/' + authored.data.id, { cookie: first.cookie })).status, 404);
  const created = await request('/rooms', {
    method: 'POST', body: { quizId: authored.data.id, password: '1234' }, cookie: host.cookie,
  });
  assert.equal(created.status, 201);
  const code = created.data.code;
  const join = (user, password) => request('/rooms/' + code + '/join', {
    method: 'POST', body: { password }, cookie: user.cookie,
  });
  assert.equal((await join(first, '5678')).status, 403);
  assert.equal((await join(first, '1234')).status, 200);
  assert.equal((await join(second, '1234')).status, 200);

  function connect(user) {
    const client = io(base, { auth: { code }, extraHeaders: { Cookie: user.cookie } });
    const peer = { client, room: null };
    client.on('room:snapshot', room => { peer.room = room; });
    clients.push(peer);
    return peer;
  }
  function waitFor(peer, check) {
    if (peer.room && check(peer.room)) return Promise.resolve(peer.room);
    return new Promise((resolve, reject) => {
      const onSnapshot = room => {
        if (!check(room)) return;
        clearTimeout(timeout);
        peer.client.off('room:snapshot', onSnapshot);
        resolve(room);
      };
      const timeout = setTimeout(() => {
        peer.client.off('room:snapshot', onSnapshot);
        reject(new Error('Ожидался другой снимок комнаты'));
      }, 4000);
      peer.client.on('room:snapshot', onSnapshot);
    });
  }
  const command = (peer, action, payload = {}, id = randomUUID()) =>
    peer.client.timeout(4000).emitWithAck('room:command', { id, action, payload });
  const owner = connect(host);
  const one = connect(first);
  const two = connect(second);
  await waitFor(owner, room => room.members.every(member => member.online));
  assert.equal((await command(one, 'start')).ok, false);
  assert.equal((await command(owner, 'start')).ok, true);
  const board = await waitFor(owner, room => room.phase === 'board');
  assert.equal((await command(owner, 'open', { questionId: board.board[0].questions[0].id })).ok, true);
  const opened = await waitFor(owner, room => room.phase === 'preview');
  const playerView = await waitFor(one, room => room.phase === 'preview');
  assert.equal(opened.current.answer, 'Луна');
  assert.equal(playerView.current.answer, undefined);
  const questionId = opened.current.id;
  assert.equal((await command(owner, 'enable', { questionId })).ok, true);
  await waitFor(two, room => room.phase === 'buzz');
  const attempts = await Promise.all([command(one, 'buzz', { questionId }), command(two, 'buzz', { questionId })]);
  assert.equal(attempts.filter(result => result.ok).length, 1);
  const oral = await waitFor(owner, room => room.phase === 'oral');
  owner.client.disconnect();
  const paused = await waitFor(one, room => room.paused);
  assert.ok(paused.remainingMs > 0);
  const reconnected = connect(host);
  const resumed = await waitFor(reconnected, room => !room.paused && room.phase === 'oral');
  assert.equal(resumed.current.responderId, oral.current.responderId);
  const verdict = { questionId, attemptId: resumed.current.attemptId, correct: true };
  const id = randomUUID();
  assert.equal((await command(reconnected, 'judge', verdict, id)).ok, true);
  assert.equal((await command(reconnected, 'judge', verdict, id)).ok, true);
  const review = await waitFor(two, room => room.phase === 'review');
  assert.equal(review.members.find(member => member.id === oral.current.responderId).score, 200);
  assert.equal((await command(reconnected, 'close', { questionId })).ok, true);
  await waitFor(two, room => room.phase === 'board' && room.board[0].questions[0].used);
  assert.equal((await command(reconnected, 'nextRound')).ok, true);
  await waitFor(two, room => room.phase === 'roundsComplete');
});
