import { mkdir, readFile, writeFile } from 'node:fs/promises';

const [html, css, client, rules, worker] = await Promise.all(
  ['public/index.html', 'public/style.css', 'public/game.js', 'rules.js', 'site-worker.js']
    .map(file => readFile(new URL(`./${file}`, import.meta.url), 'utf8')),
);
const files = {
  '/': ['text/html; charset=utf-8', html.replace('<head>', '<head>\n  <meta name="game-transport" content="poll">')],
  '/style.css': ['text/css; charset=utf-8', css],
  '/game.js': ['text/javascript; charset=utf-8', client],
};
const entry = `const assets = ${JSON.stringify(files)};\n${rules}\n${worker.replace(/^import .*\n/, '')}`;
await mkdir(new URL('./dist/server/', import.meta.url), { recursive: true });
await writeFile(new URL('./dist/server/index.js', import.meta.url), entry);
