import { randomUUID } from 'node:crypto';
import { commandFinal, expireFinal, projectFinal, startFinal } from './final.js';

export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function requireThat(condition, message, status = 400) {
  if (!condition) throw new GameError(message, status);
}

const active = ['board', 'preview', 'buzz', 'oral', 'review', 'exhausted'];
const inPlay = phase => active.includes(phase) || phase === 'roundsComplete' || phase.startsWith('final');
const QUESTION_PREVIEW_MS = 5_000;
const BUZZ_MS = 10_000;
const ORAL_MS = 15_000;

export function newRoom({ code, owner, quiz, passwordHash }) {
  return {
    code, ownerId: owner.id, hostId: owner.id, passwordHash, quiz,
    members: [newMember(owner)], phase: 'lobby', version: 0,
    roundIndex: 0, used: [], current: null, deadlineAt: null, paused: null,
    lastOutcome: null, receipts: [], scoreLog: [],
  };
}

export function newMember(user) {
  return { id: user.id, name: user.name, score: 0, ejected: false, challengeMuted: false };
}

export function roomMembers(room) {
  return room.members.filter(member => !member.ejected);
}

function players(room) {
  return roomMembers(room).filter(member => member.id !== room.hostId);
}

function memberFor(room, id) {
  return roomMembers(room).find(member => member.id === id);
}

function selectedQuestion(room) {
  return room.quiz.rounds[room.roundIndex]?.topics.flatMap(topic => topic.questions)
    .find(question => question.id === room.current?.questionId);
}

function toBoard(room, outcome) {
  room.lastOutcome = outcome;
  room.current = null;
  room.deadlineAt = null;
  room.phase = 'board';
}

function score(room, actorId, delta, reason) {
  const member = memberFor(room, actorId);
  member.score += delta;
  room.scoreLog.push({ questionId: room.current.questionId, actorId, delta, reason });
  return { text: member.name, delta, reason };
}

function available(room) {
  return players(room).some(member => !room.current.ineligible.includes(member.id));
}

function judge(room, correct, now, timedOut = false) {
  const current = room.current;
  const outcome = score(room, current.responderId, correct ? current.value : -current.value,
    correct ? 'correct' : timedOut ? 'timeout' : 'incorrect');
  room.lastOutcome = outcome;
  if (correct) {
    room.phase = 'review';
    room.deadlineAt = null;
    return;
  }
  current.ineligible.push(current.responderId);
  current.responderId = null;
  current.attemptId = null;
  if (available(room)) {
    room.phase = 'buzz';
    room.deadlineAt = now + BUZZ_MS;
    return;
  }
  room.phase = 'exhausted';
  room.deadlineAt = null;
}

export function expire(room, now) {
  if (room.paused || room.deadlineAt === null || room.deadlineAt > now) return false;
  if (room.phase === 'preview') {
    room.phase = 'buzz';
    room.deadlineAt = now + BUZZ_MS;
  } else if (room.phase === 'buzz') {
    toBoard(room, { reason: 'no-attempt' });
  } else if (room.phase === 'oral') {
    judge(room, false, now, true);
  } else {
    return expireFinal(room, now);
  }
  return true;
}

export function setHostOnline(room, online, now) {
  if (!inPlay(room.phase)) return false;
  if (!online && !room.paused) {
    expire(room, now);
    room.paused = {
      at: now,
      remainingMs: room.deadlineAt === null ? null : Math.max(0, room.deadlineAt - now),
    };
    room.deadlineAt = null;
    return true;
  }
  if (online && room.paused) {
    const pausedFor = Math.max(0, now - room.paused.at);
    for (const penalty of room.current?.penalties ?? []) penalty.until += pausedFor;
    room.deadlineAt = room.paused.remainingMs === null ? null : now + room.paused.remainingMs;
    room.paused = null;
    return true;
  }
  return false;
}

export function applyCommand(room, actorId, action, payload, now, onlineIds) {
  requireThat(memberFor(room, actorId), 'Доступ к комнате закрыт.', 403);
  const owner = actorId === room.ownerId;
  const host = actorId === room.hostId;
  const requireOwner = () => requireThat(owner, 'Команду выполняет админ лобби.', 403);
  const requireHost = () => requireThat(host, 'Команду выполняет ведущий.', 403);

  if (['assignHost', 'kick', 'start'].includes(action)) {
    requireOwner();
    requireThat(room.phase === 'lobby', 'Партия уже началась.', 409);
    if (action === 'assignHost') {
      requireThat(memberFor(room, payload.memberId), 'Участник не найден.', 404);
      room.hostId = payload.memberId;
    } else if (action === 'kick') {
      const target = memberFor(room, payload.memberId);
      requireThat(target && target.id !== room.ownerId, 'Нельзя исключить этого участника.');
      target.ejected = true;
      if (target.id === room.hostId) room.hostId = room.ownerId;
    } else {
      requireThat(onlineIds.has(room.hostId), 'Ведущий должен быть в комнате.');
      requireThat(players(room).filter(player => onlineIds.has(player.id)).length >= 2,
        'Для старта нужны минимум два игрока в сети.');
      room.phase = 'board';
    }
    return;
  }

  requireThat(!room.paused, 'Партия на паузе до возвращения ведущего.', 409);
  if (action === 'startFinal') {
    requireHost();
    requireThat(room.phase === 'roundsComplete', 'Сначала завершите раунды.', 409);
    startFinal(room, now);
    return;
  }
  if (action.startsWith('final')) {
    commandFinal(room, actorId, action, payload, now);
    return;
  }
  requireThat(active.includes(room.phase), 'Команда недоступна на этом этапе.', 409);
  if (['buzz', 'pass', 'judge', 'skip', 'close', 'challenge', 'resolveChallenge', 'playMedia', 'skipMedia'].includes(action)) {
    requireThat(room.current && room.current.id === payload.questionId, 'Этот вопрос уже закрыт или изменился.', 409);
  }
  const current = room.current;
  switch (action) {
    case 'open': {
      requireHost();
      requireThat(room.phase === 'board', 'Сначала закройте текущий вопрос.', 409);
      const round = room.quiz.rounds[room.roundIndex];
      const question = round.topics.flatMap(topic => topic.questions)
        .find(item => item.id === payload.questionId);
      requireThat(question && !room.used.includes(question.id), 'Этот вопрос недоступен.', 409);
      room.used.push(question.id);
      room.lastOutcome = null;
      room.current = {
        id: randomUUID(), questionId: question.id, value: question.value * round.multiplier,
        responderId: null, attemptId: null, ineligible: [], penalties: [],
        challenges: [],
      };
      room.phase = 'preview';
      room.deadlineAt = now + QUESTION_PREVIEW_MS;
      break;
    }
    case 'playMedia':
    case 'skipMedia':
      requireHost();
      requireThat(['preview', 'buzz'].includes(room.phase) && selectedQuestion(room)?.media && !current.mediaSkipped,
        'Медиа сейчас недоступно.', 409);
      if (action === 'skipMedia') current.mediaSkipped = true;
      else current.mediaStartedAt = now;
      break;
    case 'buzz': {
      requireThat(!host, 'Ведущий не отвечает на вопросы.', 403);
      requireThat(['preview', 'buzz'].includes(room.phase), 'Сейчас нельзя нажать кнопку ответа.', 409);
      requireThat(!current.ineligible.includes(actorId), 'Вы уже пропустили вопрос или отвечали.', 409);
      const previous = current.penalties.find(penalty => penalty.id === actorId);
      requireThat(!previous || previous.until <= now, 'Подождите окончания блокировки.', 409);
      if (room.phase === 'preview') {
        current.penalties = current.penalties.filter(penalty => penalty.id !== actorId);
        current.penalties.push({ id: actorId, until: now + 3_000 });
      } else {
        current.responderId = actorId;
        current.attemptId = randomUUID();
        room.phase = 'oral';
        room.deadlineAt = now + ORAL_MS;
      }
      break;
    }
    case 'pass':
      requireThat(!host && ['preview', 'buzz'].includes(room.phase), 'Сейчас нельзя пропустить ответ.', 409);
      requireThat(!current.ineligible.includes(actorId), 'Вы уже пропустили вопрос или отвечали.', 409);
      current.ineligible.push(actorId);
      if (!available(room)) toBoard(room, { reason: 'no-attempt' });
      break;
    case 'judge':
      requireHost();
      requireThat(room.phase === 'oral' && current.attemptId === payload.attemptId,
        'Эта попытка уже закрыта.', 409);
      requireThat(typeof payload.correct === 'boolean', 'Укажите решение ведущего.');
      judge(room, payload.correct, now);
      break;
    case 'challenge': {
      requireThat(!host && actorId !== current.responderId, 'Можно оспорить только ответ другого игрока.', 403);
      requireThat(room.phase === 'review', 'Оспорить можно только засчитанный ответ.', 409);
      requireThat(!memberFor(room, actorId).challengeMuted, 'Ведущий ограничил вам право оспаривания.', 403);
      const challenges = current.challenges ??= [];
      requireThat(!challenges.some(item => item.status === 'accepted'), 'Ответ уже признан неверным.', 409);
      requireThat(!challenges.some(item => item.actorId === actorId), 'Вы уже оспорили ответ на этот вопрос.', 409);
      challenges.push({ id: randomUUID(), actorId, status: 'pending' });
      break;
    }
    case 'resolveChallenge': {
      requireHost();
      requireThat(room.phase === 'review', 'Этап оспаривания завершён.', 409);
      requireThat(typeof payload.accepted === 'boolean', 'Укажите решение по оспариванию.');
      const challenge = current.challenges?.find(item => item.status === 'pending');
      requireThat(challenge && challenge.id === payload.challengeId, 'Этот спор уже решён или ещё не в очереди.', 409);
      if (payload.accepted) {
        challenge.status = 'accepted';
        for (const waiting of current.challenges) {
          if (waiting.status === 'pending') waiting.status = 'canceled';
        }
        room.lastOutcome = score(room, current.responderId, -current.value, 'challenge-accepted');
      } else {
        challenge.status = 'rejected';
        room.lastOutcome = score(room, challenge.actorId, -current.value, 'challenge-rejected');
      }
      break;
    }
    case 'setChallengeMute': {
      requireHost();
      const target = memberFor(room, payload.memberId);
      requireThat(target && target.id !== room.hostId, 'Выберите игрока.', 404);
      requireThat(typeof payload.muted === 'boolean', 'Укажите статус ограничения.');
      target.challengeMuted = payload.muted;
      break;
    }
    case 'renamePlayer': {
      requireHost();
      const target = memberFor(room, payload.memberId);
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      requireThat(target && target.id !== room.hostId, 'Выберите игрока.', 404);
      requireThat(name.length >= 2 && name.length <= 20, 'Ник должен содержать от 2 до 20 символов.');
      requireThat(!roomMembers(room).some(member => member.id !== target.id &&
        member.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru')), 'Этот ник уже есть в лобби.', 409);
      target.name = name;
      break;
    }
    case 'skip':
      requireHost();
      requireThat(['preview', 'buzz', 'oral'].includes(room.phase), 'Вопрос уже оценён.', 409);
      toBoard(room, { reason: 'skipped' });
      break;
    case 'close':
      requireHost();
      requireThat(['review', 'exhausted'].includes(room.phase), 'Вопрос ещё не оценён.', 409);
      requireThat(!current.challenges?.some(item => item.status === 'pending'),
        'Сначала рассмотрите все ожидающие оспаривания.', 409);
      toBoard(room, room.lastOutcome);
      break;
    case 'nextRound': {
      requireHost();
      requireThat(room.phase === 'board', 'Сначала закройте вопрос.', 409);
      const allUsed = room.quiz.rounds[room.roundIndex].topics.every(topic =>
        topic.questions.every(question => room.used.includes(question.id)));
      requireThat(allUsed, 'В раунде остались доступные вопросы.', 409);
      if (room.roundIndex + 1 < room.quiz.rounds.length) {
        room.roundIndex += 1;
        room.lastOutcome = null;
      } else {
        room.phase = 'roundsComplete';
      }
      break;
    }
    default:
      throw new GameError('Неизвестная команда.');
  }
}

export function projectRoom(room, actorId, onlineIds, now) {
  const isHost = actorId === room.hostId;
  const current = room.current;
  const question = selectedQuestion(room);
  const round = room.quiz.rounds[room.roundIndex];
  const pending = current?.challenges?.filter(item => item.status === 'pending') ?? [];
  return {
    code: room.code, title: room.quiz.title, ownerId: room.ownerId, hostId: room.hostId,
    phase: room.phase, version: room.version, roundIndex: room.roundIndex,
    roundCount: room.quiz.rounds.length, serverNow: now, deadlineAt: room.deadlineAt,
    paused: Boolean(room.paused), remainingMs: room.paused?.remainingMs ?? null,
    members: roomMembers(room).map(member => ({
      ...member, challengeMuted: Boolean(member.challengeMuted), online: onlineIds.has(member.id),
    })),
    board: round.topics.map(topic => ({
      name: topic.name,
      questions: topic.questions.map(item => ({
        id: item.id, value: item.value * round.multiplier, used: room.used.includes(item.id),
      })),
    })),
    current: current && {
      id: current.id, value: current.value, prompt: question.prompt,
      media: current.mediaSkipped ? null : question.media ?? null,
      mediaStartedAt: current.mediaStartedAt ?? null,
      ...(isHost && { answer: question.answer, attemptId: current.attemptId }),
      responderId: current.responderId,
      ineligible: current.ineligible.includes(actorId),
      ownLoss: current.ineligible.includes(actorId) ? room.scoreLog.findLast(entry =>
        entry.questionId === current.questionId && entry.actorId === actorId &&
        ['incorrect', 'timeout'].includes(entry.reason))?.delta ?? null : null,
      penaltyUntil: current.penalties.find(penalty => penalty.id === actorId)?.until ?? null,
      ...(room.phase === 'review' && {
        review: {
          pendingCount: pending.length,
          overturned: Boolean(current.challenges?.some(item => item.status === 'accepted')),
          ownStatus: current.challenges?.find(item => item.actorId === actorId)?.status ?? null,
          ...(isHost && { next: pending[0] ?? null }),
        },
      }),
    },
    lastOutcome: room.lastOutcome,
    final: projectFinal(room, actorId),
  };
}
