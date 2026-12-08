import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import express from 'express';
import { requireThat } from './game.js';

const types = {
  'image/jpeg': buffer => buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': buffer => buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/gif': buffer => /^GIF8[79]a$/u.test(buffer.toString('ascii', 0, 6)),
  'image/webp': buffer => buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP',
  'audio/mpeg': buffer => buffer.toString('ascii', 0, 3) === 'ID3' ||
    (buffer[0] === 255 && (buffer[1] & 224) === 224),
  'audio/wav': buffer => buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE',
  'audio/x-wav': buffer => types['audio/wav'](buffer),
  'audio/ogg': buffer => buffer.toString('ascii', 0, 4) === 'OggS',
  'audio/mp4': buffer => types['video/mp4'](buffer),
  'video/mp4': buffer => buffer.toString('ascii', 4, 8) === 'ftyp',
  'video/webm': buffer => buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
};

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
export const mediaFolder = directory => resolve(directory ?? '.data/media');

export function validMedia(type, data) {
  return typeof type === 'string' && Object.hasOwn(types, type) && Buffer.isBuffer(data) &&
    data.length >= 12 && data.length <= MAX_MEDIA_BYTES && types[type](data);
}

export async function mediaBytes(file, folder) {
  if (file.data != null) return Buffer.from(file.data);
  try {
    return await readFile(resolve(folder, file.id));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    requireThat(false, 'Вложение недоступно. Загрузите файл заново в редакторе.', 404);
  }
}

export function attachMedia(app, { db, rooms, authorize, admit, mediaDirectory }) {
  const folder = mediaFolder(mediaDirectory);
  app.post('/api/media', authorize, express.raw({ type: Object.keys(types), limit: MAX_MEDIA_BYTES, inflate: false }),
    async (req, res) => {
      admit(`media:${req.user.id}`, 15, 60_000);
      const type = req.get('content-type')?.split(';')[0].toLowerCase();
      requireThat(validMedia(type, req.body), 'Выберите поддерживаемое изображение, аудио или видео до 10 МБ.');
      const id = randomUUID();
      await db.query('INSERT INTO media (id, user_id, type, data) VALUES ($1, $2, $3, $4)', [id, req.user.id, type, req.body]);
      res.status(201).json({ id, type });
    });

  app.get('/api/media/:id', authorize, async (req, res) => {
    const id = req.params.id;
    requireThat(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(id), 'Файл не найден.', 404);
    const result = await db.query('SELECT id, user_id, type, data FROM media WHERE id = $1', [id]);
    const file = result.rows[0];
    requireThat(file, 'Файл не найден.', 404);
    if (file.user_id !== req.user.id) {
      const code = req.query.room;
      requireThat(typeof code === 'string' && /^[A-HJ-NP-Z2-9]{6}$/u.test(code), 'Файл недоступен.', 403);
      const view = await rooms.snapshot(code, req.user.id);
      requireThat(view.current?.media?.id === id || view.final?.question?.media?.id === id, 'Файл недоступен.', 403);
    }
    const data = await mediaBytes(file, folder);
    res.set({ 'Content-Type': file.type, 'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store' });
    const range = req.range(data.length);
    if (range === -1) return res.status(416).set('Content-Range', `bytes */${data.length}`).end();
    if (range?.type === 'bytes' && range.length === 1) {
      const { start, end } = range[0];
      return res.status(206).set('Content-Range', `bytes ${start}-${end}/${data.length}`).send(data.subarray(start, end + 1));
    }
    return res.send(data);
  });
}

export function quizQuestions(quiz) {
  return [...quiz.rounds.flatMap(round => round.topics.flatMap(topic => topic.questions)), ...(quiz.finalTopics ?? [])];
}

export async function authorizeQuizMedia(db, quiz, userId) {
  const questions = quizQuestions(quiz);
  const assets = new Map(questions.filter(question => question.media).map(question => [question.media.id, null]));
  for (const id of assets.keys()) {
    const result = await db.query('SELECT type FROM media WHERE id = $1 AND user_id = $2', [id, userId]);
    requireThat(result.rows[0], 'Вопрос содержит недоступный файл.', 403);
    assets.set(id, result.rows[0].type);
  }
  for (const question of questions) {
    if (question.media) question.media.type = assets.get(question.media.id);
  }
}
