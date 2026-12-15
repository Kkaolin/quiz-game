import assert from 'node:assert/strict';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import { makeApp } from '../server/index.js';

const app = await makeApp({ dataDir: 'memory://' });
let browser;
try {
  app.http.listen(0, '127.0.0.1');
  await once(app.http, 'listening');
  const origin = 'http://127.0.0.1:' + app.http.address().port;
  browser = await chromium.launch({ executablePath: process.env.QUIZ_BROWSER_EXECUTABLE || undefined });
  const started = performance.now();
  async function register(name, login) {
    const page = await browser.newPage();
    page.setDefaultTimeout(7500);
    await page.goto(origin);
    await page.getByRole('button', { name: 'Создать аккаунт' }).click();
    await page.getByLabel('Имя', { exact: true }).fill(name);
    await page.getByLabel('Логин', { exact: true }).fill(login);
    await page.getByLabel('Пароль', { exact: true }).fill('check-defense-password');
    await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
    await page.getByRole('heading', { name: 'Привет, ' + name }).waitFor();
    return page;
  }
  const [owner, anna, boris] = await Promise.all([
    register('Владелец', 'defense-owner'), register('Анна', 'defense-anna'), register('Борис', 'defense-boris'),
  ]);
  const startButton = page => page.getByRole('button', { name: 'Начать партию' });
  const openQuizzes = page => page.getByRole('button', { name: 'Мои квизы', exact: true }).click();
  const menuButton = owner.getByRole('button', { name: 'Мои квизы', exact: true });
  const menuBox = await menuButton.boundingBox();
  await owner.mouse.move(menuBox.x + menuBox.width / 2, menuBox.y + menuBox.height / 2);
  for (const [reducedMotion, scale] of [['no-preference', '0.97'], ['reduce', 'none']]) {
    await owner.emulateMedia({ reducedMotion });
    await owner.mouse.down();
    await owner.waitForFunction(({ scale }) =>
      getComputedStyle(document.activeElement).scale === scale, { scale });
    await owner.mouse.up();
  }
  await owner.emulateMedia({ reducedMotion: 'no-preference' });
  await owner.getByRole('button', { name: 'Добавить демо-квиз' }).click();
  await owner.getByText('Вечер вопросов', { exact: true }).waitFor();

  async function createRoom() {
    await owner.goto(origin);
    await owner.getByRole('button', { name: 'Создать игру', exact: true }).click();
    const form = owner.locator('form').filter({ has: owner.getByRole('heading', { name: 'Создать лобби' }) });
    await form.getByLabel('Квиз').selectOption({ label: 'Вечер вопросов' });
    await form.getByLabel('Пароль комнаты').fill('4321');
    await form.getByRole('button', { name: 'Создать лобби' }).click();
    return owner.getByLabel('Ссылка на комнату').inputValue();
  }
  async function join(page, url) {
    await page.goto(url);
    await page.getByLabel('Пароль комнаты').fill('4321');
    await page.getByRole('button', { name: 'Войти в лобби' }).click();
    await page.getByRole('heading', { name: 'Участники' }).waitFor();
  }
  const row = (page, name) => page.locator('.player-list li').filter({ hasText: name });
  const invite = await createRoom();
  await join(anna, invite);
  await join(boris, invite);
  for (const name of ['Назначить ведущим', 'Исключить', 'Начать партию']) {
    assert.equal(await anna.getByRole('button', { name, exact: true }).count(), 0);
  }
  await row(owner, 'Борис').getByRole('button', { name: 'Назначить ведущим' }).click();
  await row(owner, 'Борис').getByText(/Ведущий/).waitFor();
  await boris.goto(origin);
  await owner.getByText('Ожидание подключения ведущего.').waitFor();
  assert.equal(await startButton(owner).isDisabled(), true);
  await boris.goto(invite);
  await row(owner, 'Борис').getByText('Ведущий · в сети', { exact: true }).waitFor();
  assert.equal(await startButton(owner).isEnabled(), true);
  owner.once('dialog', dialog => dialog.accept());
  await row(owner, 'Анна').getByRole('button', { name: 'Исключить' }).click();
  await owner.getByText('Ожидание ещё одного игрока.').waitFor();
  await anna.goto(invite);
  const denied = anna.getByText(/Вы исключены из этой комнаты/);
  if (!await denied.isVisible()) {
    await anna.getByLabel('Пароль комнаты').fill('4321');
    await anna.getByRole('button', { name: 'Войти в лобби' }).click();
  }
  await denied.waitFor();
  console.log('ТК-04 — роли, блокировка старта при отключённом ведущем и отказ в повторном входе: OK');

  async function startSpecial() {
    const room = await createRoom();
    await join(anna, room);
    await join(boris, room);
    await startButton(owner).click();
    await owner.getByRole('heading', { name: 'Выберите вопрос' }).waitFor();
    const questions = owner.getByRole('button', { name: /, (100|200) баллов$/ });
    while (await questions.count()) {
      const available = await questions.evaluateAll(buttons => buttons.findIndex(button => !button.disabled));
      if (available < 0) break;
      await questions.nth(available).click();
      await owner.getByRole('button', { name: 'Пропустить вопрос' }).click();
      await owner.getByRole('heading', { name: 'Выберите вопрос' }).waitFor();
    }
    await owner.getByRole('button', { name: 'Завершить раунды' }).click();
    await owner.getByRole('button', { name: 'Начать финал' }).click();
    await anna.getByRole('heading', { name: 'Правила особого финала' }).waitFor();
  }
  async function submitSpecial() {
    await owner.getByLabel('Вопрос для игроков').fill('Сколько дней в неделе?');
    await owner.getByRole('button', { name: 'Показать вопрос' }).click();
    for (const player of [anna, boris]) {
      await player.getByLabel('Твой ответ').fill('Семь');
      await player.getByRole('button', { name: 'Отправить ответ' }).click();
    }
  }
  await startSpecial();
  const demoElapsed = (performance.now() - started) / 1000;
  assert(demoElapsed < 180);
  console.log('Регистрация и запуск с готовым квизом: ' + demoElapsed.toFixed(2) + ' с, предел 180 с');
  await submitSpecial();
  for (const name of ['Анна: Семь', 'Борис: Семь']) await owner.getByRole('checkbox', { name }).check();
  await owner.getByRole('button', { name: 'Подтвердить оценку' }).click();
  for (const player of [anna, boris]) {
    await player.getByRole('heading', { name: 'Выбор темы финала' }).waitFor();
    assert.equal(await player.locator('.final-result-list').getByText('+400 баллов').count(), 2);
  }
  await startSpecial();
  await submitSpecial();
  await owner.getByRole('button', { name: 'Подтвердить оценку' }).click();
  await owner.getByRole('heading', { name: 'Правила особого финала' }).waitFor();
  await owner.getByRole('button', { name: 'Определить победителя по статистике' }).click();
  await anna.getByRole('heading', { name: 'Победитель', exact: true }).waitFor();
  assert.equal(await anna.locator('.victory-winners li').count(), 1);
  await anna.getByText(/Победителя определила жеребьёвка/).waitFor();
  await anna.setViewportSize({ width: 320, height: 800 });
  const tieBreak = anna.getByText('Статистика претендентов', { exact: true });
  const table = anna.getByRole('table', { name: 'Статистика претендентов' });
  assert.equal(await table.count(), 0);
  await tieBreak.focus();
  await anna.keyboard.press('Enter');
  await table.waitFor();
  for (const name of ['Анна', 'Борис']) {
    const contender = table.getByRole('row').filter({ hasText: name });
    assert.deepEqual(await contender.getByRole('cell').allTextContents(), ['0', '0']);
  }
  assert.equal(await table.getByText('Победитель', { exact: true }).count(), 1);
  assert.equal(await anna.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log('ТК-11 — +400 двум игрокам, переход к обычному финалу и выбор одного победителя: OK');

  await owner.goto(origin);
  await openQuizzes(owner);
  await owner.getByRole('button', { name: 'Новый квиз' }).click();
  const editor = owner.locator('.editor');
  const save = editor.getByRole('button', { name: 'Сохранить квиз' });
  await save.click();
  assert.equal(await editor.getByLabel('Название квиза').evaluate(input => input.validity.valueMissing), true);
  await editor.getByLabel('Название квиза').fill('Проверка структуры');
  await editor.getByRole('button', { name: 'Добавить раунд' }).click();
  const rounds = editor.locator('fieldset').filter({ has: owner.locator('legend').filter({ hasText: /^Раунд / }) });
  await rounds.first().getByRole('button', { name: 'Добавить тему' }).click();
  const topics = editor.locator('fieldset').filter({ has: owner.locator('legend').filter({ hasText: /^Раунд / }) }).locator('.topic-editor');
  for (let i=0; i<3; i++) {
    const topic = topics.nth(i);
    await topic.getByLabel(/^Тема /).fill('Тема проверочная '+i);
    await topic.getByLabel('Вопрос 1').fill('Проверочный вопрос '+i);
    await topic.getByLabel('Правильный ответ', { exact:true }).fill('Ответ');
  }
  await editor.getByLabel('Название темы 1').fill('Финальная тема');
  await editor.getByLabel('Финальный вопрос').fill('Проверочный финальный вопрос');
  await editor.getByLabel('Правильный ответ в финале').fill('Ответ');
  const points=topics.first().getByLabel('Баллы', { exact:true });
  await points.fill('99');
  await save.click();
  assert.equal(await points.evaluate(input => input.validity.rangeUnderflow),true);
  await points.fill('350');
  await save.click();
  await owner.locator('.quiz-list li').filter({ hasText: 'Проверка структуры' }).getByRole('button', { name: 'Редактировать' }).click();
  await rounds.first().waitFor();
  assert.equal(await rounds.count(),2);
  assert.equal(await topics.count(),3);
  assert.equal(await points.inputValue(),'350');
  console.log('ТК-12 — два раунда, три темы, отклонение пустого поля и 99 баллов, сохранение 350: OK');
  await editor.getByRole('button', { name: 'Закрыть' }).click();
  const library = owner.locator('.quiz-list li');
  const count = await library.count();
  await owner.getByLabel('Файл квиза').setInputFiles({
    name: 'broken.quiz.json', mimeType: 'application/json', buffer: Buffer.from('{'),
  });
  await owner.getByRole('alert').waitFor();
  assert.equal(await library.count(), count);
  assert.equal(await owner.getByRole('button', { name: 'Новый квиз' }).isEnabled(), true);
  console.log('Повреждённый .quiz.json отклонён, библиотека и редактор работают: OK');
  console.log('Общее время браузерной проверки: '+((performance.now()-started)/1000).toFixed(2)+' с');
} finally {
  await browser?.close();
  await app.close();
}
