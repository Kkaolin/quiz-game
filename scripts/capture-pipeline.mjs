import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const [successPath, failurePath, output] = process.argv.slice(2);
assert(successPath && failurePath && output,
  'Использование: node scripts/capture-pipeline.mjs <run.json> <run.json с ошибкой> <каталог>');
const reports = await Promise.all([successPath, failurePath].map(async path => JSON.parse(await readFile(path, 'utf8'))));
const [success, failure] = reports;
assert(success.steps.every(step => step.status === 'Успех') && success.active === success.version);
assert.deepEqual(failure.steps.map(step => step.status), ['Успех', 'Успех', 'Ошибка', 'Пропущен']);
assert(failure.simulateFailure && failure.steps[2].log.includes('Заголовок страницы Staging'));
assert.equal(failure.active, success.version);
assert.equal(failure.active, failure.previous);

const escape = value => String(value ?? 'нет').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function document(run) {
  const rows = run.steps.map(({ name, status, durationMs }, i) => `<tr>
    <td>${i + 1}</td><td>${escape(name)}</td><td class="s${i + 1}">${escape(status)}</td>
    <td>${durationMs === null ? '—' : (durationMs / 1000).toFixed(2) + ' с'}</td></tr>`).join('');
  const detail = run.simulateFailure
    ? 'E2E остановлен: контрольная проверка заголовка страницы Staging получила Quizorix вместо заданного тестового значения. Production не запускался, активная версия сохранилась.'
    : 'Сборка, unit-тесты и браузерный сценарий прошли. Проверка доступности Production подтвердила запуск приложения и подключение к базе. Выпуск опубликован локально.';
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Quizorix Local CI</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f4f4f7;color:#201a21;font:20px "Segoe UI",sans-serif}main{max-width:1020px;margin:42px auto;padding:36px 44px;background:white;border-top:6px solid #a91654;border-radius:12px}
    h1{font-size:38px;margin:0 0 12px}p{line-height:1.45}table{width:100%;border-collapse:collapse;text-align:left;margin:28px 0}
    td,th{padding:14px;border-bottom:1px solid #dcd7dc}td:nth-child(3){font-weight:700;color:#276b45}
    .failed .s3{color:#a62339}.failed .s4{color:#555}code{font-size:17px}
  </style><main class="${run.simulateFailure ? 'failed' : ''}"><h1>${escape(run.tool)}</h1>
    <p>Локальный прогон <code>${escape(run.version)}</code></p>
    <table><thead><tr><th>Шаг</th><th>Действие</th><th>Результат</th><th>Время</th></tr></thead><tbody>${rows}</tbody></table>
    <p>${detail}</p><p>Production до прогона <code>${escape(run.previous)}</code><br>
    Production после прогона <code>${escape(run.active)}</code></p></main></html>`;
}

await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.QUIZ_BROWSER_EXECUTABLE || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 780 }, deviceScaleFactor: 1.5 });
  for (const [report, filename] of [[success, 'pipeline-success.png'], [failure, 'pipeline-stopped.png']]) {
    await page.setContent(document(report));
    await page.screenshot({ path: join(output, filename), fullPage: true });
  }
} finally {
  await browser.close();
}
