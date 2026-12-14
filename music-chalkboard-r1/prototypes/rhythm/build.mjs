import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('./', import.meta.url);
const read = rel => readFileSync(fileURLToPath(new URL(rel, root)), 'utf8').replace(/\r\n?/g, '\n');
const escapeHtml = text => text.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));

const result = await build({
  entryPoints: [fileURLToPath(new URL('main.js', root))],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: true,
  write: false,
  legalComments: 'none',
});
const js = result.outputFiles[0].text.replace(/\r\n?/g, '\n').replace(/<\/script/gi, '<\\/script');
const font = readFileSync(fileURLToPath(new URL('../../assets/Gaegu-Bold.woff2', root))).toString('base64');
const css = `@font-face{font-family:WhiteboardHand;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:700}` + read('style.css');
const license = escapeHtml('Gaegu Bold\n' + read('../../licenses/OFL-Gaegu.txt'));
const hash = value => createHash('sha256').update(value).digest('base64');
const policy = [
  "default-src 'none'",
  "script-src 'sha256-" + hash(js) + "'",
  "style-src 'sha256-" + hash(css) + "'",
  'font-src data:',
  "img-src 'self' data: blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
const html = read('shell.html')
  .replace('<!--__CSP__-->', '<meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace('<!--__LICENSE__-->', () => license)
  .replace('/*__STYLE__*/', () => css)
  .replace('/*__SCRIPT__*/', () => js);
writeFileSync(fileURLToPath(new URL('index.html', root)), html);
console.log('prototypes/rhythm/index.html · ' + Buffer.byteLength(html) + ' bytes');
