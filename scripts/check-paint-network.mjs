import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import { io } from 'socket.io-client';
import { makeApp } from '../server/index.js';

const app = await makeApp({ dataDir: 'memory://' });
let browser;
let host;
try {
  app.http.listen(0, '127.0.0.1');
  await once(app.http, 'listening');
  const origin = 'http://127.0.0.1:' + app.http.address().port;
  const post = async (path, body, cookie) => {
    const response = await fetch(origin + '/api' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
    });
    const data = await response.json();
    assert(response.ok, data.error);
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const users = await Promise.all(Array.from({ length: 10 }, (_, i) => post('/auth/register', {
    name: 'Участник ' + (i + 1), login: 'network-' + i, password: 'quiz-test-password',
  })));
  const admin = users[0].cookie;
  const quiz = await post('/quizzes', { title: 'Проверка отображения', rounds: [{ multiplier: 1, topics: [{
    name: 'Задания', questions: Array.from({ length: 10 }, (_, i) => ({
      prompt: 'Проверочный вопрос ' + (i + 1), answer: 'Ответ', value: 100,
    })),
  }] }] }, admin);
  const { data: { code } } = await post('/rooms', { quizId: quiz.data.id, password: '4231' }, admin);
  for (const user of users.slice(1)) await post('/rooms/' + code + '/join', { password: '4231' }, user.cookie);
  browser = await chromium.launch({ executablePath: process.env.QUIZ_BROWSER_EXECUTABLE || undefined });
  const pages = await Promise.all(users.map(async user => {
    const context = await browser.newContext();
    const index = user.cookie.indexOf('=');
    await context.addCookies([{ name: user.cookie.slice(0, index), value: user.cookie.slice(index + 1), url: origin }]);
    const page = await context.newPage();
    const protocol = await context.newCDPSession(page);
    await protocol.send('Network.enable');
    await protocol.send('Network.emulateNetworkConditions', {
      offline: false, latency: 35, downloadThroughput: 2_500_000, uploadThroughput: 2_500_000,
    });
    // Apply the same profile to Socket.IO packets, independently of HTTP throttling.
    await page.routeWebSocket(/\/socket\.io\//u, client => {
      const server = client.connectToServer();
      const pace = send => {
        let queue = Promise.resolve();
        return message => {
          queue = queue.then(async () => {
            await wait(17.5 + Buffer.byteLength(message) / 2500);
            send(message);
          }).catch(() => undefined);
        };
      };
      client.onMessage(pace(message => server.send(message)));
      server.onMessage(pace(message => client.send(message)));
    });
    await page.goto(origin + '/room/' + code);
    await page.getByRole('heading', { name: 'Участники' }).waitFor();
    return page;
  }));
  host = io(origin, { auth: { code }, extraHeaders: { Cookie: admin } });
  let room;
  host.on('room:snapshot', fresh => { room = fresh; });
  async function until(predicate) {
    for (let i = 0; i < 250; i++) {
      if (predicate()) return;
      await wait(20);
    }
    throw new Error('Снимок состояния не получен');
  }
  await until(() => room?.members.every(member => member.online));
  const samples = [];
  async function command(action, payload, expectedText) {
    // Waiters let every browser record its own time after two animation frames.
    const deliveries = expectedText ? pages.map(page => page.evaluate(async text => {
      const limit = performance.now() + 5000;
      while (![...document.querySelectorAll('h2')].some(node =>
        text === 'board' ? node.matches('.board h2') : node.textContent === text)) {
        if (performance.now() > limit) throw new Error('Экран не обновился: ' + text);
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Date.now();
    }, expectedText)) : [];
    const version = room.version + 1;
    const ack = await host.timeout(5000).emitWithAck('room:command', { id: randomUUID(), action, payload });
    assert(ack.ok, ack.error);
    await until(() => room.version === version);
    const acceptedAt = room.serverNow;
    for (const painted of await Promise.all(deliveries)) samples.push(painted - acceptedAt);
  }
  await command('start', {}, 'board');
  for (const [index,question] of room.board[0].questions.entries()) {
    await command('open', { questionId: question.id }, 'Проверочный вопрос ' + (index + 1));
    await command('skip', { questionId: room.current.id }, 'board');
  }
  samples.sort((a,b) => a-b);
  assert.equal(samples.length,210);
  const pass = samples.filter(ms => ms >= 0 && ms <= 300).length;
  const p95 = samples[Math.ceil(samples.length*.95)-1];
  console.log(`10 браузеров; профиль 35 мс / 20 Мбит/с; ${pass}/${samples.length} ≤300 мс; p95 ${p95} мс; максимум ${samples.at(-1)} мс`);
  assert(pass / samples.length >= .95);
} finally {
  host?.disconnect();
  await browser?.close();
  await app.close();
}
