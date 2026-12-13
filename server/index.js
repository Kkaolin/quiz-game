import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compare, hash } from 'bcryptjs';
import express from 'express';
import { Server } from 'socket.io';
import { connectDatabase } from './database.js';
import { GameError, requireThat } from './game.js';
import { boundedText, validateQuiz } from './quizzes.js';
import { createRooms, validateCode } from './rooms.js';
import { attachMedia, authorizeQuizMedia } from './media.js';
import { attachQuizPackages } from './quiz-package.js';

const SESSION_AGE = 7 * 24 * 60 * 60 * 1000;
const SESSION_CLEANUP_INTERVAL = 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const cookieName = 'quiz_session';
const digest = value => createHash('sha256').update(value).digest('hex');
const publicUser = ({ id, name }) => ({ id, name });

function tokenFrom(headers) {
  const match = /(?:^|;\s*)quiz_session=([\da-f]{64})(?:;|$)/u.exec(headers.cookie ?? '');
  return match && digest(match[1]);
}

function sameOrigin(headers) {
  if (!headers.origin) return true;
  try {
    const origin = new URL(headers.origin);
    return ['http:', 'https:'].includes(origin.protocol) && origin.host === headers.host;
  } catch {
    return false;
  }
}

function password(value, min) {
  requireThat(typeof value === 'string' && value.length >= min && value.length <= (min === 4 ? 20 : 64)
    && Buffer.byteLength(value, 'utf8') <= 72,
  min === 4 ? 'Пароль комнаты должен содержать 4–20 символов.' :
    'Пароль аккаунта должен содержать 8–64 символа и занимать до 72 байт.');
  return value;
}

function rateLimits() {
  const limits = new Map();
  return (key, max, interval) => {
    const now = Date.now();
    if (limits.size > 1024) {
      for (const [id, value] of limits) if (value.until <= now) limits.delete(id);
    }
    let value = limits.get(key);
    if (!value || value.until <= now) {
      value = { count: 0, until: now + interval };
      limits.set(key, value);
    }
    value.count += 1;
    requireThat(value.count <= max, 'Слишком много попыток. Попробуйте чуть позже.', 429);
  };
}

export async function makeApp(options = {}) {
  const db = await connectDatabase(options);
  const rooms = createRooms(db);
  await rooms.interruptActiveGames();

  const app = express();
  const http = createServer(app);
  const io = new Server(http, {
    maxHttpBufferSize: 16_384,
    allowRequest: (req, callback) => callback(null, sameOrigin(req.headers)),
  });
  const cookie = { httpOnly: true, secure: options.secureCookies ?? false, sameSite: 'lax', path: '/' };
  const admit = rateLimits();
  const commandRate = rateLimits();
  const missingHash = await hash('not-a-real-account-password', 10);
  const cleanupSessions = () => db.query('DELETE FROM sessions WHERE expires_at <= now()');
  await cleanupSessions();
  let cleanup;
  const cleanupTimer = setInterval(() => {
    if (cleanup) return;
    cleanup = cleanupSessions().catch(error => console.error('Session cleanup failed:', error.message))
      .finally(() => { cleanup = undefined; });
  }, options.sessionCleanupInterval ?? SESSION_CLEANUP_INTERVAL);
  cleanupTimer.unref();

  function admitAuth(req, login) {
    admit('auth:all', 240, 60_000);
    if (!options.behindProxy) admit(`auth:ip:${req.ip}`, 15, 60_000);
    admit(`auth:login:${login}`, 15, 60_000);
  }

  async function findSession(tokenHash) {
    if (!tokenHash) return null;
    const result = await db.query(
      'SELECT users.id, users.name, sessions.expires_at FROM sessions JOIN users ON users.id = user_id ' +
      'WHERE token_hash = $1 AND expires_at > now()', [tokenHash],
    );
    return result.rows[0] ?? null;
  }

  async function authorize(req, _res, next) {
    req.sessionToken = tokenFrom(req.headers);
    req.user = await findSession(req.sessionToken);
    requireThat(req.user, 'Сначала войдите в аккаунт.', 401);
    next();
  }

  async function createSession(res, user) {
    const token = randomBytes(32).toString('hex');
    await db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [digest(token), user.id, new Date(Date.now() + SESSION_AGE).toISOString()]);
    res.cookie(cookieName, token, { ...cookie, maxAge: SESSION_AGE });
    res.json(publicUser(user));
  }

  app.disable('x-powered-by');
  app.use('/api', express.json({ limit: '2mb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method)) {
      requireThat(sameOrigin(req.headers), 'Запрос получен с другого сайта.', 403);
    }
    next();
  });
  app.get('/api/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ ok: true });
    } catch (error) {
      console.error('Database health check failed:', error.message);
      res.status(503).json({ ok: false });
    }
  });
  app.post('/api/auth/register', async (req, res) => {
    const name = boundedText(req.body?.name, 2, 20, 'Имя');
    const login = boundedText(req.body?.login, 3, 32, 'Логин').toLowerCase();
    admitAuth(req, login);
    requireThat(/^[\p{L}\p{N}_.-]+$/u.test(login), 'Логин может содержать буквы, цифры и знаки . _ -');
    const passwordHash = await hash(password(req.body?.password, 8), 10);
    const user = { id: randomUUID(), name };
    const result = await db.query(
      'INSERT INTO users (id, name, login, password_hash) VALUES ($1, $2, $3, $4) ' +
      'ON CONFLICT (login) DO NOTHING RETURNING id', [user.id, name, login, passwordHash],
    );
    requireThat(result.rows.length === 1, 'Такой логин уже занят.', 409);
    await createSession(res, user);
  });
  app.post('/api/auth/login', async (req, res) => {
    const login = boundedText(req.body?.login, 3, 32, 'Логин').toLowerCase();
    admitAuth(req, login);
    const plain = password(req.body?.password, 8);
    const result = await db.query('SELECT id, name, password_hash FROM users WHERE login = $1', [login]);
    const user = result.rows[0];
    const valid = await compare(plain, user?.password_hash ?? missingHash);
    requireThat(valid && user, 'Неверный логин или пароль.', 401);
    await createSession(res, user);
  });
  app.post('/api/auth/logout', async (req, res) => {
    const token = tokenFrom(req.headers);
    if (token) {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [token]);
      for (const socket of io.sockets.sockets.values()) {
        if (socket.data.sessionToken === token) socket.disconnect(true);
      }
    }
    res.clearCookie(cookieName, cookie).status(204).end();
  });
  app.get('/api/me', authorize, (req, res) => res.json(publicUser(req.user)));

  app.get('/api/quizzes', authorize, async (req, res) => {
    const result = await db.query(
      "SELECT id, revision, content->>'title' AS title FROM quizzes WHERE user_id = $1 ORDER BY updated_at DESC",
      [req.user.id],
    );
    res.json(result.rows);
  });
  app.get('/api/quizzes/:id', authorize, async (req, res) => {
    requireThat(uuid.test(req.params.id), 'Квиз не найден.', 404);
    const result = await db.query('SELECT id, revision, content FROM quizzes WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.id]);
    const quiz = result.rows[0];
    requireThat(quiz, 'Квиз не найден.', 404);
    res.json({ id: quiz.id, revision: quiz.revision, ...quiz.content });
  });
  app.post('/api/quizzes', authorize, async (req, res) => {
    const content = validateQuiz(req.body);
    await authorizeQuizMedia(db, content, req.user.id);
    const id = randomUUID();
    await db.query('INSERT INTO quizzes (id, user_id, revision, content) VALUES ($1, $2, 1, $3)',
      [id, req.user.id, JSON.stringify(content)]);
    res.status(201).json({ id, revision: 1, ...content });
  });
  app.put('/api/quizzes/:id', authorize, async (req, res) => {
    requireThat(uuid.test(req.params.id), 'Квиз не найден.', 404);
    requireThat(Number.isSafeInteger(req.body?.revision), 'Обновите редактор перед сохранением.');
    const content = validateQuiz(req.body);
    await authorizeQuizMedia(db, content, req.user.id);
    const result = await db.query(
      'UPDATE quizzes SET content = $1, revision = revision + 1, updated_at = now() ' +
      'WHERE id = $2 AND user_id = $3 AND revision = $4 RETURNING id, revision',
      [JSON.stringify(content), req.params.id, req.user.id, req.body.revision],
    );
    requireThat(result.rows[0], 'Квиз изменился или недоступен. Откройте свежую версию.', 409);
    res.json({ ...result.rows[0], ...content });
  });
  app.delete('/api/quizzes/:id', authorize, async (req, res) => {
    requireThat(uuid.test(req.params.id), 'Квиз не найден.', 404);
    const result = await db.query('DELETE FROM quizzes WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, req.user.id]);
    requireThat(result.rows.length === 1, 'Квиз не найден.', 404);
    res.status(204).end();
  });

  app.post('/api/rooms', authorize, async (req, res) => {
    admit(`create:${req.user.id}`, 12, 60_000);
    requireThat(typeof req.body?.quizId === 'string' && uuid.test(req.body.quizId), 'Выберите сохранённый квиз.');
    const result = await db.query('SELECT content FROM quizzes WHERE id = $1 AND user_id = $2',
      [req.body.quizId, req.user.id]);
    requireThat(result.rows[0], 'Сохранённый квиз не найден.', 404);
    const code = await rooms.create(publicUser(req.user), result.rows[0].content, password(req.body.password, 4));
    res.status(201).json({ code });
  });
  app.post('/api/rooms/:code/join', authorize, async (req, res) => {
    admit(`join:user:${req.user.id}`, 30, 60_000);
    if (!options.behindProxy) admit(`join:ip:${req.ip}`, 30, 60_000);
    const code = validateCode(req.params.code);
    await rooms.join(code, publicUser(req.user), password(req.body?.password, 4));
    res.json({ code });
  });
  app.get('/api/rooms/:code', authorize, async (req, res) => {
    res.json(await rooms.snapshot(validateCode(req.params.code), req.user.id));
  });
  app.patch('/api/rooms/:code/password', authorize, async (req, res) => {
    admit(`room-password:${req.user.id}`, 10, 60_000);
    await rooms.changePassword(validateCode(req.params.code), req.user.id, password(req.body?.password, 4));
    res.status(204).end();
  });
  attachMedia(app, { db, rooms, authorize, admit, mediaDirectory: options.mediaDirectory });
  attachQuizPackages(app, { db, authorize, admit, mediaDirectory: options.mediaDirectory });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Такого запроса нет.' }));

  const dist = resolve(options.dist ?? 'dist');
  app.use(express.static(dist));
  app.get(/^\/(?:room\/[A-HJ-NP-Z2-9]{6})?$/u, (_req, res) => res.sendFile('index.html', { root: dist }));
  app.use((err, _req, res, _next) => {
    if (err instanceof GameError) return res.status(err.status).json({ error: err.message });
    if (err.status === 413) {
      res.status(413).json({ error: 'Файл превышает допустимый размер.' });
      return;
    }
    if (err.status === 400) {
      return res.status(err.status).json({ error: 'Проверьте размер и формат данных.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Не удалось обработать запрос.' });
  });

  io.use(async (socket, next) => {
    try {
      const code = validateCode(socket.handshake.auth.code);
      const token = tokenFrom(socket.handshake.headers);
      const user = await findSession(token);
      requireThat(user, 'Войдите в аккаунт, чтобы подключиться.', 401);
      await rooms.snapshot(code, user.id);
      Object.assign(socket.data, { user, code, sessionToken: token });
      next();
    } catch (error) {
      next(new Error(error instanceof GameError ? error.message : 'Не удалось подключиться к комнате.'));
    }
  });

  io.on('connection', socket => {
    const { user, code } = socket.data;
    const disconnectAtExpiry = setTimeout(() => socket.disconnect(true),
      Math.max(0, new Date(user.expires_at).getTime() - Date.now()));
    socket.once('disconnect', () => {
      clearTimeout(disconnectAtExpiry);
      rooms.detach(code, socket).catch(console.error);
    });
    const ready = rooms.attach(code, socket);
    ready.catch(error => {
      socket.emit('room:problem', error instanceof GameError ? error.message : 'Ошибка подключения.');
      socket.disconnect(true);
    });
    socket.on('room:command', (command, ack) => {
      if (typeof ack !== 'function') return;
      const receivedAt = Date.now();
      try {
        commandRate(`${code}:${user.id}`, 35, 10_000);
        requireThat(command && typeof command.id === 'string' && uuid.test(command.id) &&
          typeof command.action === 'string' && command.action.length <= 32 &&
          command.payload && typeof command.payload === 'object' && !Array.isArray(command.payload),
        'Некорректная команда.');
        requireThat(receivedAt < new Date(user.expires_at).getTime(), 'Ваша сессия истекла.', 401);
        ready.then(() => {
          requireThat(socket.connected, 'Соединение прервано.', 409);
          return rooms.command(code, user.id, command, receivedAt);
        }).then(version => ack({ ok: true, version })).catch(error => {
          if (!(error instanceof GameError)) console.error(error);
          ack({ ok: false, error: error instanceof GameError ? error.message : 'Ошибка игровой команды.' });
        });
      } catch (error) {
        ack({ ok: false, error: error.message });
      }
    });
  });

  return {
    http,
    async close() {
      clearInterval(cleanupTimer);
      await cleanup;
      await io.close();
      await rooms.close();
      await db.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const onRender = process.env.RENDER === 'true';
  if (onRender && !process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required on Render to preserve data across deployments.');
  }
  const { http, close } = await makeApp({
    databaseUrl: process.env.DATABASE_URL,
    dataDir: process.env.QUIZ_DATA_DIR,
    mediaDirectory: process.env.QUIZ_MEDIA_DIR,
    secureCookies: process.env.SECURE_COOKIES === '1',
    behindProxy: process.env.QUIZ_BEHIND_PROXY === '1' || onRender,
  });
  const port = Number(process.env.PORT ?? 5173);
  const bind = process.env.HOST ?? '127.0.0.1';
  http.listen(port, bind, () => console.log(`Квиз-игра: http://${bind}:${http.address().port}`));
  process.once('SIGINT', () => void close());
  process.once('SIGTERM', () => void close());
}
