import { readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const directory = resolve(process.argv[2] ?? 'dist');
const index = resolve(directory, 'index.html');
const html = await readFile(index, 'utf8');
const scriptTag = /<script type="module"[^>]+src="(\/assets\/[\w-]+\.js)"[^>]*><\/script>/u;
const entry = html.match(scriptTag)?.[1];
if (!entry) throw new Error('Expected one Vite entry script in index.html');

const compressed = gzipSync(await readFile(resolve(directory, '.' + entry)), { level: 9 });
const chunkSize = 8192;
const pieces = [];
for (let offset = 0; offset < compressed.length; offset += chunkSize) {
  const filename = entry + '-part-' + pieces.length + '.bin';
  await writeFile(resolve(directory, '.' + filename), compressed.subarray(offset, offset + chunkSize));
  pieces.push(filename);
}

const boot = `
  <script>
    const root = document.getElementById('root');
    let loaded = 0;
    const message = document.getElementById('app-start-status');
    const pieces = ${JSON.stringify(pieces)};

    async function download(path) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await fetch(path, { signal: AbortSignal.timeout(8000) });
          if (!response.ok) throw new Error('HTTP ' + response.status);
          const bytes = await response.arrayBuffer();
          message.textContent = 'Загрузка квиза… ' + Math.round(100 * ++loaded / pieces.length) + '%';
          return bytes;
        } catch (error) {
          if (attempt === 1) throw error;
        }
      }
    }

    async function launch() {
      if (!('DecompressionStream' in window) || !('timeout' in AbortSignal)) {
        const script = document.createElement('script');
        script.type = 'module';
        script.src = ${JSON.stringify(entry)};
        script.addEventListener('error', failed);
        document.head.append(script);
        return;
      }
      const buffers = [];
      for (let offset = 0; offset < pieces.length; offset += 4) {
        buffers.push(...await Promise.all(pieces.slice(offset, offset + 4).map(download)));
      }
      const unpacked = new Blob(buffers).stream().pipeThrough(new DecompressionStream('gzip'));
      const source = await new Response(unpacked).arrayBuffer();
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        await import(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    function failed() {
      if (!root.contains(message)) return;
      message.textContent = 'Не удалось загрузить квиз. Обновите страницу, чтобы повторить.';
      document.getElementById('app-start-retry').hidden = false;
    }

    document.getElementById('app-start-retry').addEventListener('click', () => location.reload());
    launch().catch(failed);
  </script>
`;

const fallback = `<div id="root"><div style="padding: 1rem">
      <p id="app-start-status" role="status">Загрузка квиза…</p>
      <button id="app-start-retry" type="button" hidden>Повторить</button>
      <noscript>Для игры включите JavaScript в браузере.</noscript>
    </div></div>`;
const updated = html.replace(scriptTag, '')
  .replace('<div id="root"></div>', fallback)
  .replace('</body>', boot + '</body>');
await writeFile(index + '.tmp', updated);
await rename(index + '.tmp', index);
console.log(`Remote preview prepared as ${pieces.length} parts (${compressed.length} compressed bytes)`);
