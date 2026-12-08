import { randomUUID } from 'node:crypto';
import express from 'express';
import { requireThat } from './game.js';
import { MAX_MEDIA_BYTES, mediaBytes, mediaFolder, quizQuestions, validMedia } from './media.js';
import { validateQuiz } from './quizzes.js';

const format = 'quiz-game';
const version = 1;
const packageType = 'application/vnd.quiz-game+json';
const maxAttachmentBytes = 20 * 1024 * 1024;
const maxBase64Length = Math.ceil(MAX_MEDIA_BYTES / 3) * 4;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

function referencedMedia(questions) {
  return new Set(questions.filter(question => question.media).map(question => question.media.id));
}

function checkTotal(total) {
  requireThat(total <= maxAttachmentBytes, 'Вложения в одном файле квиза должны занимать до 20 МБ.', 413);
}

export function attachQuizPackages(app, { db, authorize, admit, mediaDirectory }) {
  const folder = mediaFolder(mediaDirectory);

  app.get('/api/quizzes/:id/export', authorize, async (req, res) => {
    admit(`quiz-export:${req.user.id}`, 10, 60_000);
    requireThat(uuid.test(req.params.id), 'Квиз не найден.', 404);
    const result = await db.query('SELECT content FROM quizzes WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.id]);
    const quiz = result.rows[0]?.content;
    requireThat(quiz, 'Квиз не найден.', 404);
    const assets = [];
    let total = 0;
    for (const id of referencedMedia(quizQuestions(quiz))) {
      const { rows } = await db.query('SELECT id, type, data FROM media WHERE id = $1 AND user_id = $2',
        [id, req.user.id]);
      requireThat(rows[0], 'Вопрос содержит недоступное вложение.', 404);
      const data = await mediaBytes(rows[0], folder);
      total += data.length;
      checkTotal(total);
      assets.push({ id, type: rows[0].type, data: data.toString('base64') });
    }
    res.set('Cache-Control', 'private, no-store');
    res.attachment(`quiz-${req.params.id}.quiz.json`).json({ format, version, quiz, assets });
  });

  app.post('/api/quizzes/import', authorize, (req, _res, next) => {
    admit(`quiz-import:${req.user.id}`, 5, 60_000);
    next();
  }, express.json({ type: packageType, limit: '32mb', inflate: false }),
    async (req, res) => {
      const pack = req.body;
      requireThat(pack?.format === format && pack.version === version && Array.isArray(pack.assets),
        'Выберите файл .quiz.json, скачанный из редактора квизов.');
      const quiz = validateQuiz(pack.quiz);
      const questions = quizQuestions(quiz);
      const references = referencedMedia(questions);
      requireThat(pack.assets.length === references.size, 'Вложения в файле квиза не совпадают с вопросами.');

      const assets = new Map();
      let total = 0;
      for (const asset of pack.assets) {
        requireThat(references.has(asset?.id) && !assets.has(asset.id) &&
          typeof asset.data === 'string' && asset.data.length <= maxBase64Length,
        'Некорректное вложение в файле квиза.');
        const data = Buffer.from(asset.data, 'base64');
        requireThat(validMedia(asset.type, data) && data.toString('base64') === asset.data,
          'Некорректное вложение в файле квиза.');
        total += data.length;
        checkTotal(total);
        assets.set(asset.id, { id: randomUUID(), type: asset.type, data: asset.data });
      }

      for (const question of questions) {
        if (question.media) {
          const asset = assets.get(question.media.id);
          question.media = { id: asset.id, type: asset.type };
        }
      }

      const id = randomUUID();
      // The CTE and the new quiz are committed together, including on PGlite.
      await db.query(
        `WITH imported_assets AS (
           INSERT INTO media (id, user_id, type, data)
           SELECT asset.id, $2, asset.type, decode(asset.data, 'base64')
           FROM jsonb_to_recordset($4::jsonb) AS asset(id uuid, type text, data text)
           RETURNING id
         )
         INSERT INTO quizzes (id, user_id, revision, content) VALUES ($1, $2, 1, $3)`,
        [id, req.user.id, JSON.stringify(quiz), JSON.stringify([...assets.values()])],
      );
      res.status(201).json({ id, revision: 1, ...quiz });
    });
}
