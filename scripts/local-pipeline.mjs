import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const state = resolve(root, process.env.QUIZ_PIPELINE_DIR ?? '.data/pipeline');
const releasePath = id => join(state, 'releases', id);
const activeFile = join(state, 'production.json');

async function activeRelease() {
  try {
    return JSON.parse(await readFile(activeFile, 'utf8')).version;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function publish(version) {
  const pending = join(state, `production-${randomUUID()}.json`);
  await writeFile(pending, JSON.stringify({ version }));
  await rename(pending, activeFile);
}

async function checkHealth(origin) {
  const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(5000) });
  if (!response.ok || !(await response.json()).ok) throw new Error(`Проверка базы: HTTP ${response.status}`);
}

async function start(version, directory, port = 0) {
  const release = releasePath(version);
  const { makeApp } = await import(pathToFileURL(join(release, 'server/index.js')).href);
  const app = await makeApp({
    dist: join(release, 'dist'),
    dataDir: join(directory, 'pg'),
    mediaDirectory: join(directory, 'media'),
  });
  try {
    const listening = once(app.http, 'listening');
    app.http.listen(port, '127.0.0.1');
    await listening;
    const origin = `http://127.0.0.1:${app.http.address().port}`;
    await checkHealth(origin);
    return { origin, close: app.close };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function run(args, log, variables = {}) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, ...variables },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => log.push(chunk.toString()));
  child.stderr.on('data', chunk => log.push(chunk.toString()));
  const [code, signal] = await once(child, 'close');
  if (code !== 0) throw new Error(`${args[0]} завершился: ${signal ?? code}`);
}

async function serve(port = 5173) {
  const version = await activeRelease();
  if (!version) throw new Error('Сначала выполните pnpm pipeline.');
  const production = await start(version, join(state, 'production'), port);
  console.log(`Production ${version}: ${production.origin}`);
  const period = Math.max(1000, Number(process.env.QUIZ_HEALTH_INTERVAL_MS) || 30_000);
  let stopped = false;
  let timer;
  async function monitor() {
    let status = 'OK';
    try {
      await checkHealth(production.origin);
    } catch (error) {
      status = `ERROR: ${error.message}`;
      console.error(status);
    }
    try {
      await appendFile(join(state, 'production-health.log'), `${new Date().toISOString()} ${version} ${status}\n`);
    } catch (error) {
      console.error(`Не удалось записать журнал мониторинга: ${error.message}`);
    }
    if (!stopped) timer = setTimeout(monitor, period);
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    void production.close();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await monitor();
}

async function pipeline(simulateFailure) {
  const version = new Date().toISOString().replaceAll(/[^\d]/g, '') + '-' + randomUUID().slice(0, 8);
  const release = releasePath(version);
  const reportDir = join(state, 'runs', version);
  const steps = ['Сборка и unit-тесты', 'Развёртывание Staging', 'E2E на Staging', 'Развёртывание Production']
    .map(name => ({ name, status: 'Пропущен', durationMs: null, log: '' }));
  await mkdir(reportDir, { recursive: true });
  await mkdir(release, { recursive: true });
  const previous = await activeRelease();
  let staging;
  let production;

  async function step(index, execute) {
    const result = steps[index];
    const started = Date.now();
    const entries = [];
    console.log(`[${index + 1}/4] ${result.name}`);
    try {
      await execute(entries);
      result.status = 'Успех';
    } catch (error) {
      result.status = 'Ошибка';
      entries.push(`\n${error.message}\n`);
      throw error;
    } finally {
      result.durationMs = Date.now() - started;
      result.log = entries.join('');
      await writeFile(join(reportDir, `step-${index + 1}.log`), result.log);
      console.log(result.status);
    }
  }

  try {
    await step(0, async log => {
      await run(['node_modules/vite/bin/vite.js', 'build', '--outDir', join(release, 'dist')], log);
      await run(['--test'], log);
      await cp(join(root, 'server'), join(release, 'server'), { recursive: true });
      await cp(join(root, 'package.json'), join(release, 'package.json'));
      log.push(`\nСнимок выпуска: ${version}\n`);
    });
    await step(1, async log => {
      staging = await start(version, join(state, 'staging'));
      log.push(`Staging ${version}: ${staging.origin}\nGET /api/health: 200, база доступна\n`);
    });
    await step(2, async log => {
      await run(['scripts/check-browser.mjs'], log, {
        QUIZ_E2E_URL: staging.origin,
        QUIZ_E2E_EXPECT_TITLE: simulateFailure ? 'Проверка остановки конвейера' : 'Quizorix',
      });
    });
    await step(3, async log => {
      production = await start(version, join(state, 'production'));
      log.push(`Production ${version}: ${production.origin}\nGET /api/health: 200, база доступна\n`);
      await publish(version);
      log.push(`Активная версия: ${version}\n`);
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await production?.close();
    await staging?.close();
    const active = await activeRelease();
    if (process.exitCode && active !== previous) throw new Error('При ошибке изменилась версия Production.');
    await writeFile(join(reportDir, 'run.json'), JSON.stringify({
      tool: 'Quizorix Local CI / Node.js', version, previous, active, simulateFailure, steps,
    }, null, 2));
    console.log(`Отчёт: ${join(reportDir, 'run.json')}`);
  }
}

const [action, option] = process.argv.slice(2);
if (action === 'serve') {
  await serve(option === undefined ? undefined : Number(option));
} else if (action === 'rollback' && option) {
  if (!/^\d{17}-[a-f0-9]{8}$/u.test(option)) throw new Error('Некорректный идентификатор выпуска.');
  const candidate = await start(option, join(state, 'production'));
  await candidate.close();
  await publish(option);
  console.log(`Production возвращён на ${option}`);
} else if (!action || action === '--fail-e2e') {
  await pipeline(action === '--fail-e2e');
} else {
  throw new Error('Использование: pnpm pipeline [--fail-e2e | serve [порт] | rollback <версия>]');
}
