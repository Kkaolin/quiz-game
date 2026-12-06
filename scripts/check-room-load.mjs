import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { makeApp } from '../server/index.js';

const app = await makeApp({ dataDir: 'memory://' });
const peers = [];
try {
  app.http.listen(0, '127.0.0.1');
  await once(app.http, 'listening');
  const origin = 'http://127.0.0.1:' + app.http.address().port;

  async function post(url, data, cookie) {
    const response = await fetch(origin + '/api' + url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) },
      body: JSON.stringify(data), signal: AbortSignal.timeout(6000),
    });
    const result = await response.json();
    assert.ok(response.ok, result.error);
    return { data: result, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const users = [];
  for (let index = 0; index < 10; index++) users.push(await post('/auth/register', {
    name: 'Участник ' + (index + 1), login: 'load-' + index, password: 'quiz-test-password',
  }));
  const admin = users[0].cookie;
  const quiz = await post('/quizzes', {
    title: 'Проверка комнаты', rounds: [{ multiplier: 1, topics: [{
      name: 'Нагрузка',
      questions: Array.from({ length: 10 }, (_, index) => ({
        prompt: 'Проверочный вопрос ' + (index + 1), answer: 'Ответ', value: 100,
      })),
    }] }],
  }, admin);
  const { data: { code } } = await post('/rooms', { quizId: quiz.data.id, password: '4231' }, admin);
  for (const user of users.slice(1)) await post('/rooms/' + code + '/join', { password: '4231' }, user.cookie);
  for (const user of users) {
    const socket = io(origin, { auth: { code }, extraHeaders: { Cookie: user.cookie } });
    const peer = { socket, room: null };
    socket.on('room:snapshot', room => { peer.room = room; });
    peers.push(peer);
  }

  function snapshot(peer, match) {
    if (peer.room && match(peer.room)) return Promise.resolve(peer.room);
    return new Promise((resolve, reject) => {
      const receive = room => {
        if (!match(room)) return;
        clearTimeout(timeout);
        peer.socket.off('room:snapshot', receive);
        resolve(room);
      };
      const timeout = setTimeout(() => {
        peer.socket.off('room:snapshot', receive);
        reject(new Error('Участник не получил снимок состояния'));
      }, 5000);
      peer.socket.on('room:snapshot', receive);
    });
  }

  await Promise.all(peers.map(peer => snapshot(peer, room => room.members.every(member => member.online))));
  const host = peers[0];
  const timings = [];
  async function command(action, payload = {}) {
    const expected = host.room.version + 1;
    const started = performance.now();
    const deliveries = peers.map(async peer => {
      await snapshot(peer, room => room.version === expected);
      timings.push(performance.now() - started);
    });
    const ack = host.socket.timeout(5000).emitWithAck('room:command', { id: randomUUID(), action, payload });
    const [result] = await Promise.all([ack, ...deliveries]);
    assert.ok(result.ok, result.error);
  }
  await command('start');
  for (const question of host.room.board[0].questions) {
    await command('open', { questionId: question.id });
    await command('skip', { questionId: host.room.current.id });
  }
  await command('nextRound');
  await command('startFinal');
  assert.equal(timings.length, 230);
  timings.sort((a, b) => a - b);
  const p95 = timings[Math.ceil(timings.length * 0.95) - 1];
  console.log(`10 подключений, ${timings.length} снимков. От отправки команды до получения снимка: p95 ${p95.toFixed(1)} мс, максимум ${timings.at(-1).toFixed(1)} мс.`);
} finally {
  for (const peer of peers) peer.socket.disconnect();
  await app.close();
}
