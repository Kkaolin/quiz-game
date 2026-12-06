import { randomBytes } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import { applyCommand, expire, newMember, newRoom, projectRoom, requireThat, roomMembers, setHostOnline } from './game.js';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const codePattern = /^[A-HJ-NP-Z2-9]{6}$/u;
export const validateCode = value => {
  requireThat(typeof value === 'string' && codePattern.test(value), 'Проверьте код комнаты.');
  return value;
};

function makeCode() {
  return Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]).join('');
}

export function createRooms(db) {
  const queues = new Map();
  const sockets = new Map();
  const timers = new Map();
  let closed = false;

  function queue(code, task) {
    const previous = queues.get(code) ?? Promise.resolve();
    const pending = previous.catch(() => {}).then(task);
    queues.set(code, pending);
    return pending.finally(() => {
      if (queues.get(code) === pending) queues.delete(code);
    });
  }

  async function load(code) {
    const result = await db.query('SELECT content FROM rooms WHERE code = $1', [code]);
    requireThat(result.rows[0], 'Комната не найдена.', 404);
    return result.rows[0].content;
  }

  async function save(room) {
    const previous = room.version;
    room.version += 1;
    const result = await db.query(
      'UPDATE rooms SET content = $1, version = $2 WHERE code = $3 AND version = $4 RETURNING code',
      [JSON.stringify(room), room.version, room.code, previous],
    );
    requireThat(result.rows.length === 1, 'Состояние комнаты изменилось. Обновите страницу.', 409);
  }

  function onlineIds(code) {
    return new Set([...(sockets.get(code) ?? [])].map(socket => socket.data.user.id));
  }

  function publish(room) {
    const now = Date.now();
    const online = onlineIds(room.code);
    for (const socket of sockets.get(room.code) ?? []) {
      const id = socket.data.user.id;
      if (roomMembers(room).some(member => member.id === id)) {
        socket.emit('room:snapshot', projectRoom(room, id, online, now));
      } else {
        socket.emit('room:kicked');
        socket.disconnect(true);
      }
    }
  }

  function schedule(room) {
    clearTimeout(timers.get(room.code));
    timers.delete(room.code);
    if (closed || room.deadlineAt === null) return;
    const timer = setTimeout(() => {
      queue(room.code, async () => {
        if (closed) return;
        const fresh = await load(room.code);
        if (expire(fresh, Date.now())) {
          await save(fresh);
          publish(fresh);
        }
        schedule(fresh);
      }).catch(console.error);
    }, Math.max(0, room.deadlineAt - Date.now()));
    timers.set(room.code, timer);
  }

  function restrictedMember(room, userId) {
    requireThat(roomMembers(room).some(member => member.id === userId),
      'Сначала войдите в лобби.', 403);
  }

  return {
    async create(owner, quiz, password) {
      const passwordHash = await hash(password, 10);
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const code = makeCode();
        const room = newRoom({ code, owner, quiz, passwordHash });
        const result = await db.query(
          'INSERT INTO rooms (code, version, content) VALUES ($1, 0, $2) ON CONFLICT DO NOTHING RETURNING code',
          [code, JSON.stringify(room)],
        );
        if (result.rows.length) return code;
      }
      throw new Error('Could not allocate room code');
    },

    join(code, user, password) {
      return queue(code, async () => {
        const room = await load(code);
        const existing = room.members.find(member => member.id === user.id);
        requireThat(!existing?.ejected, 'Вы исключены из этой комнаты.', 403);
        if (existing) return code;
        requireThat(room.phase === 'lobby', 'Партия уже началась.', 409);
        requireThat(await compare(password, room.passwordHash), 'Неверный пароль комнаты.', 403);
        requireThat(roomMembers(room).length < 10, 'В комнате уже 10 участников.', 409);
        room.members.push(newMember(user));
        await save(room);
        publish(room);
        return code;
      });
    },

    changePassword(code, userId, password) {
      return queue(code, async () => {
        const room = await load(code);
        requireThat(userId === room.ownerId, 'Пароль меняет админ лобби.', 403);
        requireThat(room.phase === 'lobby', 'Пароль можно изменить только до начала партии.', 409);
        room.passwordHash = await hash(password, 10);
        await save(room);
        publish(room);
      });
    },

    async snapshot(code, userId) {
      const room = await load(code);
      restrictedMember(room, userId);
      return projectRoom(room, userId, onlineIds(code), Date.now());
    },

    attach(code, socket) {
      return queue(code, async () => {
        const room = await load(code);
        restrictedMember(room, socket.data.user.id);
        requireThat(socket.connected, 'Соединение прервано.', 409);
        const roomSockets = sockets.get(code) ?? new Set();
        roomSockets.add(socket);
        sockets.set(code, roomSockets);
        if (setHostOnline(room, onlineIds(code).has(room.hostId), Date.now())) await save(room);
        publish(room);
        schedule(room);
      });
    },

    detach(code, socket) {
      return queue(code, async () => {
        const roomSockets = sockets.get(code);
        if (!roomSockets?.delete(socket)) return;
        if (!roomSockets.size) sockets.delete(code);
        const room = await load(code);
        if (setHostOnline(room, onlineIds(code).has(room.hostId), Date.now())) await save(room);
        publish(room);
        schedule(room);
      });
    },

    command(code, userId, command, receivedAt) {
      return queue(code, async () => {
        const room = await load(code);
        restrictedMember(room, userId);
        const { id, action, payload } = command;
        if (room.receipts.some(receipt => receipt.id === id && receipt.userId === userId)) {
          return room.version;
        }
        if (expire(room, receivedAt)) {
          await save(room);
          publish(room);
          schedule(room);
        }
        applyCommand(room, userId, action, payload, receivedAt, onlineIds(code));
        room.receipts = [...room.receipts.slice(-127), { id, userId }];
        await save(room);
        publish(room);
        schedule(room);
        return room.version;
      });
    },

    async interruptActiveGames() {
      const result = await db.query(
        "SELECT content FROM rooms WHERE content->>'phase' NOT IN ('lobby', 'roundsComplete', 'finished', 'interrupted')",
      );
      for (const { content: room } of result.rows) {
        room.phase = 'interrupted';
        room.deadlineAt = null;
        room.paused = null;
        room.current = null;
        await save(room);
      }
    },

    async close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      await Promise.allSettled(queues.values());
    },
  };
}
