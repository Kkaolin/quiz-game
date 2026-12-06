import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import express from 'express';
import { requireThat } from './game.js';

const types = {
  'image/jpeg': buffer => buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': buffer => buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/gif': buffer => /^GIF8[79]a$/u.test(buffer.toString('ascii', 0, 6)),
  'audio/mpeg': buffer => buffer.toString('ascii', 0, 3) === 'ID3' ||
    (buffer[0] === 255 && (buffer[1] & 224) === 224),
  'audio/wav': buffer => buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE',
  'audio/x-wav': buffer => types['audio/wav'](buffer),
  'video/mp4': buffer => buffer.toString('ascii', 4, 8) === 'ftyp',
};

export function attachMedia(app, { db, rooms, authorize, admit, mediaDirectory }) {
  const folder = resolve(mediaDirectory ?? '.data/media');
  app.post('/api/media', authorize, express.raw({ type: Object.keys(types), limit: '10mb', inflate: false }),
    async (req, res) => {
      admit(`media:${req.user.id}`, 15, 60_000);
      const type = req.get('content-type')?.split(';')[0].toLowerCase();
      requireThat(Object.hasOwn(types, type) && Buffer.isBuffer(req.body) && req.body.length >= 12 &&
        types[type](req.body), 'Выберите файл JPG, PNG, GIF, MP3, WAV или MP4 до 10 МБ.');
      const id = randomUUID();
      await mkdir(folder, { recursive: true });
      const path = resolve(folder, id);
      await writeFile(path, req.body, { flag: 'wx' });
      try {
        await db.query('INSERT INTO media (id, user_id, type) VALUES ($1, $2, $3)', [id, req.user.id, type]);
      } catch (error) {
        await unlink(path).catch(console.error);
        throw error;
      }
      res.status(201).json({ id, type });
    });

  app.get('/api/media/:id', authorize, async (req, res) => {
    const id = req.params.id;
    requireThat(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(id), 'Файл не найден.', 404);
    const result = await db.query('SELECT user_id, type FROM media WHERE id = $1', [id]);
    const file = result.rows[0];
    requireThat(file, 'Файл не найден.', 404);
    if (file.user_id !== req.user.id) {
      const code = req.query.room;
      requireThat(typeof code === 'string' && /^[A-HJ-NP-Z2-9]{6}$/u.test(code), 'Файл недоступен.', 403);
      const view = await rooms.snapshot(code, req.user.id);
      requireThat(view.current?.media?.id === id || view.final?.question?.media?.id === id, 'Файл недоступен.', 403);
    }
    res.set({ 'Content-Type': file.type, 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(resolve(folder, id), { cacheControl: false });
  });
}

export async function authorizeQuizMedia(db, quiz, userId) {
  const questions = [...quiz.rounds.flatMap(round => round.topics.flatMap(topic => topic.questions)),
    ...(quiz.finalTopics ?? [])];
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
