import { randomInt, randomUUID } from 'node:crypto';
import { requireThat } from './game.js';

const VOTE_MS = 30_000;
const BET_MS = 30_000;
const ANSWER_MS = 30_000;
export const defaultFinalTopics = [{
  name: 'География', prompt: 'Как называется столица Исландии?', answer: 'Рейкьявик',
}];

function enter(room, phase, now, duration = null) {
  room.final.stageId = randomUUID();
  room.phase = phase;
  room.deadlineAt = duration === null ? null : now + duration;
}

function finish(room, winners, now) {
  const standings = new Map(winners.map(id => [id, { id, correct: 0, mistakes: 0 }]));
  for (const { actorId, reason, delta } of room.scoreLog ?? []) {
    const player = standings.get(actorId);
    if (!player) continue;
    if (reason === 'correct' || reason === 'special-correct' || (reason === 'final-bet' && delta > 0)) {
      player.correct++;
    } else if (reason === 'challenge-accepted') {
      player.correct = Math.max(0, player.correct - 1);
      player.mistakes++;
    } else if (reason === 'incorrect' || reason === 'timeout' || (reason === 'final-bet' && delta < 0)) {
      player.mistakes++;
    }
  }
  const ranked = [...standings.values()].sort((a, b) => b.correct - a.correct || a.mistakes - b.mistakes);
  const best = ranked[0];
  const tied = ranked.filter(player => player.correct === best.correct && player.mistakes === best.mistakes);
  const winner = tied.length === 1 ? best : tied[randomInt(tied.length)];
  room.final.winners = [winner.id];
  if (ranked.length > 1) {
    const reason = tied.length > 1 ? 'draw' : best.correct > ranked[1].correct ? 'correct' : 'mistakes';
    room.final.decidedBy = { reason, correct: winner.correct, mistakes: winner.mistakes, contenders: ranked };
  }
  enter(room, 'finished', now);
}

function points(room, actorId, delta, reason) {
  const member = room.members.find(member => member.id === actorId);
  member.score += delta;
  room.scoreLog.push({ questionId: room.final.question?.id ?? null, actorId, delta, reason });
  return member.score;
}

function contestants(room) {
  return room.members.filter(member => !member.ejected && member.id !== room.hostId);
}

function proceed(room, ids, now) {
  room.final.eligible = ids;
  if (ids.length === 1) finish(room, ids, now);
  else enter(room, 'finalVote', now, VOTE_MS);
}

export function startFinal(room, now) {
  room.lastOutcome = null;
  room.final = { eligible: [], votes: [], bets: [], answers: [], topicIndex: null, choices: [], question: null };
  const players = contestants(room);
  const positive = players.filter(member => member.score > 0).map(member => member.id);
  if (positive.length) proceed(room, positive, now);
  else {
    room.final.eligible = players.map(member => member.id);
    for (const player of players) points(room, player.id, -player.score, 'special-reset');
    enter(room, 'finalSpecialSetup', now);
  }
}

const topics = room => room.quiz.finalTopics ?? defaultFinalTopics;
const submitted = (items, actorId) => items.find(entry => entry.actorId === actorId);

function selectTopic(room, index, now) {
  room.final.topicIndex = index;
  enter(room, 'finalBet', now, BET_MS);
}

function closeVoting(room, now) {
  const counts = topics(room).map((_, index) =>
    room.final.votes.filter(vote => vote.index === index).length);
  const top = Math.max(...counts);
  room.final.choices = counts.flatMap((count, index) => count === top ? [index] : []);
  if (room.final.choices.length === 1) selectTopic(room, room.final.choices[0], now);
  else enter(room, 'finalTie', now);
}

function closeBets(room, now) {
  for (const actorId of room.final.eligible) {
    if (!submitted(room.final.bets, actorId)) room.final.bets.push({ actorId, value: 1 });
  }
  enter(room, 'finalShow', now);
}

export function expireFinal(room, now) {
  if (room.phase === 'finalVote') closeVoting(room, now);
  else if (room.phase === 'finalBet') closeBets(room, now);
  else if (['finalAnswer', 'finalSpecialAnswer'].includes(room.phase)) {
    enter(room, room.phase === 'finalAnswer' ? 'finalJudge' : 'finalSpecialJudge', now);
  } else return false;
  return true;
}

export function commandFinal(room, actorId, action, payload, now) {
  const final = room.final;
  const host = actorId === room.hostId;
  requireThat(final && final.stageId === payload.stageId, 'Этап финала уже изменился.', 409);
  const phase = expected => requireThat(expected.includes(room.phase), 'Команда недоступна на этом этапе.', 409);
  const requireHost = () => requireThat(host, 'Команду выполняет ведущий.', 403);
  const requirePlayer = () => requireThat(final.eligible.includes(actorId), 'Вы не участвуете в этом финале.', 403);
  const append = (key, value) => {
    requireThat(!submitted(final[key], actorId), 'Ваш выбор уже зафиксирован.', 409);
    final[key].push({ actorId, ...value });
    return final[key].length === final.eligible.length;
  };
  switch (action) {
    case 'finalVote':
      phase(['finalVote']);
      requirePlayer();
      requireThat(Number.isInteger(payload.index) && topics(room)[payload.index], 'Выберите тему.');
      if (append('votes', { index: payload.index })) closeVoting(room, now);
      return;
    case 'finalSelect':
      phase(['finalTie']);
      requireHost();
      requireThat(final.choices.includes(payload.index), 'Выберите одну из тем с наибольшим числом голосов.');
      selectTopic(room, payload.index, now);
      return;
    case 'finalBet': {
      phase(['finalBet']);
      requirePlayer();
      const score = room.members.find(member => member.id === actorId).score;
      requireThat(Number.isInteger(payload.value) && payload.value >= 1 && payload.value <= score,
        'Укажите целую ставку от 1 до вашего баланса.');
      if (append('bets', { value: payload.value })) closeBets(room, now);
      return;
    }
    case 'finalOpen': {
      phase(['finalShow', 'finalSpecialSetup']);
      requireHost();
      const special = room.phase === 'finalSpecialSetup';
      const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
      const answer = typeof payload.answer === 'string' ? payload.answer.trim() : '';
      if (special) requireThat(prompt.length >= 5 && prompt.length <= 500, 'Введите вопрос от 5 до 500 символов.');
      if (special) requireThat(answer.length <= 500, 'Правильный ответ должен содержать не больше 500 символов.');
      final.question = { ...(special ? { prompt, answer } : topics(room)[final.topicIndex]), id: randomUUID() };
      final.answers = [];
      final.result = null;
      enter(room, special ? 'finalSpecialAnswer' : 'finalAnswer', now, ANSWER_MS);
      return;
    }
    case 'finalAnswer': {
      phase(['finalAnswer', 'finalSpecialAnswer']);
      requirePlayer();
      const text = typeof payload.text === 'string' ? payload.text.trim() : '';
      requireThat(text.length >= 1 && text.length <= 500, 'Введите ответ от 1 до 500 символов.');
      const closed = append('answers', { text });
      if (closed) enter(room, room.phase === 'finalAnswer' ? 'finalJudge' : 'finalSpecialJudge', now);
      return;
    }
    case 'finalJudge': {
      phase(['finalJudge', 'finalSpecialJudge']);
      requireHost();
      const correct = payload.correctIds;
      requireThat(Array.isArray(correct) && correct.length <= final.eligible.length &&
        new Set(correct).size === correct.length && correct.every(id => submitted(final.answers, id)),
      'Отметьте только присланные правильные ответы.');
      const special = room.phase === 'finalSpecialJudge';
      final.result = {
        special,
        prompt: final.question.prompt,
        answer: final.question.answer || null,
        players: final.eligible.map(actorId => {
          const accepted = correct.includes(actorId);
          const bet = special ? null : submitted(final.bets, actorId).value;
          const delta = special ? (accepted ? 400 : 0) : (accepted ? bet : -bet);
          const score = delta ? points(room, actorId, delta, special ? 'special-correct' : 'final-bet') :
            room.members.find(member => member.id === actorId).score;
          return { actorId, bet, delta, score, accepted, text: submitted(final.answers, actorId)?.text ?? null };
        }),
      };
      if (special) {
        final.question = null;
        final.answers = [];
        if (correct.length) {
          proceed(room, correct, now);
        } else {
          enter(room, 'finalSpecialSetup', now);
        }
      } else {
        const finalists = contestants(room).filter(member => final.eligible.includes(member.id));
        const best = Math.max(...finalists.map(member => member.score));
        finish(room, finalists.filter(member => member.score === best).map(member => member.id), now);
      }
      return;
    }
    case 'finalDecideWinner':
    case 'finalNoWinner':
      phase(['finalSpecialSetup']);
      requireHost();
      finish(room, final.eligible, now);
      return;
    default:
      requireThat(false, 'Неизвестная команда финала.');
  }
}

export function projectFinal(room, actorId) {
  const final = room.final;
  if (!final) return null;
  const host = actorId === room.hostId;
  return {
    stageId: final.stageId,
    eligible: final.eligible.includes(actorId),
    topics: topics(room).map(({ name }) => name), topicIndex: final.topicIndex, choices: final.choices,
    vote: submitted(final.votes, actorId)?.index ?? null,
    bet: submitted(final.bets, actorId)?.value ?? null,
    answered: Boolean(submitted(final.answers, actorId)),
    ...(['finalAnswer', 'finalSpecialAnswer'].includes(room.phase) && {
      remainingAnswers: final.eligible.length - final.answers.length,
    }),
    question: final.question && {
      prompt: final.question.prompt, media: final.question.media ?? null,
      ...(host && { answer: final.question.answer }),
    },
    ...(host && ['finalJudge', 'finalSpecialJudge'].includes(room.phase) && { answers: final.answers }),
    ...(final.result && { result: final.result }),
    winners: final.winners,
    decidedBy: final.decidedBy,
  };
}
