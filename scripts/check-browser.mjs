import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { makeApp } from '../server/index.js';

const app = await makeApp({ dataDir: 'memory://', dist: process.env.QUIZ_TEST_DIST ?? 'dist' });
let browser;
try {
  app.http.listen(0, '127.0.0.1');
  await once(app.http, 'listening');
  const origin = 'http://127.0.0.1:' + app.http.address().port;
  browser = await chromium.launch({ executablePath: process.env.QUIZ_BROWSER_EXECUTABLE || undefined });
  const people = [];
  for (const [index, name] of ['Ведущий', 'Игрок Анна', 'Игрок Борис'].entries()) {
    const context = await browser.newContext(index === 2 ? { viewport: { width: 360, height: 800 } } : {});
    const page = await context.newPage();
    people.push({ context, page });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Создать аккаунт' }).click();
    await page.getByLabel('Имя', { exact: true }).fill(name);
    await page.getByLabel('Логин', { exact: true }).fill('browser-' + index);
    await page.getByLabel('Пароль', { exact: true }).fill('test-password-123');
    await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
    await page.getByRole('heading', { name: 'Привет, ' + name }).waitFor();
  }
  const [{ page: host }, { page: one }, { page: two, context: mobile }] = people;
  const manifest = await (await host.request.get(origin + '/manifest.webmanifest')).json();
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) assert.equal((await host.request.get(origin + icon.src)).status(), 200);
  await host.evaluate(async () => { await navigator.serviceWorker.ready; });
  assert.equal(await two.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  await host.getByRole('button', { name: 'Добавить демо-квиз' }).click();
  const [download] = await Promise.all([
    host.waitForEvent('download'),
    host.getByRole('button', { name: 'Скачать квиз', exact: true }).click(),
  ]);
  assert.match(download.suggestedFilename(), /\.quiz\.json$/u);
  const [picker] = await Promise.all([
    one.waitForEvent('filechooser'),
    one.getByRole('button', { name: 'Загрузить из файла' }).click(),
  ]);
  await picker.setFiles(await download.path());
  await one.getByText('Квиз «Вечер вопросов» загружен как отдельная копия.').waitFor();
  const create = host.locator('form').filter({ has: host.getByRole('heading', { name: 'Создать лобби' }) });
  await create.getByLabel('Квиз').selectOption({ label: 'Вечер вопросов' });
  await create.getByLabel('Пароль комнаты').fill('4321');
  await create.getByRole('button', { name: 'Создать лобби' }).click();
  const invite = await host.getByLabel('Ссылка на комнату').inputValue();
  for (const player of [one, two]) {
    await player.goto(invite);
    await player.getByLabel('Пароль комнаты').fill('4321');
    await player.getByRole('button', { name: 'Войти в лобби' }).click();
    await player.getByRole('heading', { name: 'Участники' }).waitFor();
  }
  await host.getByRole('button', { name: 'Начать партию' }).click();
  for (const [points, player] of [[100, one], [200, two]]) {
    await host.getByRole('button', { name: `Космос, ${points} баллов` }).click();
    const answer = player.getByRole('button', { name: 'Ответить', exact: true });
    await player.getByRole('timer').waitFor();
    assert.equal(await answer.isDisabled(), true);
    await player.locator('.answer-signal').getByText('Можно отвечать', { exact: true }).waitFor();
    if (points === 100) {
      const question = await one.locator('.question-card h2').innerText();
      const retrying = two.getByRole('button', { name: 'Ответить', exact: true });
      await retrying.click();
      await host.getByRole('button', { name: 'Неверно', exact: true }).click();
      await two.getByText('Вы пропустили вопрос или уже отвечали.').waitFor();
      assert.equal(await retrying.isDisabled(), true);
      assert.equal(await one.locator('.question-card h2').innerText(), question);
      await one.locator('.answer-signal').getByText('Можно отвечать', { exact: true }).waitFor();
    }
    await answer.click();
    await host.getByRole('button', { name: 'Верно', exact: true }).click();
    await host.getByRole('button', { name: 'К игровому полю' }).click();
  }
  for (const topic of ['Культура', 'Наука']) {
    for (const points of [100, 200]) {
      await host.getByRole('button', { name: `${topic}, ${points} баллов` }).click();
      await host.getByRole('button', { name: 'Пропустить вопрос' }).click();
    }
  }
  await host.getByRole('button', { name: 'Завершить раунды' }).click();
  await host.getByRole('button', { name: 'Начать финал' }).click();
  await one.getByRole('button', { name: 'География' }).click();
  await two.getByRole('button', { name: 'Литература' }).click();
  await host.getByRole('button', { name: 'География' }).click();
  await one.getByLabel('Ставка от 1 до 100').fill('100');
  await one.getByRole('button', { name: 'Подтвердить ставку' }).click();
  await two.getByLabel('Ставка от 1 до 100').fill('1');
  await two.getByRole('button', { name: 'Подтвердить ставку' }).click();
  await host.getByRole('button', { name: 'Показать вопрос' }).click();
  await one.getByLabel('Твой ответ').waitFor();
  const finalSeconds = Number.parseInt(await one.getByLabel('Оставшееся время').innerText(), 10);
  assert.ok(finalSeconds >= 28 && finalSeconds <= 30);
  assert.equal(await one.getByText('Рейкьявик', { exact: true }).count(), 0);
  await one.getByLabel('Твой ответ').fill('Рейкьявик');
  await one.getByRole('button', { name: 'Отправить ответ' }).click();
  await two.getByLabel('Твой ответ').fill('Лондон');
  await two.getByRole('button', { name: 'Отправить ответ' }).click();
  await host.getByRole('checkbox', { name: 'Игрок Анна: Рейкьявик' }).check();
  await host.getByRole('button', { name: 'Подтвердить оценку' }).click();
  for (const page of [host, one, two]) {
    await page.getByRole('heading', { name: 'Победитель', exact: true }).waitFor();
    await page.getByText('Итоговые баллы всех игроков — на табло.').waitFor();
    assert.match(await page.getByRole('heading', { name: 'Победитель' }).locator('..').innerText(), /Игрок Анна.*200/u);
  }
  await mobile.setOffline(true);
  await two.reload();
  await two.getByRole('heading', { name: 'Нет подключения к квизу' }).waitFor();
  console.log('Партия до победителя, три браузерных сессии, экран 360 px, манифест и страница без сети — OK');
} finally {
  await browser?.close();
  await app.close();
}
