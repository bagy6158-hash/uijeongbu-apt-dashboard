// 공개용 정적 사이트 생성: 데이터를 파일로 뽑아 docs/ 폴더에 저장 (API 키는 포함되지 않음)
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'docs');
const TMP = path.join(ROOT, 'docs.tmp');
const PORT = 5199;
const BASE = `http://localhost:${PORT}`;

const env = await fs.readFile(path.join(ROOT, '.env'), 'utf8');
const KEY = env.match(/^DATA_KEY=(.+)$/m)?.[1].trim();

const server = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'inherit'] });

async function get(url) {
  const r = await fetch(BASE + url);
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  return r.json();
}
const write = async (file, data) => {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  if (KEY && text.includes(KEY)) throw new Error(`API 키가 ${file}에 포함되어 중단합니다.`);
  await fs.writeFile(path.join(TMP, file), text);
};

try {
  for (let i = 0; ; i++) {
    try { await fetch(BASE + '/index.html'); break; } catch (e) { if (i > 50) throw e; await new Promise(s => setTimeout(s, 200)); }
  }
  console.log('실거래 데이터 수집 중…');
  const summary = await get('/api/summary');
  await fs.rm(TMP, { recursive: true, force: true });
  await fs.mkdir(path.join(TMP, 'c'), { recursive: true });
  await write('summary.json', summary);
  await write('office.json', await get('/api/office'));

  let done = 0, failed = 0;
  const queue = [...summary.complexes];
  const total = queue.length;
  async function worker() {
    for (let c; (c = queue.pop());) {
      const x = await get('/api/complex?id=' + encodeURIComponent(c.id));
      if (x.warnings.some(w => /생활인프라|상권/.test(w))) throw new Error(x.warnings.join(' / '));
      if (x.warnings.length) failed++;
      const manual = { fee: x.manual.fee, moveIn: x.manual.moveIn, community: x.manual.community }; // 중개사 메모는 공개하지 않음
      await write(`c/${c.id.replace(/[^\w-]/g, ch => '_' + ch.charCodeAt(0).toString(16))}.json`, {
        id: x.id, pos: x.pos, register: x.register, kapt: x.kapt, manual, infra: x.infra, warnings: [],
        commerce: x.commerce && { ym: x.commerce.ym, cityMid500: x.commerce.cityMid500 },
      });
      if (++done % 25 === 0 || done === total) console.log(`  단지 ${done}/${total}`);
    }
  }
  await Promise.all([worker(), worker(), worker()]);

  const stores = JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'cache', 'stores.json'), 'utf8')).data;
  // [상호, 대분류, 중분류, 소분류, 층, 위도, 경도]
  await write('stores.json', stores.rows.map(s => [s[0] + (s[1] ? ' ' + s[1] : ''), s[2], s[3], s[4], s[12] || '', +s[10].toFixed(6), +s[11].toFixed(6)]));

  // 모두 성공한 뒤에만 기존 docs를 교체
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  await fs.rename(TMP, path.join(OUT, 'data'));
  for (const f of ['style.css', 'app.js', 'report.js']) await fs.copyFile(path.join(ROOT, 'public', f), path.join(OUT, f));
  const html = await fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
  await fs.writeFile(path.join(OUT, 'index.html'), html.replace('<script src="app.js"></script>', '<script>window.STATIC = true;</script>\n  <script src="app.js"></script>'));
  await fs.writeFile(path.join(OUT, '.nojekyll'), '');
  console.log(`완료: docs/ (건축물대장 조회 실패 ${failed}건)`);
} catch (e) {
  console.error('실패:', e.message);
  process.exitCode = 1;
} finally {
  server.kill();
}
