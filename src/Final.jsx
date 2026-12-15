import { useState } from 'react';
import { QuestionMedia } from './Media.jsx';
import Icon from './Icon.jsx';

const ordinarySteps = ['Голосование', 'Ставка', 'Письменный ответ'];
const pointForms = { one: 'балл', few: 'балла', many: 'баллов' };
const pointPlural = new Intl.PluralRules('ru');
const winnerReason = {
  correct: 'Победителя определило число верных ответов.',
  mistakes: 'При равном числе верных ответов победил игрок с меньшим числом ошибок.',
  draw: 'У претендентов совпала статистика. Победителя определила жеребьёвка.',
};
const confetti = Array.from({ length: 22 }, (_, index) => ({
  '--x': `${5 + (index * 37) % 91}%`,
  '--delay': `${(index * 41) % 280}ms`,
  '--drift': `${(index % 2 ? 1 : -1) * (22 + (index * 13) % 64)}px`,
}));

function FinalStage({ phase, seconds }) {
  const special = phase.startsWith('finalSpecial');
  const step = ['finalVote', 'finalTie'].includes(phase) ? 0 : phase === 'finalBet' ? 1 : 2;
  return <div className="final-stage">
    {special ? <strong>Особый финал</strong> :
      <ol className="final-steps" aria-label="Этапы обычного финала">
        {ordinarySteps.map((label, index) => <li key={label} aria-current={index === step ? 'step' : undefined}>
          {label}
        </li>)}
      </ol>}
    {seconds !== null && <span className="final-clock" role="timer" aria-label="Оставшееся время">{seconds} с</span>}
  </div>;
}

export function FinalResult({ result, members }) {
  return <section className="card final-result">
    <h2>{result.special ? 'Результаты особого финала' : 'Результаты финала'}</h2>
    <p>{result.prompt}</p>
    {result.answer && <p className="host-answer"><span>Правильный ответ</span><strong>{result.answer}</strong></p>}
    <ul className="final-result-list">
      {result.players.map(player => <li key={player.actorId}>
        <div className="final-result-heading">
          <strong>{members.find(member => member.id === player.actorId)?.name}</strong>
          <strong className="result-delta" data-positive={player.delta > 0}>
            {player.delta > 0 ? '+' : player.delta < 0 ? '−' : ''}{Math.abs(player.delta)} {pointForms[pointPlural.select(Math.abs(player.delta))]}
          </strong>
        </div>
        <div>{player.text ?? 'Ответ не отправлен'}</div>
        <small>{player.accepted ? 'Верно' : player.text === null ? 'Без ответа' : 'Неверно'}
          {player.bet !== null && ` · Ставка ${player.bet}`} · Итого {player.score}</small>
      </li>)}
    </ul>
  </section>;
}

function TieBreak({ decision, members, winnerId }) {
  const { reason, correct, contenders } = decision;
  return <div className="tie-break">
    <p>{winnerReason[reason]}{!contenders && ` Верных ответов: ${correct}.`}</p>
    {contenders && <details>
      <summary>Статистика претендентов</summary>
      <table aria-label="Статистика претендентов">
        <thead>
          <tr><th scope="col">Игрок</th><th scope="col">Верно</th><th scope="col">Ошибки</th></tr>
        </thead>
        <tbody>
          {contenders.map(({ id, correct, mistakes }) => <tr key={id}>
            <th scope="row">
              {members.find(member => member.id === id)?.name}
              {id === winnerId && <small>Победитель</small>}
            </th>
            <td>{correct}</td><td>{mistakes}</td>
          </tr>)}
        </tbody>
      </table>
    </details>}
  </div>;
}

export default function Final({ room, user, disabled, command, seconds }) {
  const [value, setValue] = useState('');
  const [reference, setReference] = useState('');
  const [correct, setCorrect] = useState([]);
  const { final, phase, members } = room;
  const host = user.id === room.hostId;
  const send = (action, data) => command(action, { stageId: final.stageId, ...data });
  const stage = <FinalStage phase={phase} seconds={seconds} />;

  if (phase === 'finished') {
    const winners = members.filter(member => final.winners.includes(member.id));
    return <section className={winners.length ? 'card victory' : 'card'}>
      {winners.length > 0 && <>
        <div className="victory-confetti" aria-hidden="true">
          {confetti.map((style, index) => <i key={index} style={style} />)}
        </div>
        <div className="victory-trophy"><Icon name="trophy" /></div>
      </>}
      <h2>{winners.length > 1 ? 'Победители' : winners.length ? 'Победитель' : 'Партия без победителя'}</h2>
      {winners.length > 0 && <ul className="victory-winners">
        {winners.map(member => <li key={member.id}>
          <strong>{member.name}</strong>
          <span>{member.score} {pointForms[pointPlural.select(Math.abs(member.score))]}</span>
        </li>)}
      </ul>}
      {final.decidedBy && <TieBreak decision={final.decidedBy} members={members} winnerId={final.winners[0]} />}
      <p>Итоговые баллы всех игроков — на табло.</p>
    </section>;
  }
  if (phase === 'finalVote' || phase === 'finalTie') {
    const voting = phase === 'finalVote';
    const indices = voting ? final.topics.map((_, index) => index) : final.choices;
    return <section className="card">
      {stage}
      <h2>Выбор темы финала</h2>
      <p>{voting ? final.vote !== null ? `Ваш голос: ${final.topics[final.vote]}` :
        final.eligible ? 'Проголосуйте за одну тему.' : 'Финалисты голосуют.' :
        'Ведущий выбирает из тем, набравших больше всего голосов.'}</p>
      {(voting ? final.eligible && final.vote === null : host) &&
        <div className="actions">{indices.map(index => <button key={index} className="button secondary"
          disabled={disabled} onClick={() => send(voting ? 'finalVote' : 'finalSelect', { index })}>
          {final.topics[index]}
        </button>)}</div>}
    </section>;
  }
  if (phase === 'finalBet') {
    const balance = members.find(member => member.id === user.id)?.score;
    return <section className="card">
      {stage}
      <h2>Ставки · {final.topics[final.topicIndex]}</h2>
      {final.eligible && final.bet === null ? <form onSubmit={event => {
        event.preventDefault();
        send('finalBet', { value: Number(value) });
      }}>
        <p>Подтверди ставку до окончания таймера. Если время выйдет, ставка составит 1 балл.</p>
        <div className="actions bet-presets">
          <button type="button" className="button secondary" disabled={disabled}
            onClick={() => setValue(String(Math.max(1, Math.floor(balance / 2))))}>Половина</button>
          <button type="button" className="button secondary" disabled={disabled}
            onClick={() => setValue(String(balance))}>Олл-ин</button>
        </div>
        <div className="row">
          <label className="compact">Ставка от 1 до {balance}
            <input type="number" min={1} max={balance} required value={value}
              onChange={event => setValue(event.target.value)} />
          </label>
          <button className="button primary" disabled={disabled}>Подтвердить ставку</button>
        </div>
      </form> : <p>{final.bet === null ? 'Финалисты делают ставки.' : `Твоя ставка: ${final.bet}`}</p>}
    </section>;
  }
  if (phase === 'finalShow' || phase === 'finalSpecialSetup') {
    const special = phase === 'finalSpecialSetup';
    return <section className="card">
      {stage}
      <h2>{special ? 'Правила особого финала' : final.topics[final.topicIndex]}</h2>
      {special && <p>За верный ответ дают 400 баллов. Если верно ответил один игрок, он побеждает.
        Если верно ответили несколько, они переходят в обычный финал.</p>}
      {host ? <form className="final-setup" onSubmit={event => {
        event.preventDefault();
        send('finalOpen', { prompt: value, answer: reference });
      }}>
        {special && <>
          <label>Вопрос для игроков<textarea required minLength={5} maxLength={500}
            value={value} onChange={event => setValue(event.target.value)} /></label>
          <label>Правильный ответ (необязательно)<input maxLength={500}
            value={reference} onChange={event => setReference(event.target.value)} /></label>
        </>}
        <p>{special ? 'Можно задать вопрос или определить победителя по статистике партии.' : 'Ставки приняты.'}</p>
        <div className="actions">
          <button className="button primary" disabled={disabled}>Показать вопрос</button>
          {special && <button className="button secondary" type="button" disabled={disabled}
            onClick={() => send('finalDecideWinner')}>Определить победителя по статистике</button>}
        </div>
      </form> : <p>Ждём вопрос ведущего.</p>}
    </section>;
  }
  const judging = ['finalJudge', 'finalSpecialJudge'].includes(phase);
  return <section className="question-card">
    {stage}
    <h2>{final.question.prompt}</h2>
    {!judging && <p className="final-progress" role="status">
      {final.answered && <strong>Ответ принят. </strong>}
      Ответы ещё не отправили: {final.remainingAnswers}.
    </p>}
    {host && final.question.answer && <div className="host-answer"><span>Правильный ответ</span>
      <strong>{final.question.answer}</strong></div>}
    {judging && host ? <form onSubmit={event => { event.preventDefault(); send('finalJudge', { correctIds: correct }); }}>
      <p>Отметь правильные ответы. Пустые ответы считаются неверными.</p>
      {(final.answers ?? []).map(answer => <p key={answer.actorId}>
        <label style={{ display: 'flex', alignItems: 'center' }}>
          <input type="checkbox" style={{ width: 'auto', minHeight: 0 }} checked={correct.includes(answer.actorId)}
            onChange={event => setCorrect(ids => event.target.checked ? [...ids, answer.actorId] :
              ids.filter(id => id !== answer.actorId))} />
          {members.find(member => member.id === answer.actorId)?.name}: {answer.text}
        </label>
      </p>)}
      <button className="button primary" disabled={disabled}>Подтвердить оценку</button>
    </form> : !judging && final.eligible && !final.answered ? <form onSubmit={event => {
      event.preventDefault();
      send('finalAnswer', { text: value });
    }}>
      <label>Твой ответ<textarea value={value} required maxLength={500}
        onChange={event => setValue(event.target.value)} /></label>
      <p><button className="button primary" disabled={disabled}>Отправить ответ</button></p>
    </form> : judging && <p role="status">{final.answered && <strong>Ответ принят. </strong>}Ведущий оценивает ответы.</p>}
    {final.question.media && <QuestionMedia media={final.question.media} roomCode={room.code} />}
  </section>;
}
