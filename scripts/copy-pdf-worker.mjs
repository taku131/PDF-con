// pdfjs-dist の PDF Worker スクリプトを、CDNからではなくローカル(public/)に
// 配置するためのスクリプト。
//
// 実行方法:
//   node scripts/copy-pdf-worker.mjs
//
// package.json に組み込む場合の例:
//   "scripts": { "postinstall": "node scripts/copy-pdf-worker.mjs" }
//
// pdfjs-dist のバージョンによってビルド成果物のファイル名が
// (pdf.worker.min.mjs / pdf.worker.min.js / legacy配下 など) 異なるため、
// 候補を順に探して最初に見つかったものをコピーする。
import { existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, '..');

const candidates = [
  'node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
  'node_modules/pdfjs-dist/build/pdf.worker.min.js',
  'node_modules/pdfjs-dist/build/pdf.worker.mjs',
  'node_modules/pdfjs-dist/build/pdf.worker.js',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js',
];

const srcPath = candidates.map((rel) => join(projectRoot, rel)).find((abs) => existsSync(abs));

if (!srcPath) {
  console.warn(
    '[copy-pdf-worker] pdfjs-dist の worker ファイルが見つかりませんでした。\n' +
      '  `npm install` で pdfjs-dist をインストールした後に再実行してください。\n' +
      '  探索したパス:\n' +
      candidates.map((c) => `    - ${c}`).join('\n')
  );
  process.exit(0);
}

const publicDir = join(projectRoot, 'public');
if (!existsSync(publicDir)) {
  mkdirSync(publicDir, { recursive: true });
}

const destPath = join(publicDir, 'pdf.worker.min.js');
copyFileSync(srcPath, destPath);
console.log(`[copy-pdf-worker] copied\n  from: ${srcPath}\n  to:   ${destPath}`);
