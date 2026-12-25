import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

const root = import.meta.dirname;
const read = file => readFile(resolve(root, file), 'utf8');

// Share the exact single-call fixture and the in-memory store. Keep server
// startup, file persistence and all credential handling out of the browser.
async function declaration(file, start) {
  const source = await read(file);
  const begin = source.indexOf('\n' + start);
  const end = source.indexOf('\n}', begin);
  if (begin < 0 || end < 0 || begin !== source.lastIndexOf('\n' + start)) {
    throw new Error('Expected one top-level declaration in ' + file + ': ' + start);
  }
  return source.slice(begin + 1, end + 2);
}

export async function bundle(entry, format = 'iife') {
  const fixture = await declaration('../src/app.js', 'function practiceAppointment() {');
  const memory = await declaration('../src/store.js', 'export class MemoryStore {');
  const result = await build({
    absWorkingDir: root, entryPoints: [entry], bundle: true, write: false,
    platform: 'browser', format, target: 'es2022', charset: 'utf8',
    plugins: [{
      name: 'local-only',
      setup(builder) {
        builder.onResolve({filter: /^practice-fixture$|^node:crypto$/}, args =>
          ({path: args.path, namespace: 'local'}));
        builder.onLoad({filter: /^practice-fixture$/, namespace: 'local'}, () => ({
          resolveDir: root, contents: [
            "import { addDays, WEEKDAYS } from '../src/calendar.js';",
            "import { CodeGuard } from '../src/dialogue.js';",
            "import { Ledger } from '../src/ledger.js';",
            'export ' + fixture,
          ].join('\n')
        }));
        builder.onLoad({filter: /[/\\]src[/\\]store\.js$/}, () => ({contents: memory}));
        // practiceAppointment always injects K7315. Never mint a real code.
        builder.onLoad({filter: /^node:crypto$/, namespace: 'local'}, () => ({
          contents: "export function randomInt() { throw new Error('Use a fictional booking only'); }"
        }));
      }
    }]
  });
  return result.outputFiles[0].text;
}

export async function render() {
  const js = await bundle('ui.js');
  if (/<\/script/i.test(js)) throw new Error('Unsafe script terminator');
  const hash = createHash('sha256').update(js).digest('base64');
  return (await read('template.html'))
    .replace('HASH_HERE', hash)
    .replace('SCRIPT_HERE', () => js);
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error('Pass the path to the output HTML file.');
  await writeFile(process.argv[2], await render(), {flag: 'w'});
}
