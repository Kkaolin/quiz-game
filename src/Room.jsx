import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import Final, { FinalResult } from './Final.jsx';
import { QuestionMedia } from './Media.jsx';
import { api } from './api.js';

const phaseLabel = {
  lobby: 'Лобби', board: 'Игровое поле', preview: 'Вопрос открыт', buzz: 'Можно отвечать',
  exhausted: 'Попытки закончились',
  oral: 'Устный ответ', review: 'Ответ засчитан', roundsComplete: 'Раунды завершены', interrupted: 'Партия прервана',
};

function outcomeText(outcome) {
  if (!outcome) return '';
  if (outcome.reason === 'skipped') return 'Ведущий пропустил вопрос.';
  if (outcome.reason === 'no-attempt') return 'В этом вопросе больше нет попыток.';
  const score = outcome.delta > 0 ? '+' + outcome.delta : outcome.delta;
  if (outcome.reason === 'challenge-accepted') return `Оспаривание принято. ${outcome.text}: ${score} баллов.`;
  if (outcome.reason === 'challenge-rejected') return `Оспаривание отклонено. ${outcome.text}: ${score} баллов.`;
  return outcome.reason === 'timeout' ? `${outcome.text}: время вышло, ${score} баллов` :
    `${outcome.text}: ${score} баллов`;
}

function Players({ room, user, command, disabled }) {
  const [renaming, setRenaming] = useState(null);
  const canManage = room.phase === 'lobby' && room.ownerId === user.id;
  const canModerate = room.hostId === user.id &&
    ['board', 'preview', 'buzz', 'oral', 'review', 'exhausted'].includes(room.phase);
  const people = [...room.members].sort((a, b) => room.phase === 'lobby' ? 0 :
    Number(a.id === room.hostId) - Number(b.id === room.hostId) || b.score - a.score);
  const connected = people.filter(member => member.online).length;
  return <aside className="card players" id={room.phase === 'lobby' ? 'lobby-players' : undefined}>
    <div className="section-title"><h2>{room.phase === 'lobby' ? 'Участники' : 'Табло'}</h2>
      {room.phase === 'lobby' && <span className="muted">{connected} в сети · {people.length} / 10</span>}</div>
    <ul className="player-list">{people.map(member => <li key={member.id}>
      <div className="player-main">
        <div className={member.online ? 'avatar online' : 'avatar'} title={member.online ? 'В сети' : 'Не в сети'}>
          {member.name.slice(0, 1).toUpperCase()}
        </div>
        <div className="player-name"><strong>{member.name}</strong> {member.id === user.id && <span>(вы)</span>}
          <small>{[member.id === room.hostId ? 'Ведущий' : 'Игрок',
            member.id === room.ownerId && 'админ лобби', member.online ? 'в сети' : 'не в сети',
            member.challengeMuted && 'споры запрещены'].filter(Boolean).join(' · ')}</small>
        </div>
        {room.phase !== 'lobby' && member.id !== room.hostId && <strong className="score">{member.score}</strong>}
      </div>
      {canManage && <div className="player-actions">
        {member.id !== room.hostId && <button className="button ghost" disabled={disabled}
          onClick={() => command('assignHost', { memberId: member.id })}>Назначить ведущим</button>}
        {member.id !== room.ownerId && <button className="button ghost" disabled={disabled}
          onClick={() => {
            if (window.confirm(`Исключить игрока «${member.name}» из этой комнаты?`)) command('kick', { memberId: member.id });
          }}>Исключить</button>}
      </div>}
      {canModerate && member.id !== room.hostId && <div className="player-actions">
        {renaming === member.id ? <form onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void command('renamePlayer', { memberId: member.id, name: form.get('name') });
          setRenaming(null);
        }}>
          <label>Ник игрока<input name="name" defaultValue={member.name} minLength={2} maxLength={20} required /></label>
          <button className="button secondary" disabled={disabled}>Сохранить</button>
          <button type="button" className="button ghost" onClick={() => setRenaming(null)}>Отмена</button>
        </form> : <button className="button ghost" disabled={disabled}
          aria-label={`Изменить ник игрока ${member.name}`}
          onClick={() => setRenaming(member.id)}>Изменить ник</button>}
        <button className="button ghost" disabled={disabled}
          aria-label={`${member.challengeMuted ? 'Разрешить' : 'Запретить'} споры для ${member.name}`}
          onClick={() => command('setChallengeMute', { memberId: member.id, muted: !member.challengeMuted })}>
          {member.challengeMuted ? 'Разрешить споры' : 'Запретить споры'}
        </button>
      </div>}
    </li>)}</ul>
  </aside>;
}

function Review({ room, user, disabled, onQuestion }) {
  const { current } = room;
  const { review } = current;
  if (!review) return null;
  if (room.hostId === user.id) {
    const challenge = review.next;
    if (!challenge) return <button className="button primary" disabled={disabled}
      onClick={() => onQuestion('close')}>К игровому полю</button>;
    const challenger = room.members.find(member => member.id === challenge.actorId);
    return <section className="host-answer" aria-label="Решение по оспариванию">
      <strong>{challenger?.name} оспаривает ответ</strong>
      <span>В очереди на рассмотрение: {review.pendingCount}</span>
      <div className="actions">
        <button className="button primary" disabled={disabled}
          onClick={() => onQuestion('resolveChallenge', { challengeId: challenge.id, accepted: true })}>
          Принять спор
        </button>
        <button className="button secondary" disabled={disabled}
          onClick={() => onQuestion('resolveChallenge', { challengeId: challenge.id, accepted: false })}>
          Отклонить спор
        </button>
      </div>
    </section>;
  }
  const muted = room.members.find(member => member.id === user.id)?.challengeMuted;
  if (review.overturned) return <p className="muted">Ответ признан неверным. Оспаривание закрыто.</p>;
  return <>
    {review.pendingCount > 0 && <p className="muted" role="status">Ведущий рассматривает оспаривание.</p>}
    {review.ownStatus === 'pending' && <p className="muted">Ваш спор отправлен.</p>}
    {review.ownStatus === 'rejected' && <p className="muted">Ваш спор отклонён.</p>}
    {current.responderId !== user.id && !review.ownStatus && (muted ?
      <p className="muted">Ведущий ограничил вам право оспаривания.</p> :
      <button className="button secondary" disabled={disabled}
        onClick={() => onQuestion('challenge')}>Оспорить ответ</button>)}
  </>;
}

export default function Room({ code, user, leave }) {
  const socket = useRef(null);
  const clock = useRef(0);
  const [room, setRoom] = useState(null);
  const [online, setOnline] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const [inviteNotice, setInviteNotice] = useState('');
  const [passwordChanged, setPasswordChanged] = useState(false);
  useEffect(() => {
    const client = io({ auth: { code } });
    socket.current = client;
    client.on('connect', () => { setError(''); });
    client.on('disconnect', () => setOnline(false));
    client.on('connect_error', problem => { setOnline(false); setError(problem.message); });
    client.on('room:problem', setError);
    client.on('room:kicked', () => {
      setRoom(null);
      setError('Вы исключены из этой комнаты.');
    });
    client.on('room:snapshot', fresh => {
      clock.current = fresh.serverNow - Date.now();
      setNow(Date.now() + clock.current);
      setRoom(previous => !previous || fresh.version >= previous.version ? fresh : previous);
      setOnline(true);
    });
    const tick = setInterval(() => setNow(Date.now() + clock.current), 50);
    return () => {
      clearInterval(tick);
      socket.current = null;
      client.disconnect();
    };
  }, [code]);

  async function command(action, payload = {}) {
    const client = socket.current;
    if (!client?.connected || !online || pending) return;
    setPending(true);
    setError('');
    try {
      const id = globalThis.crypto?.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
        value => value.toString(16).padStart(2, '0')).join('').replace(/^(........)(....)(....)(....)/u, '$1-$2-$3-$4-');
      const result = await client.timeout(5000).emitWithAck('room:command', { id, action, payload });
      if (!result.ok) setError(result.error);
    } catch {
      setError('Сервер не подтвердил действие. Проверьте состояние комнаты.');
    } finally {
      setPending(false);
    }
  }

  const inviteUrl = location.origin + '/room/' + code;
  async function copyInvite(value, label, inputId) {
    try {
      await navigator.clipboard.writeText(value);
      setInviteNotice(label);
    } catch {
      const field = document.getElementById(inputId);
      field?.focus();
      field?.select();
      setInviteNotice('Текст выделен. Скопируйте его вручную.');
    }
  }

  async function shareInvite() {
    try {
      await navigator.share({ title: 'Приглашение в Quizorix', text: `Комната ${code}`, url: inviteUrl });
    } catch (problem) {
      if (problem.name !== 'AbortError') setInviteNotice('Поделиться не удалось. Можно скопировать ссылку.');
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get('changeAccessCode');
    setPending(true);
    setPasswordChanged(false);
    setError('');
    try {
      await api('/rooms/' + code + '/password', { method: 'PATCH', body: { password } });
      form.reset();
      setPasswordChanged(true);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setPending(false);
    }
  }

  if (!room) return <section className="card room-loading">
    <h1>Комната {code}</h1>
    <p role={error ? 'alert' : 'status'}>{error || 'Подключаемся к лобби…'}</p>
    <button className="button secondary" onClick={leave}>В главное меню</button>
  </section>;

  const isHost = user.id === room.hostId;
  const isOwner = user.id === room.ownerId;
  const disabled = !online || pending || room.paused;
  const current = room.current;
  const remaining = room.paused ? room.remainingMs : room.deadlineAt === null ? null : room.deadlineAt - now;
  const actor = room.members.find(member => member.id === current?.responderId);
  const noQuestions = room.board.every(topic => topic.questions.every(question => question.used));
  const missingPlayers = Math.max(0, 2 - room.members.filter(member => member.id !== room.hostId && member.online).length);
  const hostOnline = room.members.some(member => member.id === room.hostId && member.online);
  const startReason = !online ? 'Восстанавливаем соединение.' : pending ? 'Выполняем действие…' :
    !hostOnline ? 'Ожидание подключения ведущего.' :
      missingPlayers === 2 ? 'Ожидание ещё двух игроков.' : missingPlayers === 1 ? 'Ожидание ещё одного игрока.' : '';
  const previewing = room.phase === 'preview';
  const secondsLeft = Math.ceil(Math.max(0, remaining ?? 0) / 1000);
  const answersOpen = room.phase === 'buzz' && online && !room.paused && secondsLeft > 0;
  const canTry = !disabled && answersOpen && !current?.ineligible && (current?.penaltyUntil ?? 0) <= now;
  const onQuestion = (action, extra) => command(action, { ...extra, questionId: current.id });

  return <section className="room">
    <div className="room-head">
      <div><button className="text-button" onClick={leave}>Главное меню</button>
        <h1>{room.title}</h1><p className="muted">{current?.review?.overturned ? 'Ответ отменён' :
          current?.review?.pendingCount ? 'Оспаривание' : (phaseLabel[room.phase] ??
            (room.phase === 'finished' ? 'Партия завершена' : 'Финал'))} · Комната {code}
          {room.phase !== 'lobby' && ` · Раунд ${room.roundIndex + 1} из ${room.roundCount}`}</p></div>
      {!current && !room.final && remaining !== null && <div className="timer" aria-label="Оставшееся время">
        {secondsLeft} <span>с</span></div>}
    </div>
    {!online && <p className="notice" role="status">Связь потеряна. Восстанавливаем подключение…</p>}
    {room.paused && <p className="notice" role="status">Пауза до возвращения ведущего.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className={room.phase === 'lobby' ? 'room-layout lobby-layout' : 'room-layout'}>
      <div className="room-main">
        {room.lastOutcome && current?.ownLoss == null && <p className="event" role="status">{outcomeText(room.lastOutcome)}</p>}
        {room.phase === 'lobby' && <section className="card invite">
          <div className="section-title"><h2>Пригласить игроков</h2>
            <a className="lobby-players-link" href="#lobby-players">
              Участники · {room.members.filter(member => member.online).length} в сети
            </a>
          </div>
          <p>Передайте участникам код или ссылку и пароль комнаты.</p>
          <div className="invite-code-row">
            <label>Код комнаты<input id="invite-code" readOnly value={code}
              onFocus={event => event.target.select()} /></label>
            <button className="button secondary" onClick={() => copyInvite(code, 'Код скопирован.', 'invite-code')}>
              Скопировать код
            </button>
          </div>
          <label>Ссылка на комнату<input id="invite-url" readOnly value={inviteUrl}
            onFocus={event => event.target.select()} /></label>
          <div className="actions">
            <button className="button secondary" onClick={() => copyInvite(inviteUrl, 'Ссылка скопирована.', 'invite-url')}>
              Скопировать ссылку
            </button>
            {typeof navigator.share === 'function' && <button className="button ghost" onClick={shareInvite}>Поделиться</button>}
          </div>
          {inviteNotice && <p className="inline-notice" role="status">{inviteNotice}</p>}
          {isOwner && <div className="lobby-start">
            <button className="button primary" disabled={Boolean(startReason)}
              aria-describedby={startReason ? 'start-reason' : undefined}
              onClick={() => command('start')}>Начать партию</button>
            {startReason && <p id="start-reason" role="status">{startReason}</p>}
          </div>}
          {isOwner && <details className="room-password">
            <summary>Сменить пароль лобби</summary>
            <form className="row" autoComplete="off" onSubmit={changePassword}>
              <label>Новый пароль лобби<input id="change-room-access" name="changeAccessCode" type="password"
                minLength={4} maxLength={20} autoComplete="new-password" required /></label>
              <button className="button ghost" disabled={disabled}>Сохранить пароль</button>
            </form>
            {passwordChanged && <p className="inline-notice" role="status">Пароль лобби изменён.</p>}
          </details>}
        </section>}
        {room.phase === 'board' && <section className="card board">
          <h2>{isHost ? 'Выберите вопрос' : 'Игровое поле'}</h2>
          {room.board.map((topic, index) => <div className="board-row" key={index}>
            <h3>{topic.name}</h3>
            <div className="tiles">{topic.questions.map(question => <button key={question.id} className="tile"
              aria-label={`${topic.name}, ${question.value} баллов`}
              disabled={disabled || !isHost || question.used} data-used={question.used}
              onClick={() => command('open', { questionId: question.id })}>{question.used ? '✓' : question.value}</button>)}</div>
          </div>)}
          {isHost && noQuestions && <button className="button primary" disabled={disabled}
            onClick={() => command('nextRound')}>{room.roundIndex + 1 === room.roundCount ?
              'Завершить раунды' : 'Следующий раунд'}</button>}
          {!isHost && <p className="muted">Следующий вопрос выбирает ведущий.</p>}
        </section>}
        {current && <section className="question-card">
          <span className="value-tag">{current.value} баллов</span>
          <h2>{current.prompt}</h2>
          <div className="question-response">
            {(previewing || room.phase === 'buzz') && <div className="answer-signal" data-open={answersOpen}>
              <div className="answer-signal-label">
                <span role="status">{room.paused ? 'Отсчёт на паузе' : answersOpen ? 'Можно отвечать' :
                  previewing && secondsLeft > 0 ? 'До начала ответов' :
                    previewing ? 'Ответы открываются…' : 'Приём ответов закрывается…'}</span>
                <span role="timer" aria-label="Оставшееся время">{secondsLeft} с</span>
              </div>
              <div className="answer-signal-bar" aria-hidden="true" />
            </div>}
            {room.phase === 'oral' && <div className="answer-signal-label">
              <span>{actor?.id === user.id ? 'Ваш ход. Ответьте устно ведущему.' : `Отвечает ${actor?.name ?? 'игрок'}.`}</span>
              <span role="timer" aria-label="Оставшееся время">{secondsLeft} с</span>
            </div>}
            {current.ownLoss != null && <p className="attempt-loss" role="status">
              <strong>−{Math.abs(current.ownLoss)} баллов.</strong> Ваша попытка на этот вопрос использована.
            </p>}
            {!isHost && ['preview', 'buzz'].includes(room.phase) && <>
              {current.ineligible && current.ownLoss == null && <p className="muted">Вы пропустили вопрос или уже отвечали.</p>}
              <div className="actions">
                <button className="button buzz" disabled={!canTry} onClick={() => onQuestion('buzz')}>
                  {(current.penaltyUntil ?? 0) > now ? 'Фальстарт' : 'Ответить'}</button>
                <button className="button secondary" disabled={disabled || current.ineligible}
                  onClick={() => onQuestion('pass')}>Пас</button>
              </div>
            </>}
          </div>
          {current.media && <QuestionMedia key={current.id} media={current.media} roomCode={code}
            startAt={current.mediaStartedAt} elapsed={Math.max(0, (now - current.mediaStartedAt) / 1000)} />}
          {isHost && <div className="host-answer"><span>Правильный ответ</span><strong>{current.answer}</strong></div>}
          {room.phase === 'review' && <Review room={room} user={user} disabled={disabled} onQuestion={onQuestion} />}
          {room.phase === 'exhausted' && <p className="muted">У игроков больше нет попыток на этот вопрос.</p>}
          {isHost && room.phase === 'exhausted' && <button className="button primary" disabled={disabled}
            onClick={() => onQuestion('close')}>К игровому полю</button>}
          {isHost && !['review', 'exhausted'].includes(room.phase) && <div className="actions">
            {current.media && ['preview', 'buzz'].includes(room.phase) && <>
              {!current.media.type.startsWith('image/') && <button className="button secondary" disabled={disabled}
                onClick={() => onQuestion('playMedia')}>Запустить медиа</button>}
              <button className="button ghost" disabled={disabled} onClick={() => onQuestion('skipMedia')}>Пропустить медиа</button>
            </>}
            {room.phase === 'oral' && <>
              <button className="button primary" disabled={disabled}
                onClick={() => onQuestion('judge', { correct: true, attemptId: current.attemptId })}>Верно</button>
              <button className="button secondary" disabled={disabled}
                onClick={() => onQuestion('judge', { correct: false, attemptId: current.attemptId })}>Неверно</button>
            </>}
            <button className="button ghost" disabled={disabled} onClick={() => onQuestion('skip')}>Пропустить вопрос</button>
          </div>}
        </section>}
        {room.final && room.phase !== 'interrupted' && <>
          <Final key={room.final.stageId} room={room} user={user} disabled={disabled} command={command}
            seconds={remaining === null ? null : secondsLeft} />
          {room.final.result && <FinalResult result={room.final.result} members={room.members} />}
        </>}
        {['roundsComplete', 'interrupted'].includes(room.phase) && <section className="card">
          <h2>{phaseLabel[room.phase]}</h2>
          {room.phase === 'interrupted' && <p>Сервер был перезапущен. Для новой партии создайте комнату.</p>}
          {room.phase === 'roundsComplete' ? isHost ?
            <button className="button primary" disabled={disabled} onClick={() => command('startFinal')}>Начать финал</button> :
            <p>Ждём, пока ведущий начнёт финал.</p> :
            <button className="button primary" onClick={leave}>В главное меню</button>}
        </section>}
      </div>
      <Players room={room} user={user} command={command} disabled={disabled} />
    </div>
  </section>;
}
