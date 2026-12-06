import { useEffect, useRef, useState } from 'react';

export function MediaField({ media, change, onBusy }) {
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function upload(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';
    setBusy(true);
    onBusy(true);
    setNotice('');
    try {
      const type = file.type || ({
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
        mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4',
      })[file.name.split('.').at(-1).toLowerCase()];
      if (!type || file.size > 10 * 1024 * 1024) throw new Error('Выберите поддерживаемый файл до 10 МБ.');
      const response = await fetch('/api/media', { method: 'POST', headers: { 'Content-Type': type }, body: file });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      change(data);
    } catch (reason) {
      setNotice(reason.message || 'Файл не загрузился.');
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  return <div className="media-field">
    <label>{busy ? 'Загружаем файл…' : 'Вложение до 10 МБ'}
      <input type="file" accept=".jpg,.jpeg,.png,.gif,.mp3,.wav,.mp4" disabled={busy} onChange={upload} />
    </label>
    {notice && <p role="alert">{notice}</p>}
    {media && <div className="actions">
      <a href={'/api/media/' + media.id} target="_blank" rel="noreferrer">Открыть вложение</a>
      <button type="button" className="button ghost" disabled={busy} onClick={() => change(null)}>Убрать вложение</button>
    </div>}
  </div>;
}

export function QuestionMedia({ media, roomCode, startAt, elapsed = 0 }) {
  const player = useRef(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const element = player.current;
    if (!element || startAt == null) return;
    function start() {
      if (Number.isFinite(element.duration) && elapsed < element.duration) element.currentTime = elapsed;
      void element.play().catch(() => {});
    }
    if (element.readyState >= 2) start();
    else element.addEventListener('canplay', start, { once: true });
    return () => element.removeEventListener('canplay', start);
  }, [startAt]); // elapsed is sampled when the playback command arrives.
  if (!media || error) return error ? <p className="muted" role="status">Вложение недоступно. Можно ответить по тексту.</p> : null;
  const src = '/api/media/' + media.id + '?room=' + encodeURIComponent(roomCode);
  const failed = () => setError(true);
  if (media.type.startsWith('image/')) return <img className="question-media" src={src} alt="Иллюстрация к вопросу" onError={failed} />;
  if (media.type.startsWith('video/')) return <video className="question-media" src={src} ref={player}
    controls preload="auto" playsInline onError={failed} />;
  return <audio className="question-media" src={src} ref={player} controls preload="auto" onError={failed} />;
}
