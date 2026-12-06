import { useState } from 'react';
import { QuestionMedia } from './Media.jsx';

export default function Final({ room, user, disabled, command }) {
  const [value, setValue] = useState('');
  const [correct, setCorrect] = useState([]);
  const { final, phase, members } = room;
  const host = user.id === room.hostId;
  const send = (action, data) => command(action, { stageId: final.stageId, ...data });

  if (phase === 'finished') {
    const winners = members.filter(member => final.winners.includes(member.id));
    return <section className="card">
      <h2>{winners.length > 1 ? 'Победители' : winners.length ? 'Победитель' : 'Партия без победителя'}</h2>
      {winners.map(member => <p key={member.id}><strong>{member.name}</strong> · {member.score} баллов</p>)}
      <p>Итоговые баллы всех игроков — на табло.</p>
    </section>;
  }
  if (phase === 'finalVote' || phase === 'finalTie') {
    const voting = phase === 'finalVote';
    const indices = voting ? final.topics.map((_, index) => index) : final.choices;
    return <section className="card">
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
      <h2>Ставки · {final.topics[final.topicIndex]}</h2>
      {final.eligible && final.bet === null ? <form onSubmit={event => {
        event.preventDefault();
        send('finalBet', { value: Number(value) });
      }}>
        <p>Подтверди ставку до окончания таймера. Если время выйдет, ставка составит 1 балл.</p>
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
      <h2>{special ? 'Особый финал' : final.topics[final.topicIndex]}</h2>
      {host ? <form onSubmit={event => { event.preventDefault(); send('finalOpen', { prompt: value }); }}>
        {special && <label>Вопрос для игроков<textarea required minLength={5} maxLength={500}
          value={value} onChange={event => setValue(event.target.value)} /></label>}
        <p>{special ? 'Можно задать новый вопрос или завершить партию без победителя.' : 'Ставки приняты.'}</p>
        <div className="actions">
          <button className="button primary" disabled={disabled}>Показать вопрос</button>
          {special && <button className="button secondary" type="button" disabled={disabled}
            onClick={() => send('finalNoWinner')}>Завершить без победителя</button>}
        </div>
      </form> : <p>Ждём вопрос ведущего.</p>}
    </section>;
  }
  const judging = ['finalJudge', 'finalSpecialJudge'].includes(phase);
  return <section className="question-card">
    <h2>{final.question.prompt}</h2>
    {final.question.media && <QuestionMedia media={final.question.media} roomCode={room.code} />}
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
    </form> : <p>{judging ? 'Ведущий оценивает ответы.' : final.answered ? 'Ответ принят.' : 'Игроки отвечают.'}</p>}
  </section>;
}
