// 자동 흐름 검사: node 흐름검사.mjs <사진저장폴더>
// 휴대폰 크기(390x844) 크롬으로 앱을 열고, 빨간 테두리를 실제 좌표로 눌러 처음부터 끝까지 갑니다.
// 검색 1번, 주소 찾기 1~2번만 오픈스트리트맵에 요청합니다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || path.join(root, '검사사진');
fs.mkdirSync(out, { recursive: true });
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  const f = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    if (req.url === '/') { res.writeHead(302, { location: '/index.html' }); return res.end(); }
    res.writeHead(404); return res.end();
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(8765);

const profile = fs.mkdtempSync(path.join(out, 'profile-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=9333', '--user-data-dir=' + profile, '--no-first-run', 'about:blank']);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let ws, id = 0;
const pending = new Map(), errors = [], hosts = new Set();
async function connect() {
  for (let i = 0; i < 50; i++) {
    try { const list = await (await fetch('http://127.0.0.1:9333/json/list')).json(); const p = list.find(t => t.type === 'page'); if (p) return p.webSocketDebuggerUrl; } catch (e) {}
    await sleep(200);
  }
  throw new Error('크롬 연결 실패');
}
function send(method, params = {}) {
  return new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
}
async function js(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error('JS 오류: ' + JSON.stringify(r.result.exceptionDetails));
  return r.result.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(r.result.data, 'base64'));
}
async function waitFor(expr, ms = 8000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await js(expr)) return; await sleep(100); }
  throw new Error('기다림 초과: ' + expr);
}
async function waitImg() { await waitFor(`[...document.images].every(i => i.complete)`); await sleep(150); }
async function tapAt(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await sleep(150);
}
async function center(sel, i = 0) {
  return js(`(() => { const r = document.querySelectorAll(${JSON.stringify(sel)})[${i}].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
}
async function tap(sel, i = 0) { const [x, y] = await center(sel, i); await tapAt(x, y); }
async function tapText(text) {
  const [x, y] = await js(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await tapAt(x, y);
}
async function drag(x, y, dx, dy) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  for (let k = 1; k <= 8; k++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx * k / 8, y: y + dy * k / 8, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + dx, y: y + dy, button: 'left', clickCount: 1 });
  await sleep(200);
}
const cur = () => js('cur');
let fails = 0;
async function expect(label, cond) { const ok = await js(cond); console.log((ok ? '  통과 ' : '  실패 ') + label); if (!ok) fails++; }
const msg = () => js(`document.getElementById('msg').textContent`);

try {
  ws = new WebSocket(await connect());
  await new Promise(r => ws.onopen = r);
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
    if (m.method === 'Network.requestWillBeSent') hosts.add(new URL(m.params.request.url).host);
  };
  await send('Runtime.enable'); await send('Network.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: process.argv[3] || 'http://localhost:8765/index.html' });   // 두 번째 값: 올린 주소 검사
  await waitFor(`typeof cur !== 'undefined' && document.querySelector('.hot')`); await waitImg();

  console.log('1. 홈 → 검색 → 입력 → 결과');
  await shot('01_홈');
  await tapAt(195, 450);
  await expect('빈 곳 누르면 안내', `document.getElementById('msg').textContent.includes('빨간 테두리')`);
  await tap('.hot'); await waitImg(); await shot('02_검색');
  await expect('최근 이력은 더미 장소만', `!document.body.textContent.includes('동근빌라') && document.body.textContent.includes('행복전통시장')`);
  await tap('.hot'); await waitImg();
  await expect('입력칸 자동 포커스', `document.activeElement.tagName === 'INPUT'`);
  await tap('.hot');
  await expect('빈 값 검색 안내', `document.getElementById('msg').textContent.includes('먼저 입력')`);
  await send('Input.insertText', { text: '구로구청' });
  await shot('03_입력');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await waitFor(`cur === 'results' || document.getElementById('msg').classList.contains('warn')`, 15000);
  console.log('  검색 결과 화면: ' + (await cur()) + ' / 안내: ' + (await msg()));
  if (await cur() !== 'results') throw new Error('검색 결과가 나오지 않음');
  await waitImg(); await shot('04_결과');
  await expect('결과 상단에 검색어', `document.querySelector('.qtext').textContent === '구로구청'`);
  console.log('  결과 목록: ' + JSON.stringify(await js(`st.results.map(p => p.이름 + ' | ' + p.주소)`)));

  console.log('2. 도착지 지도 → 장소 상세 → 탑승 위치 → 호출');
  await tap('.item'); await waitImg(); await sleep(2500); await shot('05_도착지지도');
  const before = await js('st.dest.이름');
  await js('window.__lat = st.dest.lat');
  await drag(195, 300, -90, -60); await sleep(4000);
  await expect('지도를 밀면 핀 위치(좌표) 바뀜', `st.dest.lat !== window.__lat`);
  console.log(`  밀기 전 "${before}" → 밀기 후 "${await js('st.dest.이름')}" / ${await js('st.dest.주소')}`);
  await expect('지도 출처 표기 보임', `document.querySelector('.leaflet-control-attribution').textContent.includes('OpenStreetMap')`);
  await shot('06_도착지지도_밀고난뒤');
  await tap('.hot'); await waitImg(); await shot('07_장소상세');
  await expect('장소 상세에 고른 이름', `document.querySelector('.title').textContent === st.dest.이름`);
  await tap('.wrongzone', 0);
  await expect('블루파트너스 누르면 안내, 화면 그대로', `cur === 'detail' && document.getElementById('msg').textContent.includes('일반호출')`);
  await tap('.hot'); await waitImg(); await sleep(2500); await shot('08_탑승위치');
  await drag(195, 300, 40, 40); await sleep(300);
  await tap('.hot'); await waitImg(); await sleep(3000); await shot('09_호출');
  await expect('호출 화면 지도에 도로를 따라 그린 길 (직선 아님)', `document.querySelector('.leaflet-overlay-pane path').getAttribute('d').split('L').length > 3`);
  await expect('호출 화면 상단 출발 › 도착', `document.querySelector('.route').textContent === '선택한 탑승 위치›' + st.dest.이름`);
  await tap('.wrongzone', 0);
  await expect('결제 전 호출하기 누르면 안내', `cur === 'call' && document.getElementById('msg').textContent.includes('결제수단')`);

  console.log('3. 결제수단 → 호출하기 → 배차');
  await tap('.hot'); await waitImg(); await sleep(1500); await shot('10_결제시트');
  const [cx, cy] = await center('.hot'); await drag(cx + 60, cy, -120, 0); await waitImg();
  await expect('카드 밀면 직접 결제 카드', `cur === 'pay2'`);
  await shot('11_직접결제카드');
  await tap('.hot'); await waitImg(); await shot('12_직접결제선택');
  await tap('.hot'); await waitImg(); await shot('13_호출_직접결제');
  await tap('.hot'); await shot('14_배차완료');
  await expect('배차 완료', `cur === 'dispatched'`);

  console.log('4. 호출 취소 연습');
  await tapText('호출 취소'); await shot('15_취소확인');
  await tapText('아니요, 계속 기다릴게요');
  await expect('아니요 → 배차 완료로', `cur === 'dispatched'`);
  await tapText('호출 취소'); await tapText('네, 취소할래요'); await shot('16_취소완료');
  await tapText('다시 불러보기');
  await expect('다시 불러보기 → 호출 화면', `cur === 'call'`);
  await tapText('← 뒤로');
  await expect('뒤로 → 직전 화면', `cur === 'cancelled'`);
  await tapText('처음으로');
  await expect('처음으로 → 홈, 입력값 초기화', `cur === 'home' && st.query === '' && st.dest === null && hist.length === 0`);

  console.log('5. 최근 이력으로 끝까지 (카드는 탭으로)');
  await waitImg();
  await tap('.hot'); await waitImg();
  await tap('.card', 0); await waitImg();
  await expect('최근 이력 → 바로 도착지 지도', `cur === 'dest' && st.dest.이름 === '행복전통시장'`);
  for (const s of ['detail', 'pickup', 'call', 'pay1', 'pay2', 'pay3', 'call2', 'dispatched']) { await tap('.hot'); await waitImg(); if (await cur() !== s) { console.log('  실패 ' + s + ' 로 못 감 (지금 ' + await cur() + ')'); fails++; break; } }
  await tapText('연습 끝내기'); await shot('17_연습완료');
  await expect('연습 완료', `cur === 'done'`);
  await tapText('다시 연습하기');
  await expect('다시 연습하기 → 홈', `cur === 'home'`);

  console.log('6. 보낸 요청이 간 곳: ' + [...hosts].join(', '));
  if ([...hosts].some(h => /kakao|daum/.test(h))) { console.log('  실패 카카오로 요청이 나감'); fails++; } else console.log('  통과 카카오·결제 쪽 요청 없음');
  console.log('콘솔 오류 ' + errors.length + '개' + (errors.length ? ': ' + errors.join(' / ') : ''));
  if (errors.length) fails++;
} catch (e) {
  console.log('중단: ' + e.message); fails++;
  try { await shot('99_중단화면'); } catch (_) {}
} finally {
  console.log(fails ? `\n실패 ${fails}개` : '\n모두 통과');
  chrome.kill(); server.close();
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} process.exit(fails ? 1 : 0); }, 500);
}
