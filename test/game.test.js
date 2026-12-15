import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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

  online.delete(host.id);
  assert.throws(() => run(host, 'start', {}, 0), /Ведущий должен/u);
  online.add(host.id);
  run(host, 'start', {}, 0);
  run(host, 'open', { questionId: 'one' }, 100);
  const questionId = room.current.id;
  assert.equal(room.phase, 'preview');
  assert.equal(room.deadlineAt, 5100);
  setHostOnline(room, false, 1100);
  assert.equal(room.paused.remainingMs, 4000);
  assert.equal(expire(room, 2000), false);
  setHostOnline(room, true, 2100);
  assert.equal(room.deadlineAt, 6100);
  run(first, 'buzz', { questionId }, 5900);
  assert.equal(room.current.responderId, null);
  assert.equal(expire(room, 6099), false);
  assert.equal(expire(room, 6100), true);
  assert.equal(room.phase, 'buzz');
  assert.equal(room.deadlineAt, 16_100);
  assert.throws(() => run(first, 'buzz', { questionId }, 6200), /блокировки/u);
  assert.equal(projectRoom(room, first.id, online, 6200).current.answer, undefined);
  run(second, 'buzz', { questionId }, 7600);
  const attemptId = room.current.attemptId;
  setHostOnline(room, false, 8600);
  assert.equal(room.paused.remainingMs, 14_000);
  assert.equal(expire(room, 60_000), false);
  setHostOnline(room, true, 60_000);
  assert.equal(room.deadlineAt, 74_000);
  assert.equal(expire(room, 74_000), true);
  assert.equal(room.members[2].score, -200);
  assert.equal(room.deadlineAt, 84_000);
  assert.equal(room.current.id, questionId);
  assert.throws(() => run(second, 'buzz', { questionId }, 74_500), /уже пропустили вопрос или отвечали/u);
  run(first, 'buzz', { questionId }, 75_000);
  assert.throws(() => run(host, 'judge', { questionId, attemptId, correct: true }, 75_500), /закрыта/u);
  run(host, 'judge', { questionId, attemptId: room.current.attemptId, correct: true }, 76_000);
  assert.equal(room.members[1].score, 200);
  assert.equal(room.scoreLog.length, 2);
});

test('Ошибки исключают игроков из вопроса, а после последней попытки вопрос остаётся на экране', () => {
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
  assert.equal(expire(room, 5100), true);
  run(first, 'buzz', { questionId }, 15_099);
  run(host, 'judge', { questionId, attemptId: room.current.attemptId, correct: false }, 16_000);
  assert.equal(room.phase, 'buzz');
  assert.equal(room.deadlineAt, 26_000);
  assert.equal(projectRoom(room, first.id, online, 16_000).current.ineligible, true);
  assert.equal(projectRoom(room, second.id, online, 16_000).current.ineligible, false);
  run(second, 'buzz', { questionId }, 17_000);
  run(host, 'judge', { questionId, attemptId: room.current.attemptId, correct: false }, 18_000);
  assert.equal(room.phase, 'exhausted');
  assert.equal(room.current.id, questionId);
  assert.equal(room.deadlineAt, null);
  assert.deepEqual(room.members.map(member => member.score), [0, -200, -200]);
  run(host, 'close', { questionId }, 19_000);
  assert.equal(room.phase, 'board');
});

test('Споры рассматриваются по очереди, а отмена ответа прекращает оставшиеся споры', () => {
  const host = { id: 'host', name: 'Ведущий' };
  const answer = { id: 'answer', name: 'Отвечающий' };
  const one = { id: 'first', name: 'Первый' };
  const two = { id: 'second', name: 'Второй' };
  const three = { id: 'third', name: 'Третий' };
  const online = new Set([host, answer, one, two, three].map(member => member.id));
  const room = newRoom({ code: 'ABC234', owner: host, passwordHash: 'unused', quiz });
  room.members.push(...[answer, one, two, three].map(newMember));
  let now = 1000;
  const run = (actor, action, payload = {}) => applyCommand(room, actor.id, action, {
    questionId: room.current?.id, ...payload,
  }, now, online);

  run(host, 'start');
  run(host, 'open', { questionId: 'one' });
  now += 5000;
  expire(room, now);
  run(one, 'pass');
  run(answer, 'buzz');
  run(host, 'judge', { attemptId: room.current.attemptId, correct: true });

  assert.throws(() => run(answer, 'challenge'), /другого игрока/u);
  assert.throws(() => run(one, 'setChallengeMute', { memberId: two.id, muted: true }), /ведущий/u);
  run(host, 'setChallengeMute', { memberId: one.id, muted: true });
  assert.throws(() => run(one, 'challenge'), /ограничил/u);
  run(host, 'setChallengeMute', { memberId: one.id, muted: false });
  run(one, 'challenge');
  assert.throws(() => run(one, 'challenge'), /уже оспорили/u);
  run(two, 'challenge');
  run(three, 'challenge');
  const [first, second] = room.current.challenges;
  assert.throws(() => run(host, 'close'), /рассмотрите/u);
  assert.throws(() => run(two, 'resolveChallenge', { challengeId: first.id, accepted: true }), /ведущий/u);
  assert.throws(() => run(host, 'resolveChallenge', { challengeId: second.id, accepted: true }), /очереди/u);
  run(host, 'resolveChallenge', { challengeId: first.id, accepted: false });
  assert.equal(room.members[2].score, -200);
  run(host, 'resolveChallenge', { challengeId: second.id, accepted: true });
  assert.throws(() => run(host, 'resolveChallenge', { challengeId: second.id, accepted: true }), /уже решён/u);
  assert.throws(() => run(three, 'challenge'), /уже признан неверным/u);
  assert.deepEqual(room.members.map(member => member.score), [0, 0, -200, 0, 0]);
  assert.deepEqual(room.current.challenges.map(challenge => challenge.status), ['rejected', 'accepted', 'canceled']);
  assert.equal(projectRoom(room, three.id, online, now).current.review.ownStatus, 'canceled');
  run(host, 'close');
  assert.equal(room.phase, 'board');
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

  async function request(path, { method = 'GET', body, cookie, type = 'application/json' } = {}) {
    const response = await fetch(base + '/api' + path, {
      method,
      headers: { ...(cookie && { cookie }), ...(body && { 'Content-Type': type }) },
      body: body && JSON.stringify(body),
    });
    return {
      status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0],
      data: response.status === 204 ? null : await response.json(),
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
  assert.equal((await request('/quizzes')).status, 401);
  const upload = (bytes, type) => fetch(base + '/api/media', {
    method: 'POST', headers: { cookie: host.cookie, 'content-type': type }, body: bytes,
  });
  assert.equal((await upload('Not a PNG file', 'image/png')).status, 400);
  const image = await readFile(new URL('../public/icons/quiz-192.png', import.meta.url));
  const file = await upload(image, 'image/png');
  assert.equal(file.status, 201);
  const media = await file.json();
  const playable = structuredClone(quiz);
  playable.rounds[0].topics[0].questions[0].media = media;
  assert.equal((await request('/quizzes', { method: 'POST', body: playable, cookie: first.cookie })).status, 403);
  const authored = await request('/quizzes', { method: 'POST', body: playable, cookie: host.cookie });
  assert.equal(authored.status, 201);
  assert.equal((await request('/quizzes/' + authored.data.id, { cookie: first.cookie })).status, 404);
  const exportPath = '/quizzes/' + authored.data.id + '/export';
  assert.equal((await request(exportPath, { cookie: first.cookie })).status, 404);
  const pack = await request(exportPath, { cookie: host.cookie });
  assert.equal(pack.status, 200);
  assert.deepEqual(Buffer.from(pack.data.assets[0].data, 'base64'), image);
  const importFile = body => request('/quizzes/import', {
    method: 'POST', body, type: 'application/vnd.quiz-game+json', cookie: first.cookie,
  });
  assert.equal((await importFile({ ...pack.data, assets: [] })).status, 400);
  assert.deepEqual((await request('/quizzes', { cookie: first.cookie })).data, []);
  const imported = await importFile(pack.data);
  assert.equal(imported.status, 201);
  assert.notEqual(imported.data.id, authored.data.id);
  const copied = imported.data.rounds[0].topics[0].questions[0].media;
  assert.notEqual(copied.id, media.id);
  const copiedBytes = await fetch(base + '/api/media/' + copied.id, { headers: { cookie: first.cookie } });
  assert.equal(copiedBytes.status, 200);
  assert.deepEqual(Buffer.from(await copiedBytes.arrayBuffer()), image);
  const created = await request('/rooms', {
    method: 'POST', body: { quizId: authored.data.id, password: '1234' }, cookie: host.cookie,
  });
  assert.equal(created.status, 201);
  const code = created.data.code;
  assert.equal((await request('/rooms/' + code, { cookie: first.cookie })).status, 403);
  const anonymousSocket = io(base, { auth: { code }, reconnection: false });
  try {
    const [error] = await once(anonymousSocket, 'connect_error');
    assert.match(error.message, /Войдите в аккаунт/u);
  } finally { anonymousSocket.disconnect(); }
  assert.equal((await request('/quizzes/' + authored.data.id, { method: 'DELETE', cookie: first.cookie })).status, 404);
  const shared = await request('/quizzes', { method: 'POST', body: playable, cookie: host.cookie });
  assert.equal(shared.status, 201);
  assert.equal((await request('/quizzes/' + authored.data.id, { method: 'DELETE', cookie: host.cookie })).status, 204);
  assert.equal((await request(exportPath, { cookie: host.cookie })).status, 404);
  assert.equal((await request('/quizzes/' + shared.data.id + '/export', { cookie: host.cookie })).status, 200);
  const changePassword = (user, password) => request('/rooms/' + code + '/password', {
    method: 'PATCH', body: { password }, cookie: user.cookie,
  });
  assert.equal((await changePassword(first, '9876')).status, 403);
  assert.equal((await changePassword(host, '9876')).status, 204);
  const join = (user, password) => request('/rooms/' + code + '/join', {
    method: 'POST', body: { password }, cookie: user.cookie,
  });
  assert.equal((await join(first, '1234')).status, 403);
  assert.equal((await join(first, '9876')).status, 200);
  assert.equal((await join(second, '9876')).status, 200);
  const getMedia = (user, headers = {}) => fetch(base + '/api/media/' + media.id + '?room=' + code,
    { headers: { cookie: user.cookie, ...headers } });
  assert.equal((await getMedia(first)).status, 403);

  function connect(user) {
    const client = io(base, { auth: { code }, extraHeaders: { Cookie: user.cookie } });
    const peer = { client, room: null };
    client.on('room:snapshot', room => { peer.room = room; });
    clients.push(peer);
    return peer;
  }
  function waitFor(peer, check, timeoutMs = 4000) {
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
      }, timeoutMs);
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
  two.client.disconnect();
  await waitFor(owner, room => room.members.some(member => member.id === second.id && !member.online));
  assert.match((await command(owner, 'start')).error, /два игрока в сети/u);
  two.client.connect();
  await waitFor(owner, room => room.members.every(member => member.online));
  assert.equal((await command(owner, 'start')).ok, true);
  assert.equal((await changePassword(host, '1234')).status, 409);
  assert.equal((await command(one, 'renamePlayer', { memberId: second.id, name: 'Проба' })).ok, false);
  assert.equal((await command(owner, 'renamePlayer', { memberId: second.id, name: 'Проба' })).ok, true);
  await waitFor(two, room => room.members.some(member => member.id === second.id && member.name === 'Проба'));
  const board = await waitFor(owner, room => room.phase === 'board');
  assert.equal((await command(owner, 'open', { questionId: board.board[0].questions[0].id })).ok, true);
  const opened = await waitFor(owner, room => room.phase === 'preview');
  const playerView = await waitFor(one, room => room.phase === 'preview');
  assert.equal(opened.current.answer, 'Луна');
  assert.equal(playerView.current.answer, undefined);
  assert.equal(playerView.current.media.id, media.id);
  const range = await getMedia(first, { range: 'bytes=0-7' });
  assert.equal(range.status, 206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), image.subarray(0, 8));
  const questionId = opened.current.id;
  assert.equal((await command(owner, 'skipMedia', { questionId })).ok, true);
  await waitFor(one, room => room.current?.media === null);
  assert.equal((await getMedia(first)).status, 403);
  await waitFor(two, room => room.phase === 'buzz', 8000);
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
  const challenger = oral.current.responderId === first.id ? two : one;
  assert.equal((await command(challenger, 'challenge', { questionId })).ok, true);
  const pending = await waitFor(reconnected, room => room.current?.review?.next);
  const disputed = await waitFor(challenger, room => room.current?.review?.ownStatus === 'pending');
  assert.equal(disputed.current.review.next, undefined);
  assert.equal((await command(reconnected, 'close', { questionId })).ok, false);
  reconnected.client.disconnect();
  await waitFor(challenger, room => room.paused);
  const hostAfterChallenge = connect(host);
  const restored = await waitFor(hostAfterChallenge, room => !room.paused && room.current?.review?.next);
  assert.equal(restored.current.review.next.id, pending.current.review.next.id);
  const disputeDecision = { questionId, challengeId: pending.current.review.next.id, accepted: true };
  const decisionId = randomUUID();
  assert.equal((await command(hostAfterChallenge, 'resolveChallenge', disputeDecision, decisionId)).ok, true);
  assert.equal((await command(hostAfterChallenge, 'resolveChallenge', disputeDecision, decisionId)).ok, true);
  const settled = await waitFor(two, room => room.current?.review?.overturned);
  assert.equal(settled.members.find(member => member.id === oral.current.responderId).score, 0);
  assert.equal((await command(hostAfterChallenge, 'close', { questionId })).ok, true);
  await waitFor(two, room => room.phase === 'board' && room.board[0].questions[0].used);
  assert.equal((await command(hostAfterChallenge, 'nextRound')).ok, true);
  await waitFor(two, room => room.phase === 'roundsComplete');
  assert.equal((await command(hostAfterChallenge, 'startFinal')).ok, true);
  const special = await waitFor(hostAfterChallenge, room => room.phase === 'finalSpecialSetup');
  assert.ok(special.members.every(member => member.score === 0));
  assert.equal((await command(hostAfterChallenge, 'finalOpen', {
    stageId: special.final.stageId, prompt: 'Сколько дней в неделе?', answer: 'Семь',
  })).ok, true);
  const written = await waitFor(one, room => room.phase === 'finalSpecialAnswer');
  assert.equal(written.final.question.prompt, 'Сколько дней в неделе?');
  assert.equal(written.final.question.answer, undefined);
  assert.equal(written.final.result, undefined);
  assert.equal(written.final.remainingAnswers, 2);
  assert.ok(written.deadlineAt - written.serverNow > 28_000);
  assert.ok(written.deadlineAt - written.serverNow <= 30_000);
  for (const [peer, text] of [[one, 'Семь'], [two, 'Восемь']]) {
    assert.equal((await command(peer, 'finalAnswer', { stageId: written.final.stageId, text })).ok, true);
  }
  const judging = await waitFor(hostAfterChallenge, room => room.phase === 'finalSpecialJudge');
  assert.equal(judging.final.answers.length, 2);
  assert.equal((await command(hostAfterChallenge, 'finalJudge', {
    stageId: judging.final.stageId, correctIds: [first.id],
  })).ok, true);
  const result = await waitFor(two, room => room.phase === 'finished');
  assert.deepEqual(result.final.winners, [first.id]);
  assert.equal(result.members.find(member => member.id === first.id).score, 400);
  assert.equal(result.final.result.answer, 'Семь');
  assert.deepEqual(result.final.result.players, [
    { actorId: first.id, bet: null, delta: 400, score: 400, accepted: true, text: 'Семь' },
    { actorId: second.id, bet: null, delta: 0, score: 0, accepted: false, text: 'Восемь' },
  ]);
});

test('Обычный финал разрешает ничью в голосовании и считает ставку по умолчанию', () => {
  const host = { id: 'host', name: 'Ведущий' };
  const first = { id: 'one', name: 'Первый' };
  const second = { id: 'two', name: 'Второй' };
  const online = new Set([host.id, first.id, second.id]);
  const finalTopics = [{ name: 'Первая', prompt: 'Вопрос один', answer: 'Один' },
    { name: 'Вторая', prompt: 'Вопрос два', answer: 'Два' }];
  const room = newRoom({ code: 'ABC234', owner: host, passwordHash: 'unused', quiz: { ...quiz, finalTopics } });
  room.members.push({ ...newMember(first), score: 100 }, { ...newMember(second), score: 102 });
  room.phase = 'roundsComplete';
  const run = (actor, action, payload = {}, now = 100) => applyCommand(room, actor.id, action, {
    stageId: room.final?.stageId, ...payload,
  }, now, online);
  run(host, 'startFinal');
  run(first, 'finalVote', { index: 0 });
  run(second, 'finalVote', { index: 1 });
  assert.deepEqual(room.final.choices, [0, 1]);
  run(host, 'finalSelect', { index: 0 });
  assert.throws(() => run(first, 'finalBet', { value: 101 }), /баланса/u);
  run(first, 'finalBet', { value: 1 });
  assert.equal(projectRoom(room, second.id, online, 100).final.bet, null);
  assert.equal(expire(room, 30_100), true);
  run(host, 'finalOpen', {}, 30_100);
  assert.equal(room.deadlineAt, 60_100);
  assert.equal(projectRoom(room, first.id, online, 30_100).final.question.answer, undefined);
  run(first, 'finalAnswer', { text: 'Один' }, 30_200);
  assert.equal(expire(room, 60_099), false);
  assert.equal(expire(room, 60_100), true);
  assert.equal(projectRoom(room, second.id, online, 60_100).final.answers, undefined);
  run(host, 'finalJudge', { correctIds: [first.id] }, 60_100);
  assert.deepEqual(room.final.winners, [first.id]);
  assert.deepEqual(projectRoom(room, second.id, online, 60_100).final.decidedBy, {
    reason: 'correct', correct: 1, mistakes: 0,
    contenders: [
      { id: first.id, correct: 1, mistakes: 0 },
      { id: second.id, correct: 0, mistakes: 1 },
    ],
  });
  assert.equal(room.members[1].score, 101);
  assert.equal(room.members[2].score, 101);
  const reveal = projectRoom(room, second.id, online, 60_100).final.result;
  assert.equal(reveal.answer, 'Один');
  assert.deepEqual(reveal.players, [
    { actorId: first.id, bet: 1, delta: 1, score: 101, accepted: true, text: 'Один' },
    { actorId: second.id, bet: 1, delta: -1, score: 101, accepted: false, text: null },
  ]);
});

test('Особый финал выбирает одного победителя по статистике или жеребьёвке', () => {
  const host = { id: 'host', name: 'Ведущий' };
  const first = { id: 'one', name: 'Первый' };
  const second = { id: 'two', name: 'Второй' };
  const online = new Set([host.id, first.id, second.id]);
  for (const [history, reason, expected] of [
    [[{ actorId: first.id, reason: 'correct' }, { actorId: first.id, reason: 'challenge-accepted' },
      { actorId: second.id, reason: 'correct' }], 'correct', second.id],
    [[{ actorId: first.id, reason: 'incorrect' }], 'mistakes', second.id],
    [[], 'draw', null],
  ]) {
    const room = newRoom({ code: 'ABC234', owner: host, passwordHash: 'unused', quiz });
    room.members.push(newMember(first), newMember(second));
    room.scoreLog.push(...history);
    room.phase = 'roundsComplete';
    applyCommand(room, host.id, 'startFinal', {}, 100, online);
    applyCommand(room, host.id, 'finalDecideWinner', { stageId: room.final.stageId }, 101, online);
    assert.equal(room.phase, 'finished');
    assert.equal(room.final.winners.length, 1);
    if (expected) assert.equal(room.final.winners[0], expected);
    else assert.ok([first.id, second.id].includes(room.final.winners[0]));
    assert.equal(room.final.decidedBy.reason, reason);
    assert.deepEqual(projectRoom(room, first.id, online, 102).final.winners, room.final.winners);
  }
});
