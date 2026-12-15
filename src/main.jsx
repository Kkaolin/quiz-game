import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, demoQuiz, downloadQuiz, importQuiz } from './api.js';
import defenseQuiz from './defense-quiz.json';
import Editor from './Editor.jsx';
import Room from './Room.jsx';
import Icon from './Icon.jsx';
import './styles.css';

const formBody = event => Object.fromEntries(new FormData(event.currentTarget));
const routeCode = () => /^\/room\/([A-HJ-NP-Z2-9]{6})\/?$/u.exec(location.pathname)?.[1] ?? '';

function Auth({ signIn, code }) {
  const [register, setRegister] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [invalid, setInvalid] = useState('');
  const submitting = useRef(false);
  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    const body = formBody(event);
    const form = event.currentTarget;
    const fields = [
      ...(register ? [['name', body.name.trim().length >= 2 && body.name.trim().length <= 20, 'Введите имя от 2 до 20 символов.']] : []),
      ['login', /^[\p{L}\p{N}_.-]{3,32}$/u.test(body.login.trim()), 'Введите логин от 3 до 32 символов. Можно использовать буквы, цифры и знаки . _ -.'],
      ['password', body.password.length >= 8 && body.password.length <= 64, 'Введите пароль от 8 до 64 символов.'],
    ];
    const field = fields.find(([, valid]) => !valid);
    if (field) {
      setInvalid(field[0]);
      setError(field[2]);
      form.elements.namedItem(field[0]).focus();
      return;
    }
    submitting.current = true;
    setInvalid('');
    setError('');
    setBusy(true);
    try {
      signIn(await api(register ? '/auth/register' : '/auth/login', { method: 'POST', body }));
    } catch (problem) {
      setError(problem.message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return <div className="welcome">
    <section className="welcome-copy">
      <h1 className="visually-hidden">Quizorix</h1>
      <div className="welcome-art">
        <img src="/quizorix.png" alt="Quizorix · Побеждает умнейший" fetchPriority="high" width="1536" height="1024" />
      </div>
      <p>{code ? `Вас пригласили в комнату ${code}. Войдите или создайте аккаунт, чтобы присоединиться.` :
        'Играйте с друзьями в готовые квизы или создавайте свои.'}</p>
    </section>
    <form className="card auth" noValidate onSubmit={submit} aria-busy={busy}>
      <h2>{register ? 'Создать аккаунт' : 'Войти в аккаунт'}</h2>
      {register && <label htmlFor="account-name">Имя<input id="account-name" name="name" required maxLength={20}
        aria-invalid={invalid === 'name'} aria-describedby={invalid === 'name' ? 'auth-error' : undefined}
        autoComplete="nickname" /></label>}
      <label htmlFor="account-login">Логин<input id="account-login" name="login" required maxLength={32}
        aria-invalid={invalid === 'login'} aria-describedby={invalid === 'login' ? 'auth-error' : undefined}
        autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
      <div className="password-field">
        <label htmlFor="account-password">Пароль<input id="account-password" name="password"
          type={visible ? 'text' : 'password'} required maxLength={64}
          aria-invalid={invalid === 'password'} aria-describedby={invalid === 'password' ? 'auth-error' : undefined}
          autoComplete={register ? 'new-password' : 'current-password'} /></label>
        <button className="password-toggle" type="button" aria-controls="account-password"
          aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'} onClick={() => setVisible(!visible)}>
          <Icon name={visible ? 'eyeOff' : 'eye'} />
        </button>
      </div>
      {error && <p className="error" id="auth-error" role="alert">{error}</p>}
      <button className="button primary wide" disabled={busy}>
        {busy ? register ? 'Создаём аккаунт…' : 'Входим…' : register ? 'Зарегистрироваться' : 'Войти'}
      </button>
      <button className="text-button" type="button" disabled={busy} onClick={() => {
        setRegister(!register);
        setVisible(false);
        setInvalid('');
        setError('');
      }}>{register ? 'У меня уже есть аккаунт' : 'Создать аккаунт'}</button>
    </form>
  </div>;
}

function Dashboard({ user, code, enter, clearCode }) {
  const [section, setSection] = useState('create');
  const [quizzes, setQuizzes] = useState([]);
  const [mode, setMode] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const quizFile = useRef(null);
  useEffect(() => {
    let active = true;
    api('/quizzes').then(items => { if (active) setQuizzes(items); })
      .catch(problem => { if (active) setError(problem.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  function remember(quiz) {
    setQuizzes(items => [quiz, ...items.filter(item => item.id !== quiz.id)]);
  }

  async function run(task) {
    if (running.current) return;
    running.current = true;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await task();
    } catch (problem) {
      setError(problem.message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function loadQuizFile(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    void run(async () => {
      const quiz = await importQuiz(file);
      remember(quiz);
      setNotice(`Квиз «${quiz.title}» загружен как отдельная копия.`);
    });
  }

  function join(event) {
    event.preventDefault();
    const body = formBody(event);
    const requested = (code || body.roomCode).trim().toUpperCase();
    void run(async () => {
      const { code: joined } = await api('/rooms/' + encodeURIComponent(requested) + '/join', {
        method: 'POST', body: { password: body.joinAccessCode },
      });
      enter(joined);
    });
  }

  function createRoom(event) {
    event.preventDefault();
    const body = formBody(event);
    void run(async () => {
      const { code: created } = await api('/rooms', {
        method: 'POST', body: { quizId: body.quizId, password: body.createAccessCode },
      });
      enter(created);
    });
  }

  async function save(quiz) {
    const path = quiz.id ? '/quizzes/' + quiz.id : '/quizzes';
    const saved = await api(path, { method: quiz.id ? 'PUT' : 'POST', body: quiz });
    remember(saved);
    setMode(null);
    setNotice('Квиз сохранён.');
  }

  function removeQuiz(quiz) {
    if (!window.confirm(`Удалить квиз «${quiz.title}» из библиотеки? Созданные комнаты сохранятся.`)) return;
    void run(async () => {
      await api('/quizzes/' + quiz.id, { method: 'DELETE' });
      setQuizzes(items => items.filter(item => item.id !== quiz.id));
      setNotice('Квиз удалён.');
    });
  }

  return <>
    <div className="page-heading"><h1>{code ? `Комната ${code}` : `Привет, ${user.name}`}</h1>
      <p>{code ? 'Введите пароль комнаты, который вам передали.' : 'Создайте свою игру или присоединитесь к друзьям.'}</p>
      {code && <button className="text-button" onClick={clearCode}>Вернуться в главное меню</button>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!code && <nav className="menu-sections" aria-label="Разделы главного меню">
      {[['create', 'Создать игру'], ['join', 'Присоединиться к игре'], ['quizzes', 'Мои квизы']].map(([key, title]) =>
        <button key={key} type="button" className="menu-section" aria-pressed={section === key}
          onClick={() => { setSection(key); setError(''); setNotice(''); }}>
          <Icon name={key} /><span>{title}</span>
        </button>)}
    </nav>}
    <div className="dashboard">
      {!code && section === 'create' && <form className="card" autoComplete="off" onSubmit={createRoom}>
        <h2>Создать лобби</h2>
        <p>Выберите квиз и придумайте пароль для участников.</p>
        <label>Квиз<select name="quizId" required defaultValue="">
          <option value="" disabled>{loading ? 'Загрузка…' : 'Выберите квиз'}</option>
          {quizzes.map(quiz => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}
        </select></label>
        <label>Пароль комнаты<input id="new-room-access" name="createAccessCode" type="password" required minLength={4} maxLength={20}
          autoComplete="new-password" /></label>
        {!loading && !quizzes.length && <p>Чтобы создать игру, добавьте квиз.</p>}
        {!loading && !quizzes.length && <button type="button" className="text-button"
          onClick={() => setSection('quizzes')}>Перейти в «Мои квизы»</button>}
        <button className="button primary" disabled={busy || !quizzes.length}>{busy ? 'Создаём…' : 'Создать лобби'}</button>
      </form>}
      {(code || section === 'join') && <form className="card" autoComplete="off" onSubmit={join}>
        <h2>Присоединиться</h2>
        {!code && <p>Введите код комнаты и пароль.</p>}
        {!code && <label>Код комнаты<input id="join-room-code" name="roomCode" className="room-code" required
          pattern="[A-HJ-NP-Za-hj-np-z2-9]{6}" maxLength={6} title="Шесть букв или цифр из приглашения"
          autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} /></label>}
        <label>Пароль комнаты<input id="join-room-access" name="joinAccessCode" type="password" required minLength={4} maxLength={20}
          autoComplete="new-password" /></label>
        <button className="button primary" disabled={busy}>{busy ? 'Подключаемся…' : 'Войти в лобби'}</button>
      </form>}
    </div>
    {!code && <div id="menu-quizzes" hidden={section !== 'quizzes'}><section className="card library">
      <div className="section-title"><h2>Мои квизы</h2>
        <div className="actions">
          <button className="button secondary" disabled={busy}
            onClick={() => void run(async () => {
              remember(await api('/quizzes', { method: 'POST', body: demoQuiz }));
              setNotice('Демо-квиз добавлен.');
            })}>
            Добавить демо-квиз</button>
          <input ref={quizFile} type="file" accept=".json,application/json,application/vnd.quiz-game+json"
            aria-label="Файл квиза" hidden onChange={loadQuizFile} />
          <button type="button" className="button secondary" disabled={busy || loading}
            onClick={() => quizFile.current.click()}>Загрузить из файла</button>
          <button className="button primary" onClick={() => { setError(''); setMode({ kind: 'new' }); }}>Новый квиз</button>
        </div></div>
      {!loading && !quizzes.length && <p>Добавьте демо-квиз или напишите свои вопросы.</p>}
      <div className="defense-quiz">
        <div>
          <h3>Квиз для защиты</h3>
          <p>Два раунда, 18 вопросов и три темы финала.</p>
        </div>
        <button className="button secondary" type="button" disabled={busy || loading}
          onClick={() => void run(async () => {
            remember(await api('/quizzes', { method: 'POST', body: defenseQuiz }));
            setNotice('Квиз для защиты добавлен.');
          })}>Добавить квиз для защиты</button>
      </div>
      {quizzes.length > 0 && <ul className="quiz-list">{quizzes.map(quiz => <li key={quiz.id}>
        <strong>{quiz.title}</strong>
        <div className="actions">
          <button className="button ghost" disabled={busy}
            onClick={() => void run(() => downloadQuiz(quiz))}>Скачать квиз</button>
          <button className="button ghost" disabled={busy} onClick={() => void run(async () => {
            setMode({ kind: 'edit', quiz: await api('/quizzes/' + quiz.id) });
          })}>Редактировать</button>
          <button type="button" className="button ghost" disabled={busy || Boolean(mode)}
            onClick={() => removeQuiz(quiz)}>Удалить квиз</button>
        </div>
      </li>)}</ul>}
    </section>
    {mode && <Editor key={mode.quiz?.id ?? 'new'} initial={mode.quiz} save={save} cancel={() => setMode(null)} />}
    </div>}
  </>;
}

function App() {
  const [user, setUser] = useState(null);
  const [code, setCode] = useState(routeCode);
  const [member, setMember] = useState('');
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const historyChange = () => { setMember(''); setCode(routeCode()); };
    window.addEventListener('popstate', historyChange);
    return () => window.removeEventListener('popstate', historyChange);
  }, []);
  useEffect(() => {
    api('/me').then(setUser).catch(problem => {
      if (problem.status !== 401) setError(problem.message);
    }).finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    if (!user || !code || member === code) return;
    let active = true;
    api('/rooms/' + code).then(() => { if (active) setMember(code); }).catch(problem => {
      if (active && ![403, 404].includes(problem.status)) setError(problem.message);
    });
    return () => { active = false; };
  }, [code, member, user]);

  function leave() {
    setMember('');
    setCode('');
    if (location.pathname !== '/') history.pushState(null, '', '/');
  }

  function enter(next) {
    setMember(next);
    setCode(next);
    if (location.pathname !== '/room/' + next) history.pushState(null, '', '/room/' + next);
  }

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
      setUser(null);
      leave();
    } catch (problem) {
      setError(problem.message);
    }
  }

  return <>
    <header className="top"><div className="top-inner">
      <button className="brand" onClick={leave}>
        <span className="brand-mark" aria-hidden="true" />
        <span>QUIZORI<span className="brand-accent">X</span></span>
      </button>
      {user && <div className="account"><span>{user.name}</span><button className="button ghost" onClick={logout}>Выйти</button></div>}
    </div></header>
    <main>
      {error && <p className="error" role="alert">{error}</p>}
      {checking ? <p role="status">Загрузка…</p> : !user ? <Auth signIn={setUser} code={code} /> :
        code && member === code ? <Room key={code} code={code} user={user} leave={leave} /> :
          <Dashboard user={user} code={code} enter={enter} clearCode={leave} />}
    </main>
  </>;
}

createRoot(document.getElementById('root')).render(<App />);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/quiz-worker.js').catch(error => {
    console.warn('Не удалось подключить службу установки квиза.', error);
  });
}
