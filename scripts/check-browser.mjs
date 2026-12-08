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
  const [quizItem] = await (await host.request.get(origin + '/api/quizzes')).json();
  const quizUrl = origin + '/api/quizzes/' + quizItem.id;
  const quiz = await (await host.request.get(quizUrl)).json();
  const tallImage = await host.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 1920;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ad1b52';
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const upload = await host.request.post(origin + '/api/media', {
    headers: { 'Content-Type': 'image/png' }, data: Buffer.from(tallImage, 'base64'),
  });
  assert.equal(upload.status(), 201);
  quiz.rounds[0].topics[0].questions[0].media = await upload.json();
  assert.equal((await host.request.put(quizUrl, { data: quiz })).status(), 200);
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
      await two.getByRole('img', { name: 'Иллюстрация к вопросу' }).evaluate(image => image.decode());
      await two.locator('.question-card h2').scrollIntoViewIfNeeded();
      await two.getByRole('timer').waitFor();
      assert.equal(await two.locator('.question-card').evaluate(card =>
        ['h2', '[role="timer"]', '.button.buzz', 'img'].every(selector => {
          const box = card.querySelector(selector).getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight;
        })), true);
      await retrying.click();
      await host.getByRole('button', { name: 'Неверно', exact: true }).click();
      await two.getByText('Ваша попытка на этот вопрос использована.').waitFor();
      await two.locator('.attempt-loss').getByText('−100 баллов.').waitFor();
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
  await one.locator('[aria-current="step"]').getByText('Голосование').waitFor();
  await one.getByRole('button', { name: 'География' }).click();
  await two.getByRole('button', { name: 'Литература' }).click();
  await host.getByRole('button', { name: 'География' }).click();
  await one.locator('[aria-current="step"]').getByText('Ставка').waitFor();
  await one.getByLabel('Ставка от 1 до 100').fill('100');
  await one.getByRole('button', { name: 'Подтвердить ставку' }).click();
  await two.getByLabel('Ставка от 1 до 100').fill('1');
  await two.getByRole('button', { name: 'Подтвердить ставку' }).click();
  await host.getByRole('button', { name: 'Показать вопрос' }).click();
  await one.getByLabel('Твой ответ').waitFor();
  await one.locator('[aria-current="step"]').getByText('Письменный ответ').waitFor();
  await one.getByText('Ответы ещё не отправили: 2.').waitFor();
  const finalSeconds = Number.parseInt(await one.getByLabel('Оставшееся время').innerText(), 10);
  assert.ok(finalSeconds >= 28 && finalSeconds <= 30);
  assert.equal(await one.getByText('Рейкьявик', { exact: true }).count(), 0);
  await one.getByLabel('Твой ответ').fill('Рейкьявик');
  await one.getByRole('button', { name: 'Отправить ответ' }).click();
  await one.getByText('Ответ принят.', { exact: true }).waitFor();
  await two.getByText('Ответы ещё не отправили: 1.').waitFor();
  assert.equal(await two.getByText('Рейкьявик', { exact: true }).count(), 0);
  await two.getByLabel('Твой ответ').fill('Лондон');
  await two.getByRole('button', { name: 'Отправить ответ' }).click();
  await host.getByRole('checkbox', { name: 'Игрок Анна: Рейкьявик' }).check();
  await host.getByRole('button', { name: 'Подтвердить оценку' }).click();
  for (const page of [host, one, two]) {
    await page.getByRole('heading', { name: 'Победитель', exact: true }).waitFor();
    await page.getByText('Итоговые баллы всех игроков — на табло.').waitFor();
    assert.match(await page.getByRole('heading', { name: 'Победитель' }).locator('..').innerText(), /Игрок Анна.*200/u);
    const results = page.locator('.final-result');
    await results.locator('.host-answer').getByText('Рейкьявик', { exact: true }).waitFor();
    assert.match(await results.getByRole('listitem').filter({ hasText: 'Игрок Анна' }).innerText(), /\+100 баллов.*Рейкьявик.*Ставка 100.*Итого 200/su);
    assert.match(await results.getByRole('listitem').filter({ hasText: 'Игрок Борис' }).innerText(), /−1 балл.*Лондон.*Ставка 1.*Итого 99/su);
  }
  await two.reload();
  await two.locator('.final-result').getByText('Лондон', { exact: true }).waitFor();
  await mobile.setOffline(true);
  await two.reload();
  await two.getByRole('heading', { name: 'Нет подключения к квизу' }).waitFor();
  console.log('Партия до победителя, три браузерных сессии, экран 360 px, манифест и страница без сети — OK');
} finally {
  await browser?.close();
  await app.close();
}
