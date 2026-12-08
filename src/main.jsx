import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, demoQuiz, downloadQuiz, importQuiz } from './api.js';
import Editor from './Editor.jsx';
import Room from './Room.jsx';
import './styles.css';

const formBody = event => Object.fromEntries(new FormData(event.currentTarget));
const routeCode = () => /^\/room\/([A-HJ-NP-Z2-9]{6})\/?$/u.exec(location.pathname)?.[1] ?? '';

function Auth({ signIn, code }) {
  const [register, setRegister] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const body = formBody(event);
    setError('');
    setBusy(true);
    try {
      signIn(await api(register ? '/auth/register' : '/auth/login', { method: 'POST', body }));
    } catch (problem) {
      setError(problem.message);
    } finally {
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
        'Соберите друзей, выберите ведущего и сыграйте в квиз со своими вопросами.'}</p>
    </section>
    <form className="card auth" onSubmit={submit}>
      <h2>{register ? 'Создать аккаунт' : 'Войти в аккаунт'}</h2>
      {register && <label>Имя<input name="name" required minLength={2} maxLength={20} autoComplete="nickname" /></label>}
      <label>Логин<input name="login" required minLength={3} maxLength={32} autoComplete="username" /></label>
      <label>Пароль<input name="password" type="password" required minLength={8} maxLength={64}
        autoComplete={register ? 'new-password' : 'current-password'} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary wide" disabled={busy}>{register ? 'Зарегистрироваться' : 'Войти'}</button>
      <button className="text-button" type="button" disabled={busy} onClick={() => {
        setRegister(!register);
        setError('');
      }}>{register ? 'У меня уже есть аккаунт' : 'Создать аккаунт'}</button>
    </form>
  </div>;
}

function Dashboard({ user, code, enter, clearCode }) {
  const [quizzes, setQuizzes] = useState([]);
  const [mode, setMode] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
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
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await task();
    } catch (problem) {
      setError(problem.message);
    } finally {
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
    const requested = body.code.trim().toUpperCase();
    void run(async () => {
      const { code: joined } = await api('/rooms/' + encodeURIComponent(requested) + '/join', {
        method: 'POST', body: { password: body.password },
      });
      enter(joined);
    });
  }

  function createRoom(event) {
    event.preventDefault();
    const body = formBody(event);
    void run(async () => {
      const { code: created } = await api('/rooms', { method: 'POST', body });
      enter(created);
    });
  }

  async function save(quiz) {
    const path = quiz.id ? '/quizzes/' + quiz.id : '/quizzes';
    const saved = await api(path, { method: quiz.id ? 'PUT' : 'POST', body: quiz });
    remember(saved);
    setMode(null);
  }

  return <>
    <div className="page-heading"><h1>{code ? `Комната ${code}` : `Привет, ${user.name}`}</h1>
      <p>{code ? 'Введите пароль комнаты, который вам передали.' : 'Создайте свою игру или присоединитесь к друзьям.'}</p>
      {code && <button className="text-button" onClick={clearCode}>Вернуться в главное меню</button>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    <div className="dashboard">
      {!code && <form className="card" onSubmit={createRoom}>
        <h2>Создать лобби</h2>
        <p>Выберите квиз и придумайте пароль для участников.</p>
        <label>Квиз<select name="quizId" required defaultValue="">
          <option value="" disabled>{loading ? 'Загрузка…' : 'Выберите квиз'}</option>
          {quizzes.map(quiz => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}
        </select></label>
        <label>Пароль комнаты<input name="password" type="password" required minLength={4} maxLength={20}
          autoComplete="new-password" /></label>
        <button className="button primary" disabled={busy || !quizzes.length}>Создать лобби</button>
      </form>}
      <form className="card" onSubmit={join}>
        <h2>Присоединиться</h2>
        {!code && <p>Введите код комнаты и пароль.</p>}
        <label>Код комнаты<input key={code} name="code" className="room-code" defaultValue={code} required
          minLength={6} maxLength={6} autoComplete="off" autoCapitalize="characters" /></label>
        <label>Пароль комнаты<input name="password" type="password" required minLength={4} maxLength={20}
          autoComplete="off" /></label>
        <button className="button secondary" disabled={busy}>Войти в лобби</button>
      </form>
    </div>
    {!code && <section className="card library">
      <div className="section-title"><h2>Мои квизы</h2>
        <div className="actions">
          <button className="button secondary" disabled={busy}
            onClick={() => void run(async () => remember(await api('/quizzes', { method: 'POST', body: demoQuiz })))}>
            Добавить демо-квиз</button>
          <input ref={quizFile} type="file" accept=".json,application/json,application/vnd.quiz-game+json"
            aria-label="Файл квиза" hidden onChange={loadQuizFile} />
          <button type="button" className="button secondary" disabled={busy || loading}
            onClick={() => quizFile.current.click()}>Загрузить из файла</button>
          <button className="button primary" onClick={() => { setError(''); setMode({ kind: 'new' }); }}>Новый квиз</button>
        </div></div>
      {!loading && !quizzes.length && <p>Добавьте демо-квиз или напишите свои вопросы.</p>}
      {quizzes.length > 0 && <ul className="quiz-list">{quizzes.map(quiz => <li key={quiz.id}>
        <strong>{quiz.title}</strong>
        <div className="actions">
          <button className="button ghost" disabled={busy}
            onClick={() => void run(() => downloadQuiz(quiz))}>Скачать квиз</button>
          <button className="button ghost" disabled={busy} onClick={() => void run(async () => {
            setMode({ kind: 'edit', quiz: await api('/quizzes/' + quiz.id) });
          })}>Редактировать</button>
        </div>
      </li>)}</ul>}
    </section>}
    {!code && mode && <Editor key={mode.quiz?.id ?? 'new'} initial={mode.quiz} save={save} cancel={() => setMode(null)} />}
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
