import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { makeApp } from '../server/index.js';

const widths = [320, 375, 390, 414, 768, 1024, 1440, 1920];
async function checkWidths(page, screen) {
  const previous = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => {
      if (document.documentElement.scrollWidth > innerWidth) return 'page';
      for (const element of document.querySelectorAll('button, input, select, textarea, .card, .question-card')) {
        const box = element.getBoundingClientRect();
        if (box.width && (box.left < -1 || box.right > innerWidth + 1)) return element.outerHTML.slice(0, 100);
      }
      return '';
    });
    assert.equal(overflow, '', `${screen}, ${width}px`);
  }
  await page.setViewportSize(previous);
}

const externalOrigin = process.env.QUIZ_E2E_URL;
const app = externalOrigin ? null : await makeApp({
  dataDir: 'memory://', dist: process.env.QUIZ_TEST_DIST ?? 'dist',
});
const loginPrefix = externalOrigin ? `browser-${randomBytes(4).toString('hex')}` : 'browser';
let browser;
try {
  if (app) {
    app.http.listen(0, '127.0.0.1');
    await once(app.http, 'listening');
  }
  const origin = externalOrigin ? new URL(externalOrigin).origin : 'http://127.0.0.1:' + app.http.address().port;
  browser = await chromium.launch({ executablePath: process.env.QUIZ_BROWSER_EXECUTABLE || undefined });
  const people = [];
  for (const [index, name] of ['Ведущий', 'Игрок Анна', 'Игрок Борис'].entries()) {
    const context = await browser.newContext(index === 2 ? { viewport: { width: 360, height: 800 } } : {});
    const page = await context.newPage();
    people.push({ context, page });
    await page.goto(origin);
    if (process.env.QUIZ_E2E_EXPECT_TITLE) {
      assert.equal(await page.title(), process.env.QUIZ_E2E_EXPECT_TITLE, 'Заголовок страницы Staging');
    }
    await page.getByRole('button', { name: 'Войти', exact: true }).waitFor();
    if (index === 2) {
      await checkWidths(page, 'Вход');
      await page.getByRole('button', { name: 'Войти', exact: true }).click();
      await page.getByRole('alert').getByText(/Введите логин/u).waitFor();
      assert.equal(await page.getByLabel('Пароль', { exact: true }).getAttribute('autocomplete'), 'current-password');
      await page.getByRole('button', { name: 'Показать пароль' }).focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.getByLabel('Пароль', { exact: true }).getAttribute('type'), 'text');
      await page.getByRole('button', { name: 'Скрыть пароль' }).click();
    }
    await page.getByRole('button', { name: 'Создать аккаунт' }).click();
    await page.getByLabel('Имя', { exact: true }).fill(name);
    await page.getByLabel('Логин', { exact: true }).fill(loginPrefix + '-' + index);
    await page.getByLabel('Пароль', { exact: true }).fill('test-password-123');
    if (index === 2) {
      await checkWidths(page, 'Регистрация');
      await page.setViewportSize({ width: 375, height: 420 });
      await page.getByLabel('Пароль', { exact: true }).focus();
      await page.getByRole('button', { name: 'Зарегистрироваться' }).scrollIntoViewIfNeeded();
      assert.ok(await page.getByRole('button', { name: 'Зарегистрироваться' }).boundingBox());
      await page.setViewportSize({ width: 360, height: 800 });
    }
    await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
    await page.getByRole('heading', { name: 'Привет, ' + name }).waitFor();
  }
  const [{ page: host }, { page: one }, { page: two, context: mobile }] = people;
  await two.getByRole('button', { name: 'Выйти' }).click();
  await two.getByLabel('Логин', { exact: true }).fill(loginPrefix + '-2');
  await two.getByLabel('Пароль', { exact: true }).fill('wrong-password');
  await two.getByRole('button', { name: 'Войти', exact: true }).click();
  await two.getByRole('alert').getByText('Неверный логин или пароль.').waitFor();
  await two.getByLabel('Пароль', { exact: true }).fill('test-password-123');
  await two.route('**/api/auth/login', async route => {
    await new Promise(resolve => setTimeout(resolve, 450));
    await route.continue();
  }, { times: 1 });
  await two.getByRole('button', { name: 'Войти', exact: true }).click();
  assert.equal(await two.getByRole('button', { name: 'Входим…' }).isDisabled(), true);
  await two.getByRole('heading', { name: 'Привет, Игрок Борис' }).waitFor();
  const manifest = await (await host.request.get(origin + '/manifest.webmanifest')).json();
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) assert.equal((await host.request.get(origin + icon.src)).status(), 200);
  await host.evaluate(async () => { await navigator.serviceWorker.ready; });
  assert.equal(await two.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  await checkWidths(two, 'Создание игры');
  await two.getByRole('button', { name: 'Присоединиться к игре' }).click();
  await checkWidths(two, 'Вход по коду');
  assert.equal(await two.getByLabel('Код комнаты').inputValue(), '');
  assert.equal(await two.getByLabel('Пароль комнаты').inputValue(), '');
  await host.getByRole('button', { name: 'Мои квизы', exact: true }).click();
  await one.getByRole('button', { name: 'Мои квизы', exact: true }).click();
  await checkWidths(host, 'Мои квизы');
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
  await host.getByRole('button', { name: 'Новый квиз' }).click();
  await checkWidths(host, 'Редактор');
  const editor = host.locator('.editor');
  await editor.getByLabel('Название квиза').fill('Проверочный квиз');
  await editor.getByLabel('Тема 1', { exact: true }).fill('Космос');
  await editor.getByLabel('Вопрос 1', { exact: true }).fill('Спутник Земли?');
  await editor.getByLabel('Правильный ответ', { exact: true }).fill('Луна');
  await editor.getByLabel('Название темы 1').fill('Финал');
  await editor.getByLabel('Финальный вопрос').fill('Столица Исландии?');
  await editor.getByLabel('Правильный ответ в финале').fill('Рейкьявик');
  await editor.getByRole('button', { name: 'Сохранить квиз' }).click();
  const createdQuiz = host.locator('.quiz-list li').filter({ hasText: 'Проверочный квиз' });
  await createdQuiz.getByRole('button', { name: 'Редактировать' }).click();
  await editor.getByLabel('Название квиза').fill('Проверочный квиз изменён');
  await editor.getByRole('button', { name: 'Сохранить квиз' }).click();
  await host.getByText('Проверочный квиз изменён', { exact: true }).waitFor();
  host.once('dialog', dialog => dialog.dismiss());
  await createdQuiz.getByRole('button', { name: 'Удалить квиз' }).click();
  await host.getByText('Проверочный квиз изменён', { exact: true }).waitFor();
  host.once('dialog', dialog => dialog.accept());
  await createdQuiz.getByRole('button', { name: 'Удалить квиз' }).click();
  await host.getByText('Квиз удалён.').waitFor();
  assert.equal(await createdQuiz.count(), 0);
  await host.getByRole('button', { name: 'Создать игру', exact: true }).click();
  const create = host.locator('form').filter({ has: host.getByRole('heading', { name: 'Создать лобби' }) });
  await create.getByLabel('Квиз').selectOption({ label: 'Вечер вопросов' });
  await create.getByLabel('Пароль комнаты').fill('4321');
  await create.getByRole('button', { name: 'Создать лобби' }).click();
  const invite = await host.getByLabel('Ссылка на комнату').inputValue();
  const code = await host.getByLabel('Код комнаты').inputValue();
  await checkWidths(host, 'Лобби ведущего');
  await host.getByText('Ожидание ещё двух игроков.').waitFor();
  await host.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await host.getByRole('button', { name: 'Скопировать код' }).click();
  await host.getByText('Код скопирован.').waitFor();
  assert.equal(await host.evaluate(() => navigator.clipboard.readText()), code);
  await host.getByRole('button', { name: 'Скопировать ссылку' }).click();
  await host.getByText('Ссылка скопирована.').waitFor();
  assert.equal(await host.evaluate(() => navigator.clipboard.readText()), invite);
  await host.getByText('Сменить пароль лобби', { exact: true }).click();
  await host.getByLabel('Новый пароль лобби').fill('4322');
  await host.getByRole('button', { name: 'Сохранить пароль' }).click();
  await host.getByText('Пароль лобби изменён.').waitFor();
  await one.goto(invite);
  await checkWidths(one, 'Вход по приглашению');
  await one.getByLabel('Пароль комнаты').fill('4322');
  await one.getByRole('button', { name: 'Войти в лобби' }).click();
  await one.getByRole('heading', { name: 'Участники' }).waitFor();
  await host.getByText('Ожидание ещё одного игрока.').waitFor();
  await two.getByLabel('Код комнаты').fill(code.toLowerCase());
  await two.getByLabel('Пароль комнаты').fill('4322');
  await two.getByRole('button', { name: 'Войти в лобби' }).click();
  await two.getByRole('heading', { name: 'Участники' }).waitFor();
  await host.getByRole('button', { name: 'Начать партию' }).click();
  await host.getByRole('heading', { name: 'Выберите вопрос' }).waitFor();
  await checkWidths(host, 'Игровое поле');
  for (const [points, player] of [[100, one], [200, two]]) {
    await host.getByRole('button', { name: `Космос, ${points} баллов` }).click();
    const answer = player.getByRole('button', { name: 'Ответить', exact: true });
    await player.getByRole('timer').waitFor();
    assert.equal(await answer.isDisabled(), true);
    await player.locator('.answer-signal').getByText('Можно отвечать', { exact: true }).waitFor();
    if (points === 100) {
      await checkWidths(two, 'Вопрос с медиа');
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
  await checkWidths(one, 'Голосование');
  await one.getByRole('button', { name: 'География' }).click();
  await two.getByRole('button', { name: 'Литература' }).click();
  await host.getByRole('button', { name: 'География' }).click();
  await one.locator('[aria-current="step"]').getByText('Ставка').waitFor();
  await checkWidths(one, 'Ставка');
  await one.getByRole('button', { name: 'Олл-ин', exact: true }).click();
  assert.equal(await one.getByLabel('Ставка от 1 до 100').inputValue(), '100');
  await one.getByRole('button', { name: 'Подтвердить ставку' }).click();
  await two.getByRole('button', { name: 'Половина', exact: true }).click();
  assert.equal(await two.getByLabel('Ставка от 1 до 100').inputValue(), '50');
  await two.getByLabel('Ставка от 1 до 100').fill('1');
  await two.getByRole('button', { name: 'Подтвердить ставку' }).click();
  await host.getByRole('button', { name: 'Показать вопрос' }).click();
  await one.getByLabel('Твой ответ').waitFor();
  await checkWidths(one, 'Письменный ответ');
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
    assert.match(await page.locator('.victory-winners').innerText(), /Игрок Анна.*200/su);
    await page.locator('.victory-trophy').waitFor();
    const results = page.locator('.final-result');
    await results.locator('.host-answer').getByText('Рейкьявик', { exact: true }).waitFor();
    assert.match(await results.getByRole('listitem').filter({ hasText: 'Игрок Анна' }).innerText(), /\+100 баллов.*Рейкьявик.*Ставка 100.*Итого 200/su);
    assert.match(await results.getByRole('listitem').filter({ hasText: 'Игрок Борис' }).innerText(), /−1 балл.*Лондон.*Ставка 1.*Итого 99/su);
  }
  await two.reload();
  await two.locator('.final-result').getByText('Лондон', { exact: true }).waitFor();
  await checkWidths(two, 'Итоги');
  await host.getByRole('button', { name: 'Главное меню' }).click();
  await create.getByLabel('Квиз').selectOption({ label: 'Вечер вопросов' });
  await create.getByLabel('Пароль комнаты').fill('4321');
  await create.getByRole('button', { name: 'Создать лобби' }).click();
  const specialInvite = await host.getByLabel('Ссылка на комнату').inputValue();
  for (const player of [one, two]) {
    await player.goto(specialInvite);
    await player.getByLabel('Пароль комнаты').fill('4321');
    await player.getByRole('button', { name: 'Войти в лобби' }).click();
    await player.getByRole('heading', { name: 'Участники' }).waitFor();
  }
  await host.getByRole('button', { name: 'Начать партию' }).click();
  for (const topic of ['Космос', 'Культура', 'Наука']) {
    for (const points of [100, 200]) {
      await host.getByRole('button', { name: `${topic}, ${points} баллов` }).click();
      await host.getByRole('button', { name: 'Пропустить вопрос' }).click();
    }
  }
  await host.getByRole('button', { name: 'Завершить раунды' }).click();
  await host.getByRole('button', { name: 'Начать финал' }).click();
  await two.getByRole('heading', { name: 'Правила особого финала' }).waitFor();
  await checkWidths(host, 'Особый финал');
  await host.getByLabel('Вопрос для игроков').fill('Сколько дней в неделе?');
  await host.getByLabel('Правильный ответ (необязательно)').fill('Семь');
  await host.getByRole('button', { name: 'Показать вопрос' }).click();
  for (const [page, answer] of [[one, 'Семь'], [two, 'Восемь']]) {
    await page.getByLabel('Твой ответ').fill(answer);
    await page.getByRole('button', { name: 'Отправить ответ' }).click();
  }
  await host.getByRole('checkbox', { name: 'Игрок Анна: Семь' }).check();
  await host.getByRole('button', { name: 'Подтвердить оценку' }).click();
  await two.getByRole('heading', { name: 'Результаты особого финала' }).waitFor();
  await two.locator('.final-result').getByText('+400 баллов').waitFor();
  await host.getByRole('button', { name: 'Главное меню' }).click();
  await host.getByRole('button', { name: 'Мои квизы', exact: true }).click();
  await host.getByRole('button', { name: 'Добавить квиз для защиты' }).click();
  await host.getByText('Квиз для защиты добавлен.').waitFor();
  await host.getByRole('button', { name: 'Создать игру', exact: true }).click();
  await create.getByLabel('Квиз').selectOption({ label: 'Quizorix: игра для защиты' });
  await create.getByLabel('Пароль комнаты').fill('4321');
  await create.getByRole('button', { name: 'Создать лобби' }).click();
  const defenseInvite = await host.getByLabel('Ссылка на комнату').inputValue();
  for (const player of [one, two]) {
    await player.goto(defenseInvite);
    await player.getByLabel('Пароль комнаты').fill('4321');
    await player.getByRole('button', { name: 'Войти в лобби' }).click();
    await player.getByRole('heading', { name: 'Участники' }).waitFor();
  }
  await host.getByRole('button', { name: 'Начать партию' }).click();
  await host.getByRole('heading', { name: 'Выберите вопрос' }).waitFor();
  const tiles = host.locator('.board .tile');
  for (const round of [1, 2]) {
    assert.equal(await tiles.count(), 9);
    for (let index = 0; index < 9; index++) {
      await tiles.nth(index).click();
      if (round === 1 && index === 0) {
        await one.getByRole('button', { name: 'Ответить', exact: true }).click();
        await host.getByRole('button', { name: 'Верно', exact: true }).click();
        await host.getByRole('button', { name: 'К игровому полю' }).click();
      } else {
        await host.getByRole('button', { name: 'Пропустить вопрос' }).click();
      }
    }
    await host.getByRole('button', { name: round === 1 ? 'Следующий раунд' : 'Завершить раунды' }).click();
    if (round === 1) {
      // Skipping every question immediately is faster than a live game and hits the command limit.
      await new Promise(resolve => setTimeout(resolve, 10_000));
    }
  }
  await two.emulateMedia({ reducedMotion: 'reduce' });
  await host.getByRole('button', { name: 'Начать финал' }).click();
  await two.getByRole('heading', { name: 'Победитель', exact: true }).waitFor();
  assert.match(await two.locator('.victory-winners').innerText(), /Игрок Анна.*100/su);
  assert.equal(await two.locator('.victory-confetti').isVisible(), false);
  assert.equal(await two.locator('.victory-trophy').evaluate(trophy => getComputedStyle(trophy).animationName), 'none');
  await checkWidths(two, 'Победа в квизе для защиты');
  await mobile.setOffline(true);
  await two.reload();
  await two.getByRole('heading', { name: 'Нет подключения к квизу' }).waitFor();
  console.log('Вход, редактор, приглашения, оба финала и 8 ширин от 320 до 1920 px — OK');
  console.log('Квиз для защиты: 2 раунда, 18 вопросов, итог и минимизация движения — OK');
} finally {
  await browser?.close();
  await app?.close();
}
