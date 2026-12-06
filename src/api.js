export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch('/api' + path, {
    method,
    ...(body !== undefined && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'Не удалось выполнить запрос.'), {
    status: response.status,
  });
  return data;
}

export function newQuestion() {
  return { prompt: '', answer: '', value: 100 };
}

export function newTopic() {
  return { name: '', questions: [newQuestion()] };
}

export function newRound() {
  return { multiplier: 1, topics: [newTopic()] };
}

export const demoQuiz = {
  title: 'Вечер вопросов',
  finalTopics: [
    { name: 'География', prompt: 'Как называется столица Исландии?', answer: 'Рейкьявик' },
    { name: 'Литература', prompt: 'Кто написал повесть «Маленький принц»?', answer: 'Антуан де Сент-Экзюпери' },
  ],
  rounds: [{
    multiplier: 1,
    topics: [
      { name: 'Космос', questions: [
        { value: 100, prompt: 'Как называется естественный спутник Земли?', answer: 'Луна' },
        { value: 200, prompt: 'На какой планете находится вулкан Олимп?', answer: 'Марс' },
      ] },
      { name: 'Культура', questions: [
        { value: 100, prompt: 'Кто написал роман «Мастер и Маргарита»?', answer: 'Михаил Булгаков' },
        { value: 200, prompt: 'Сколько струн у классической гитары?', answer: 'Шесть' },
      ] },
      { name: 'Наука', questions: [
        { value: 100, prompt: 'Как называется переход воды из жидкого состояния в газообразное?', answer: 'Испарение' },
        { value: 200, prompt: 'Какой химический элемент обозначают символом Fe?', answer: 'Железо' },
      ] },
    ],
  }],
};
