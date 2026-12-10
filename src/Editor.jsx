import { useState } from 'react';
import { newQuestion, newRound, newTopic } from './api.js';
import { MediaField } from './Media.jsx';

const emptyFinalTopic = () => ({ name: '', prompt: '', answer: '' });

export default function Editor({ initial, save, cancel }) {
  const [quiz, setQuiz] = useState(() => ({
    title: '', rounds: [newRound()], ...initial, finalTopics: initial?.finalTopics ?? [emptyFinalTopic()],
  }));
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [error, setError] = useState('');
  const update = fn => setQuiz(previous => {
    const next = structuredClone(previous);
    fn(next);
    return next;
  });

  async function submit(event) {
    event.preventDefault();
    if (uploads) return;
    setBusy(true);
    setError('');
    try {
      await save(quiz);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  return <form className="editor card" onSubmit={submit}>
    <div className="section-title">
      <h2>{initial ? 'Редактировать квиз' : 'Новый квиз'}</h2>
      <button className="button ghost" type="button" disabled={uploads > 0} onClick={cancel}>Закрыть</button>
    </div>
    <label>Название квиза<input required minLength={3} maxLength={50} value={quiz.title}
      onChange={event => update(next => { next.title = event.target.value; })} /></label>
    {quiz.rounds.map((round, ri) => <fieldset className="round-editor" disabled={uploads > 0} key={ri}>
      <legend>Раунд {ri + 1}</legend>
      <div className="row">
        <label className="compact">Коэффициент баллов
          <input required type="number" min={1} max={5} value={round.multiplier}
            onChange={event => update(next => { next.rounds[ri].multiplier = event.target.valueAsNumber || ''; })} />
        </label>
        {quiz.rounds.length > 1 && <button className="button ghost" type="button"
          onClick={() => {
            if (window.confirm('Удалить раунд вместе со всеми его темами и вопросами?')) {
              update(next => next.rounds.splice(ri, 1));
            }
          }}>Удалить раунд</button>}
      </div>
      {round.topics.map((topic, ti) => <div className="topic-editor" key={ti}>
        <div className="row">
          <label>Тема {ti + 1}<input required minLength={3} maxLength={50} value={topic.name}
            onChange={event => update(next => { next.rounds[ri].topics[ti].name = event.target.value; })} /></label>
          {round.topics.length > 1 && <button className="button ghost" type="button"
            onClick={() => {
              if (window.confirm('Удалить тему вместе с её вопросами?')) update(next => next.rounds[ri].topics.splice(ti, 1));
            }}>Удалить тему</button>}
        </div>
        {topic.questions.map((question, qi) => <div className="question-editor" key={qi}>
          <label>Вопрос {qi + 1}<textarea required minLength={5} maxLength={500} value={question.prompt}
            onChange={event => update(next => {
              next.rounds[ri].topics[ti].questions[qi].prompt = event.target.value;
            })} /></label>
          <div className="row">
            <label>Правильный ответ<input required maxLength={500} value={question.answer}
              onChange={event => update(next => {
                next.rounds[ri].topics[ti].questions[qi].answer = event.target.value;
              })} /></label>
            <label className="compact">Баллы<input required type="number" min={100} max={1000} value={question.value}
              onChange={event => update(next => {
                next.rounds[ri].topics[ti].questions[qi].value = event.target.valueAsNumber || '';
              })} /></label>
            {topic.questions.length > 1 && <button className="button ghost" type="button"
              onClick={() => update(next => next.rounds[ri].topics[ti].questions.splice(qi, 1))}>Удалить вопрос</button>}
          </div>
          <MediaField media={question.media} onBusy={loading => setUploads(count => count + (loading ? 1 : -1))}
            change={media =>
            update(next => { next.rounds[ri].topics[ti].questions[qi].media = media; })} />
        </div>)}
        <button className="button secondary" type="button" disabled={topic.questions.length === 10}
          onClick={() => update(next => next.rounds[ri].topics[ti].questions.push(newQuestion()))}>Добавить вопрос</button>
      </div>)}
      <button className="button secondary" type="button" disabled={round.topics.length === 10}
        onClick={() => update(next => next.rounds[ri].topics.push(newTopic()))}>Добавить тему</button>
    </fieldset>)}
    <fieldset className="round-editor" disabled={uploads > 0}><legend>Темы финала</legend>
      {quiz.finalTopics.map((topic, index) => <div className="topic-editor" key={index}>
        <label>Название темы {index + 1}<input required minLength={3} maxLength={50} value={topic.name}
          onChange={event => update(next => { next.finalTopics[index].name = event.target.value; })} /></label>
        <label>Финальный вопрос<textarea required minLength={5} maxLength={500} value={topic.prompt}
          onChange={event => update(next => { next.finalTopics[index].prompt = event.target.value; })} /></label>
        <label>Правильный ответ в финале<input required maxLength={500} value={topic.answer}
          onChange={event => update(next => { next.finalTopics[index].answer = event.target.value; })} /></label>
        <MediaField media={topic.media} onBusy={loading => setUploads(count => count + (loading ? 1 : -1))}
          change={media =>
          update(next => { next.finalTopics[index].media = media; })} />
        {quiz.finalTopics.length > 1 && <button type="button" className="button ghost"
          onClick={() => update(next => next.finalTopics.splice(index, 1))}>Удалить тему</button>}
      </div>)}
      <button type="button" className="button secondary" disabled={quiz.finalTopics.length === 10}
        onClick={() => update(next => next.finalTopics.push(emptyFinalTopic()))}>Добавить тему финала</button>
    </fieldset>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="actions">
      <button className="button secondary" type="button" disabled={quiz.rounds.length === 10 || uploads > 0}
        onClick={() => update(next => next.rounds.push(newRound()))}>Добавить раунд</button>
      <button className="button primary" disabled={busy || uploads > 0}>Сохранить квиз</button>
    </div>
  </form>;
}
