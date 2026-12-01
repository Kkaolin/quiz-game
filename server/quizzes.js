import { randomUUID } from 'node:crypto';
import { requireThat } from './game.js';

export function boundedText(value, min, max, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  requireThat(text.length >= min && text.length <= max, `${label}: от ${min} до ${max} символов.`);
  return text;
}

function list(value, label) {
  requireThat(Array.isArray(value) && value.length >= 1 && value.length <= 10,
    `${label}: от 1 до 10 элементов.`);
  return value;
}

function integer(value, min, max, label) {
  requireThat(Number.isInteger(value) && value >= min && value <= max,
    `${label}: целое число от ${min} до ${max}.`);
  return value;
}

export function validateQuiz(input) {
  return {
    title: boundedText(input?.title, 3, 50, 'Название квиза'),
    rounds: list(input?.rounds, 'Раунды').map(round => ({
      multiplier: integer(round?.multiplier, 1, 5, 'Коэффициент раунда'),
      topics: list(round?.topics, 'Темы').map(topic => ({
        name: boundedText(topic?.name, 3, 50, 'Название темы'),
        questions: list(topic?.questions, 'Вопросы').map(question => ({
          id: randomUUID(),
          value: integer(question?.value, 100, 1000, 'Цена вопроса'),
          prompt: boundedText(question?.prompt, 5, 500, 'Текст вопроса'),
          answer: boundedText(question?.answer, 1, 500, 'Правильный ответ'),
        })),
      })),
    })),
  };
}
