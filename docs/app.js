'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPE = { S: '매매', J: '전세', W: '월세' };
const RATE = 0.055; // 월세 비교용 보증금 전환율(연)

const S = { complexes: new Map(), deals: [], byId: new Map(), type: 'S', chgType: 'S', band: 0, sel: null, req: 0, detail: null, radius: 500, cat: '', q: '' };

/* ---------- 데이터 읽기 (로컬 서버 또는 공개용 정적 파일) ---------- */
const STATIC = !!window.STATIC;
async function getJson(url) {
  const r = await fetch(url);
  const x = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(x.error);
  return x;
}
let storesPromise;
function meters(a, b, c, d) {
  const p = Math.PI / 180;
  return Math.round(Math.hypot((d - b) * p * Math.cos((a + c) / 2 * p), (c - a) * p) * 6371000);
}
async function getComplex(id) {
  if (!STATIC) return getJson('api/complex?id=' + encodeURIComponent(id));
  storesPromise ||= getJson('data/stores.json').catch(e => { storesPromise = null; throw e; });
  const file = id.replace(/[^\w-]/g, ch => '_' + ch.charCodeAt(0).toString(16));
  const [x, stores] = await Promise.all([getJson(`data/c/${file}.json`), storesPromise]);
  if (x.pos && x.commerce) {
    x.commerce.stores = stores.map(s => [...s, meters(x.pos.lat, x.pos.lon, s[5], s[6])])
      .filter(s => s[7] <= 1000).sort((a, b) => a[7] - b[7]);
  }
  return x;
}

/* ---------- 표시 형식 ---------- */
function money(man) {
  man = Math.round(man);
  const eok = Math.floor(man / 10000), rest = man % 10000;
  if (!eok) return `${rest.toLocaleString()}만`;
  return `${eok}억${rest ? ' ' + rest.toLocaleString() : ''}`;
}
const price = d => d.t === 'W' ? `${money(d.p)} / ${d.m.toLocaleString()}만` : money(d.p);
const py = a => (a / 3.3058).toFixed(1);
const dist = m => m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`;
const walk = m => Math.max(1, Math.round(m * 1.3 / 67));
const pct = v => v == null ? '<span class="muted">-</span>'
  : `<span class="${v > 0.05 ? 'up' : v < -0.05 ? 'down' : ''}">${v > 0.05 ? '▲' : v < -0.05 ? '▼' : ''} ${Math.abs(v).toFixed(1)}%</span>`;
const fmtDay = s => /^\d{8}$/.test(s) ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6)}` : '';

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function monthsAgo(n) {
  const d = new Date(S.asOf || Date.now()), day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() - n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return iso(d);
}

/* 비교용 ㎡당 가격 (월세는 보증금 환산 월세) */
const unit = d => (d.t === 'W' ? d.m + d.p * RATE / 12 : d.p) / d.a;
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/* 같은 단지·같은 면적끼리 최근 구간과 n개월 전 구간의 평균을 비교 */
const chgCache = new Map();
function changes(type) {
  if (chgCache.has(type)) return chgCache.get(type);
  const windows = [1, 3, 6, 12].map(n => {
    const w = n === 1 ? 1 : 3;
    return { n, curFrom: monthsAgo(w), oldTo: monthsAgo(n), oldFrom: monthsAgo(n + w) };
  });
  const groups = new Map();
  for (const d of S.deals) {
    if (d.t !== type || !d.a) continue;
    const k = `${d.id}|${Math.round(d.a)}`;
    let g = groups.get(k);
    if (!g) groups.set(k, g = { id: d.id, list: [] });
    g.list.push(d);
  }
  const perId = new Map(), market = windows.map(() => []);
  for (const g of groups.values()) {
    windows.forEach((w, i) => {
      const cur = g.list.filter(d => d.d > w.curFrom).map(unit);
      const old = g.list.filter(d => d.d > w.oldFrom && d.d <= w.oldTo).map(unit);
      if (!cur.length || !old.length) return;
      const v = (mean(cur) / mean(old) - 1) * 100, weight = Math.min(cur.length, old.length);
      market[i].push(v);
      let r = perId.get(g.id);
      if (!r) perId.set(g.id, r = windows.map(() => [0, 0]));
      r[i][0] += v * weight; r[i][1] += weight;
    });
  }
  const res = {
    market: market.map(a => a.length >= 5 ? { v: median(a), n: a.length } : null),
    perId: new Map([...perId].map(([id, r]) => [id, r.map(([s, w]) => w ? s / w : null)])),
  };
  chgCache.set(type, res);
  return res;
}

/* ---------- TOP 10 ---------- */
function ranking() {
  const from = monthsAgo(+$('#period').value), band = $('#areaBand').value, dong = $('#dong').value;
  const [lo, hi] = band ? band.split('-').map(Number) : [0, 9999];
  const better = (a, b) => S.type === 'W' ? (a.m - b.m || a.p - b.p) : a.p - b.p;
  const best = new Map(), count = new Map();
  for (const d of S.deals) {
    if (d.t !== S.type || d.d <= from || d.a <= lo || d.a > hi) continue;
    if (dong && S.complexes.get(d.id).dong !== dong) continue;
    count.set(d.id, (count.get(d.id) || 0) + 1);
    if (!best.has(d.id) || better(d, best.get(d.id)) > 0) best.set(d.id, d);
  }
  return [...best.values()].sort((a, b) => better(b, a)).slice(0, 10).map(d => ({ d, count: count.get(d.id) }));
}

function renderRank(autoSelect = true) {
  const rows = ranking();
  $('#rank').innerHTML = rows.length ? `<table><thead><tr><th>순위</th><th>단지</th><th class="n">${S.type === 'W' ? '보증금 / 월세' : TYPE[S.type] + '가'}</th><th class="n">전용</th><th class="n">계약일</th></tr></thead><tbody>${
    rows.map(({ d, count }, i) => {
      const c = S.complexes.get(d.id);
      return `<tr class="pick" data-id="${esc(d.id)}"><td><span class="badge ${i < 3 ? 'top' : ''}">${i + 1}</span></td>
        <td><button class="linkbtn">${esc(c.name)}</button><div class="muted small">${esc(c.dong)} · ${c.build}년 · ${count}건</div></td>
        <td class="n"><b>${price(d)}</b></td><td class="n">${d.a.toFixed(0)}㎡<div class="muted small">${d.f}층</div></td><td class="n small">${d.d.slice(2)}</td></tr>`;
    }).join('')}</tbody></table>` : '<p class="loading">조건에 맞는 거래가 없습니다.</p>';
  $('#rankNote').textContent = S.type === 'W'
    ? '단지별 가장 높은 월세 1건 기준 순위입니다(월세가 같으면 보증금 순). 단위: 원'
    : `단지별 최고 거래 1건 기준 순위입니다. 계약 해제 건은 제외${S.type === 'J' ? ', 갱신계약 포함' : ''}.`;
  if (autoSelect && rows.length) select(rows[0].d.id);
  else markSelected();
}
const markSelected = () => document.querySelectorAll('tr.pick').forEach(tr => tr.classList.toggle('on', tr.dataset.id === S.sel));

/* ---------- 지도 ---------- */
let map, marker, rings, layer;
function initMap() {
  if (!window.L) { $('#map').innerHTML = '<p class="loading">지도 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하세요.</p>'; return; }
  map = L.map('map', { scrollWheelZoom: false }).setView([37.7381, 127.0337], 13);
  tiles().addTo(map);
  rings = L.layerGroup().addTo(map);
  layer = L.layerGroup().addTo(map);
}
const tiles = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' });

function showOnMap(c, pos) {
  if (!map) return;
  rings.clearLayers(); layer.clearLayers();
  if (marker) { marker.remove(); marker = null; }
  $('#mapName').textContent = `${c.dong} ${c.name}`;
  if (!pos) { $('#mapNote').textContent = '이 단지의 위치를 찾지 못했습니다.'; return; }
  const ll = [pos.lat, pos.lon];
  map.setView(ll, 16);
  marker = L.marker(ll).addTo(map).bindPopup(`<b>${esc(c.name)}</b><br>${esc(c.dong)} ${esc(c.jibun)}`).openPopup();
  L.circle(ll, { radius: 500, color: '#2a78d6', weight: 1, fillOpacity: 0.04 }).addTo(rings);
  const q = encodeURIComponent(`의정부시 ${c.dong} ${c.jibun} ${c.name}`);
  $('#mapNote').innerHTML = `위치 정확도: ${esc(pos.accuracy)} · 파란 원 = 반경 500m ·
    <a target="_blank" rel="noopener" href="https://map.naver.com/p/search/${q}">네이버지도</a> ·
    <a target="_blank" rel="noopener" href="https://map.kakao.com/link/search/${q}">카카오맵</a>`;
}
function dot(p, label) {
  return L.circleMarker([p.lat, p.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#eb6834', fillOpacity: 1 })
    .bindTooltip(esc(label)).addTo(layer);
}
function focusPlace(p, label) {
  if (!map || !S.detail?.pos) return;
  layer.clearLayers();
  dot(p, label).openTooltip();
  map.fitBounds([[p.lat, p.lon], [S.detail.pos.lat, S.detail.pos.lon]], { padding: [50, 50], maxZoom: 17 });
  showMapCard();
}
const isPhone = () => matchMedia('(max-width: 900px)').matches;
const showMapCard = () => $(isPhone() ? '.mapcard' : '#top10').scrollIntoView();

/* ---------- 단지 선택 ---------- */
async function select(id, scroll) {
  S.sel = id;
  const req = ++S.req, c = S.complexes.get(id);
  markSelected();
  S.band = null; S.cat = ''; S.q = ''; S.detail = null;
  $('#mapName').textContent = `${c.dong} ${c.name}`;
  renderDetail(c, null);
  $('#infra').innerHTML = '<h2>주변 생활인프라</h2><p class="loading">불러오는 중…</p>';
  $('#commerce').innerHTML = '<h2>주변 상권정보</h2><p class="loading">불러오는 중… (처음 한 번은 1분 정도 걸릴 수 있습니다)</p>';
  if (scroll) showMapCard();
  try {
    const x = await getComplex(id);
    if (req !== S.req) return;
    S.detail = x;
    showOnMap(c, x.pos);
    renderDetail(c, x);
    renderInfra(x);
    renderCommerce(x);
  } catch (e) {
    if (req !== S.req) return;
    $('#infra').innerHTML = `<h2>주변 생활인프라</h2><p class="notice">불러오지 못했습니다: ${esc(e.message)}</p>`;
    $('#commerce').innerHTML = '<h2>주변 상권정보</h2>';
  }
}

/* ---------- 상세 정보 ---------- */
const row = (k, v) => v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : '';

function renderDetail(c, x) {
  const deals = S.byId.get(c.id) || [];
  const yearAgo = monthsAgo(12);
  const last = t => deals.find(d => d.t === t);
  const tile = (t, label) => {
    const d = last(t);
    return `<div class="tile"><span>최근 ${label}</span><b>${d ? price(d) : '-'}</b><small>${d ? `${d.d} · ${d.a.toFixed(0)}㎡ · ${d.f}층` : '16개월 내 거래 없음'}</small></div>`;
  };
  // 면적별 시세
  const bands = new Map();
  for (const d of deals) {
    const k = Math.floor(d.a);
    if (!bands.has(k)) bands.set(k, []);
    bands.get(k).push(d);
  }
  const keys = [...bands.keys()].sort((a, b) => a - b);
  if (!keys.includes(S.band)) S.band = keys.reduce((a, b) => (bands.get(b).length > (bands.get(a)?.length || 0) ? b : a), keys[0]);
  const avg = (list, t, f) => { const v = list.filter(d => d.t === t && d.d > yearAgo); return v.length ? mean(v.map(f)) : null; };
  const areaRows = keys.map(k => {
    const l = bands.get(k), a = mean(l.map(d => d.a));
    const s = avg(l, 'S', d => d.p), j = avg(l, 'J', d => d.p), wp = avg(l, 'W', d => d.p), wm = avg(l, 'W', d => d.m);
    return `<tr><td>${a.toFixed(1)}㎡ <span class="muted">(전용 ${py(a)}평)</span></td>
      <td class="n">${s ? money(s) : '-'}</td><td class="n">${s ? money(s / (a / 3.3058)) : '-'}</td>
      <td class="n">${j ? money(j) : '-'}</td><td class="n">${s && j ? Math.round(j / s * 100) + '%' : '-'}</td>
      <td class="n">${s && j ? money(s - j) : '-'}</td><td class="n">${wp != null ? `${money(wp)} / ${Math.round(wm)}만` : '-'}</td></tr>`;
  }).join('');

  const reg = x?.register, k = x?.kapt?.status === 'ok' ? x.kapt : null, m = x?.manual || {};
  const kb = k?.basic || {}, kd = k?.detail || {};
  const households = reg?.households || +kb.kaptdaCnt || 0;
  const parking = +kd.kaptdPcnt + +kd.kaptdPcntu || reg?.parking || 0;
  const approval = fmtDay(reg?.useApproval || '') || fmtDay(kb.kaptUsedate || '');
  const sales12 = deals.filter(d => d.t === 'S' && d.d > yearAgo).length;

  const info = [
    row('주소', `의정부시 ${esc(c.dong)} ${esc(c.jibun)}`),
    row('도로명주소', esc(c.road)),
    row('준공일(사용승인)', approval || `${c.build}년 (건축연도)`),
    row('입주일', m.moveIn ? esc(m.moveIn) : approval ? `${approval.slice(0, 7)} 이후 <span class="muted small">(사용승인 기준 추정)</span>` : '확인 필요'),
    row('연차', `${new Date().getFullYear() - c.build}년차`),
    row('세대수', households ? `${households.toLocaleString()}세대` : x ? '확인 필요' : '조회 중…'),
    row('동수 / 최고층', reg?.buildings ? `${reg.buildings}개동 / ${reg.topFloor || '-'}층${reg.basement ? ` (지하 ${reg.basement}층)` : ''}` : ''),
    row('주차대수', parking ? `${parking.toLocaleString()}대${households ? ` (세대당 ${(parking / households).toFixed(2)}대)` : ''}` : x ? '대장에 미기재' : '조회 중…'),
    row('관리비', m.fee ? esc(m.fee) : STATIC ? '문의' : '미등록 <span class="muted small">(아래에서 입력)</span>'),
    row('승강기', reg?.elevators ? `${reg.elevators}대` : ''),
    row('용적률 / 건폐율', reg?.floorRatio || reg?.coverage ? `${reg.floorRatio ? reg.floorRatio.toFixed(1) + '%' : '-'} / ${reg.coverage ? reg.coverage.toFixed(1) + '%' : '-'}` : ''),
    row('대지면적', reg?.siteArea ? `${Math.round(reg.siteArea).toLocaleString()}㎡` : ''),
    row('연면적', reg?.totalArea ? `${Math.round(reg.totalArea).toLocaleString()}㎡` : ''),
    row('세대당 대지지분(평균)', reg?.siteArea && households ? `${(reg.siteArea / households).toFixed(1)}㎡ (${py(reg.siteArea / households)}평)` : ''),
    row('구조', esc(reg?.structure || '')),
    row('착공일', fmtDay(reg?.startDay || '')),
    row('사업(건축)허가일', fmtDay(reg?.permitDay || '')),
    row('난방방식', esc(kb.codeHeatNm || '')),
    row('시공사', esc(kb.kaptBcompany || '')),
    row('관리방식', esc(kb.codeMgrNm || '')),
    row('복도유형', esc(kb.codeHallNm || '')),
    row('CCTV', kd.kaptdCccnt ? `${esc(kd.kaptdCccnt)}대` : ''),
    row('거래 회전율(1년 매매)', households && sales12 ? `${sales12}건 (${(sales12 / households * 100).toFixed(1)}%)` : `${sales12}건`),
  ].join('');

  const community = [
    ...String(kd.welfareFacility || '').split(/[,/]/),
    ...String(m.community || '').split(/[,/]/),
  ].map(s => s.trim()).filter(Boolean);
  const annex = reg?.annex || [];

  $('#detail').innerHTML = `
    <div class="bar"><h2>${esc(c.name)} <span class="muted">${esc(c.dong)}</span></h2><div class="outbtns"><button type="button" class="btn" data-out="print">🖨 인쇄</button><button type="button" class="btn primary" data-out="pdf">📄 PDF 저장</button></div></div>
    <div class="tiles">${tile('S', '매매')}${tile('J', '전세')}${tile('W', '월세')}
      <div class="tile"><span>최근 1년 거래</span><b>${deals.filter(d => d.d > yearAgo).length}건</b><small>매매 ${sales12} · 전월세 ${deals.filter(d => d.t !== 'S' && d.d > yearAgo).length}</small></div></div>
    <h3>단지 정보</h3><dl class="info">${info}</dl>
    <h3>커뮤니티·부대시설</h3>
    ${community.length ? `<div class="chips">${community.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
    ${annex.length ? `<p class="small muted">건축물대장에 기재된 부대시설</p><div class="chips">${annex.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
    ${!community.length && !annex.length ? `<p class="muted">${x ? `확인된 시설 정보가 없습니다. ${STATIC ? '중개사무소로 문의해 주세요.' : '아래에서 직접 입력할 수 있습니다.'}` : '조회 중…'}</p>` : ''}
    ${!STATIC && x && x.kapt?.status === 'unavailable' ? '<p class="notice">난방·시공사·커뮤니티 상세는 공공데이터포털에서 <b>공동주택 단지 목록제공 서비스</b>와 <b>공동주택 기본 정보제공 서비스</b>를 추가로 활용신청하면 자동으로 표시됩니다. 관리비는 <a href="https://www.k-apt.go.kr/" target="_blank" rel="noopener">K-apt</a>에서 확인해 아래에 입력하세요.</p>' : ''}
    ${x?.warnings?.length ? `<p class="notice">${x.warnings.map(esc).join('<br>')}</p>` : ''}
    ${x && !STATIC ? `<details><summary>✏️ 관리비·입주일·커뮤니티 직접 입력 (중개사무소용)</summary>
      <form class="manual" id="manualForm">
        <label for="f_fee">관리비</label><input id="f_fee" name="fee" value="${esc(m.fee)}" placeholder="예: 84㎡ 월평균 22만원 (2026년 10월)">
        <label for="f_in">입주일</label><input id="f_in" name="moveIn" value="${esc(m.moveIn)}" placeholder="예: 2021년 3월">
        <label for="f_com">커뮤니티</label><input id="f_com" name="community" value="${esc(m.community)}" placeholder="쉼표로 구분: 피트니스, 작은도서관, 골프연습장">
        <label for="f_memo">중개사 메모</label><textarea id="f_memo" name="memo" rows="2">${esc(m.memo)}</textarea>
        <span></span><div><button class="btn primary">저장</button> <span id="saved" class="muted"></span></div>
      </form></details>` : ''}
    ${m.memo ? `<p class="notice"><b>중개사 메모</b> ${esc(m.memo)}</p>` : ''}
    <h3>면적별 시세 <span class="muted">(최근 1년 평균)</span></h3>
    <div class="scroll"><table><thead><tr><th>전용면적</th><th class="n">매매</th><th class="n">전용 평당가</th><th class="n">전세</th><th class="n">전세가율</th><th class="n">갭(매매-전세)</th><th class="n">월세(보증금/월)</th></tr></thead><tbody>${areaRows}</tbody></table></div>
    <h3>거래 가격 추이</h3>
    <div class="tabs" id="bandTabs">${keys.map(v => `<button data-b="${v}" class="${v === S.band ? 'on' : ''}">${v}㎡</button>`).join('')}</div>
    <div id="priceChart" class="chart"></div>
    <h3>거래 내역</h3>
    <div class="scroll"><table><thead><tr><th>계약일</th><th>구분</th><th class="n">금액</th><th class="n">전용</th><th class="n">층</th><th>비고</th></tr></thead><tbody>${
      deals.filter(d => Math.floor(d.a) === S.band).map(d => `<tr><td>${d.d}</td><td>${TYPE[d.t]}</td><td class="n">${price(d)}</td><td class="n">${d.a}㎡</td><td class="n">${d.f}</td><td class="muted">${esc(d.k)}</td></tr>`).join('')}</tbody></table></div>`;

  S.prices = bands.get(S.band) || [];
  drawPrices(S.prices);
  $('#bandTabs').onclick = e => { const b = e.target.closest('button'); if (b) { S.band = +b.dataset.b; renderDetail(c, x); } };
  const form = $('#manualForm');
  if (form) form.onsubmit = async e => {
    e.preventDefault();
    const r = await fetch('api/manual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id, ...Object.fromEntries(new FormData(form)) }) });
    if (!r.ok) { $('#saved').textContent = '저장 실패'; return; }
    x.manual = await r.json();
    if (S.sel === c.id) renderDetail(c, x);
  };
}

/* ---------- 차트 (SVG) ---------- */
function chart(el, { series, xLabels, xPos, yFmt, lines }) {
  const W = Math.max(280, el.clientWidth || 1000), narrow = W < 600;
  const H = narrow ? 220 : 260, L = narrow ? 44 : 70, R = narrow ? 18 : 16, T = 12, B = 26;
  const ys = series.flatMap(s => s.points.map(p => p.y));
  if (!ys.length) { el.innerHTML = '<p class="loading">표시할 거래가 없습니다.</p>'; return; }
  let min = Math.min(...ys), max = Math.max(...ys);
  const pad = (max - min) * 0.12 || max * 0.05 || 1;
  min -= pad; max += pad;
  const X = v => L + v * (W - L - R), Y = v => T + (max - v) / (max - min) * (H - T - B);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img">`;
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4;
    svg += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e3e2dd"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${yFmt(v)}</text>`;
  }
  xLabels.forEach((t, i) => (!narrow || i % 2 === 0) && (svg += `<text x="${X(xPos[i])}" y="${H - 8}" text-anchor="middle">${t}</text>`));
  const pts = [];
  for (const s of series) {
    if (lines) svg += `<polyline fill="none" stroke="${s.color}" stroke-width="2" points="${s.points.map(p => `${X(p.x)},${Y(p.y)}`).join(' ')}"/>`;
    for (const p of s.points) {
      svg += `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="4" fill="${s.color}" stroke="#fcfcfb" stroke-width="1.5"/>`;
      pts.push({ x: X(p.x), y: Y(p.y), tip: p.tip });
    }
  }
  el.innerHTML = (series.length > 1 ? `<div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join('')}</div>` : '') + svg + '</svg><div class="tip" hidden></div>';
  const node = el.querySelector('svg'), tip = el.querySelector('.tip');
  node.onpointermove = e => {
    const r = node.getBoundingClientRect(), k = W / r.width;
    const mx = (e.clientX - r.left) * k, my = (e.clientY - r.top) * k;
    let best, bd = 900;
    for (const p of pts) { const d = (p.x - mx) ** 2 + (p.y - my) ** 2; if (d < bd) { bd = d; best = p; } }
    tip.hidden = !best;
    if (!best) return;
    tip.innerHTML = best.tip;
    const box = el.getBoundingClientRect(), px = best.x / k + r.left - box.left;
    tip.style.left = `${Math.min(px + 10, box.width - tip.offsetWidth - 4)}px`;
    tip.style.top = `${best.y / k + r.top - box.top - 40}px`;
  };
  node.onpointerleave = () => tip.hidden = true;
}

function drawPrices(list) {
  const start = new Date(monthsAgo(15)).getTime(), span = Date.now() - start;
  const xOf = d => Math.min(1, Math.max(0, (new Date(d).getTime() - start) / span));
  const series = [['S', '매매', '#2a78d6'], ['J', '전세', '#eb6834']].map(([t, name, color]) => ({
    name, color,
    points: list.filter(d => d.t === t && new Date(d.d).getTime() >= start)
      .map(d => ({ x: xOf(d.d), y: d.p, tip: `${d.d} · ${name} <b>${money(d.p)}</b> · ${d.f}층` })),
  }));
  const ticks = [15, 12, 9, 6, 3, 0].map(monthsAgo);
  chart($('#priceChart'), { series, xLabels: ticks.map(t => t.slice(2, 7)), xPos: ticks.map(xOf), yFmt: v => (v / 10000).toFixed(1) + '억', lines: false });
}

/* ---------- 생활인프라 ---------- */
function renderInfra(x) {
  const el = $('#infra');
  if (!x.infra.length) { el.innerHTML = '<h2>주변 생활인프라</h2><p class="notice">주변시설 정보를 불러오지 못했습니다. 잠시 후 다시 선택해 주세요.</p>'; return; }
  const first = t => x.infra.find(g => g.title === t)?.list[0];
  const tile = (label, p) => `<div class="tile"><span>${label}</span><b>${p ? dist(p.dist) : '-'}</b><small>${p ? `${esc(p.name || '이름 미등록')} · 도보 약 ${walk(p.dist)}분` : '정보 없음'}</small></div>`;
  el.innerHTML = `<div class="bar"><h2>주변 생활인프라</h2><span class="muted small">항목을 누르면 위 지도에 표시됩니다</span></div>
    <div class="tiles">${tile('가장 가까운 역', first('지하철·경전철역'))}${tile('버스정류장', first('버스정류장'))}${tile('초등학교', first('초등학교'))}${tile('대형마트·백화점', first('대형마트·백화점'))}${tile('공원', first('공원'))}</div>
    <h3>분야별 가까운 시설</h3>
    <div class="grid4">${x.infra.map((g, i) => `<div class="poi"><h4><span>${g.icon} ${g.title}</span><span class="muted small">${dist(g.radius)} 내 ${g.within}곳</span></h4>
      <ol>${g.list.map((p, j) => `<li data-g="${i}" data-i="${j}" tabindex="0"><span>${esc(p.name || '이름 미등록')}</span><span>${dist(p.dist)} · ${walk(p.dist)}분</span></li>`).join('') || '<li class="muted">지도에 등록된 곳 없음</li>'}</ol></div>`).join('')}</div>
    <p class="muted small">거리는 단지 대표지점에서의 직선거리, 도보시간은 직선거리×1.3, 분속 67m로 추정한 값입니다. OpenStreetMap에 등록되지 않은 시설은 빠질 수 있으며, 통학구역(배정학교)은 교육청에서 확인하세요.</p>`;
  el.onclick = e => {
    const li = e.target.closest('li[data-g]');
    if (!li) return;
    const p = x.infra[li.dataset.g].list[li.dataset.i];
    focusPlace(p, `${p.name || x.infra[li.dataset.g].title} (${dist(p.dist)})`);
  };
  el.onkeydown = e => { if (e.key === 'Enter') e.target.click(); };
}

/* ---------- 상권 ---------- */
const storeHas = (s, re) => re.test(`${s[1]} ${s[2]} ${s[3]}`);
const STORE_GROUPS = [
  ['음식점', s => s[1] === '음식'], ['카페', s => /카페|비알코올/.test(s[2] + s[3])], ['편의점', s => s[3] === '편의점'],
  ['학원·교습', s => s[1] === '교육'], ['병·의원', s => storeHas(s, /병원|의원/) && !storeHas(s, /동물/)], ['약국', s => s[3] === '약국'],
  ['미용실·뷰티', s => storeHas(s, /미용|네일|피부/)], ['부동산', s => storeHas(s, /부동산/) && storeHas(s, /중개/)],
];
const BRANDS = ['스타벅스', '투썸플레이스', '메가엠지씨커피|메가커피', '이디야', '컴포즈커피', '맥도날드', '버거킹', '롯데리아', '맘스터치', '파리바게뜨|파리바게트', '뚜레쥬르', '배스킨라빈스', '올리브영', '다이소', 'GS25|지에스25', 'CU|씨유', '세븐일레븐', '이마트24'];

function count(list, i) {
  const m = new Map();
  for (const s of list) m.set(s[i], (m.get(s[i]) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}
const bars = (data, total) => {
  const max = data[0]?.[1] || 1;
  return data.map(([k, v]) => `<div class="hbar" title="${esc(k)} ${v}곳 (${(v / total * 100).toFixed(1)}%)"><span>${esc(k)}</span><span><i style="width:${v / max * 100}%"></i></span><em>${v.toLocaleString()}곳</em></div>`).join('');
};

function renderCommerce(x) {
  const el = $('#commerce'), cm = x.commerce;
  if (!cm) { el.innerHTML = '<h2>주변 상권정보</h2><p class="notice">상권정보를 불러오지 못했습니다.</p>'; return; }
  const list = cm.stores.filter(s => s[7] <= S.radius);
  const n500 = cm.stores.filter(s => s[7] <= 500).length;
  const ratio = cm.cityMid500 ? n500 / cm.cityMid500 : 0;
  const grade = ratio >= 1.5 ? '매우 발달' : ratio >= 1 ? '중간 이상' : ratio >= 0.5 ? '중간 이하' : '주거 중심(점포 적음)';
  const brands = BRANDS.map(b => {
    const re = new RegExp(`^(${b})`, 'i');
    const found = cm.stores.filter(s => re.test(s[0].replace(/\s/g, '')));
    return { name: b.split('|')[0], near: found[0], n: found.filter(s => s[7] <= S.radius).length };
  });
  const cats = count(list, 1);
  if (S.cat && !cats.some(([k]) => k === S.cat)) S.cat = '';

  el.innerHTML = `<div class="bar"><h2>주변 상권정보</h2><div class="tabs" id="radiusTabs">${[300, 500, 1000].map(r => `<button data-r="${r}" class="${r === S.radius ? 'on' : ''}">반경 ${dist(r)}</button>`).join('')}</div></div>
    <div class="tiles">
      <div class="tile"><span>총 점포 수</span><b>${list.length.toLocaleString()}곳</b><small>반경 ${dist(S.radius)}</small></div>
      <div class="tile"><span>상권 수준 (500m 기준)</span><b>${grade}</b><small>${n500}곳 · 단지 중앙값 ${cm.cityMid500}곳의 ${ratio.toFixed(1)}배</small></div>
      <div class="tile"><span>점포 밀도</span><b>${Math.round(list.length / (Math.PI * (S.radius / 1000) ** 2)).toLocaleString()}</b><small>곳 / ㎢</small></div>
      ${STORE_GROUPS.map(([name, f]) => { const v = list.filter(f); return `<div class="tile"><span>${name}</span><b>${v.length.toLocaleString()}곳</b><small>${v[0] ? '가장 가까운 곳 ' + dist(v[0][7]) : '-'}</small></div>`; }).join('')}
    </div>
    <div class="cols">
      <div><h3>업종 대분류</h3>${bars(cats, list.length)}</div>
      <div><h3>업종 중분류 TOP 10</h3>${bars(count(list, 2).slice(0, 10), list.length)}</div>
      <div><h3>세부업종 TOP 10</h3>${bars(count(list, 3).slice(0, 10), list.length)}</div>
    </div>
    <h3>주요 브랜드·프랜차이즈 <span class="muted">(반경 내 매장 수 · 1km 내 최근접)</span></h3>
    <div class="chips">${brands.map(b => `<span class="chip" ${b.near ? '' : 'style="opacity:.45"'}>${b.name} <b>${b.n}</b>${b.near ? ` · ${dist(b.near[7])}` : ''}</span>`).join('')}</div>
    <h3>점포 목록</h3>
    <div class="filters">
      <select id="storeCat"><option value="">전체 업종</option>${cats.map(([k, v]) => `<option value="${esc(k)}" ${k === S.cat ? 'selected' : ''}>${esc(k)} (${v})</option>`).join('')}</select>
      <input id="storeQ" placeholder="상호·업종 검색" value="${esc(S.q)}">
      <button class="btn" id="storeMap">지도에 표시</button>
    </div>
    <div class="scroll" id="storeList"></div>
    <p class="muted small">소상공인시장진흥공단 상가(상권)정보 ${esc(String(cm.ym).replace(/(\d{4})(\d{2})/, '$1년 $2월'))} 기준. 유동인구·매출 데이터는 포함되지 않습니다.</p>`;

  let shown = [];
  const table = () => {
    const q = S.q.trim().toLowerCase();
    shown = list.filter(s => (!S.cat || s[1] === S.cat) && (!q || `${s[0]} ${s[2]} ${s[3]}`.toLowerCase().includes(q)));
    $('#storeList').innerHTML = `<table><thead><tr><th>상호</th><th>업종</th><th class="n">층</th><th class="n">거리</th></tr></thead><tbody>${
      shown.slice(0, 200).map((s, i) => `<tr class="store pick" data-i="${i}"><td>${esc(s[0])}</td><td class="muted">${esc(s[2])} · ${esc(s[3])}</td><td class="n">${esc(s[4])}</td><td class="n">${dist(s[7])}</td></tr>`).join('')
    }</tbody></table>${shown.length > 200 ? `<p class="muted small">총 ${shown.length.toLocaleString()}곳 중 가까운 200곳 표시</p>` : ''}`;
  };
  table();
  $('#storeCat').onchange = e => { S.cat = e.target.value; table(); };
  $('#storeQ').oninput = e => { S.q = e.target.value; table(); };
  $('#radiusTabs').onclick = e => { const b = e.target.closest('button'); if (b) { S.radius = +b.dataset.r; renderCommerce(x); } };
  $('#storeList').onclick = e => {
    const tr = e.target.closest('tr.store');
    if (!tr) return;
    const s = shown[tr.dataset.i];
    focusPlace({ lat: s[5], lon: s[6] }, `${s[0]} (${dist(s[7])})`);
  };
  $('#storeMap').onclick = () => {
    if (!map || !x.pos) return;
    layer.clearLayers();
    shown.slice(0, 300).forEach(s => dot({ lat: s[5], lon: s[6] }, `${s[0]} · ${s[3]}`));
    map.setView([x.pos.lat, x.pos.lon], S.radius > 500 ? 15 : 16);
    showMapCard();
  };
}

/* ---------- 변동률 ---------- */
function renderChange() {
  const t = S.chgType, res = changes(t), names = ['1개월', '3개월', '6개월', '1년'];
  $('#marketTiles').innerHTML = res.market.map((m, i) => `<div class="tile"><span>의정부 ${TYPE[t]} · ${names[i]} 변동</span><b>${pct(m?.v)}</b><small>${m ? `비교 가능 ${m.n}개 평형 중앙값` : '표본 부족'}</small></div>`).join('');
  drawIndex();
  const sortIdx = ['1', '3', '6', '12'].indexOf($('#chgSort').value), dir = +$('#chgDir').value;
  const q = $('#chgSearch').value.trim();
  const rows = [...res.perId].filter(([id, v]) => v[sortIdx] != null && (!q || S.complexes.get(id).name.includes(q)))
    .sort((a, b) => (a[1][sortIdx] - b[1][sortIdx]) * dir);
  $('#chgTable').innerHTML = `<table><thead><tr><th>단지</th>${names.map(n => `<th class="n">${n}</th>`).join('')}</tr></thead><tbody>${
    rows.map(([id, v]) => { const c = S.complexes.get(id); return `<tr class="pick" data-id="${esc(id)}"><td><button class="linkbtn">${esc(c.name)}</button> <span class="muted small">${esc(c.dong)}</span></td>${v.map(p => `<td class="n">${pct(p)}</td>`).join('')}</tr>`; }).join('')
    || '<tr><td colspan="5" class="muted">비교할 거래가 없습니다.</td></tr>'}</tbody></table>`;
  $('#chgNote').textContent = `계산법: 같은 단지·같은 전용면적의 ㎡당 평균가를 비교합니다. 1개월은 최근 1개월과 그 직전 1개월, 3개월·6개월·1년은 최근 3개월 평균과 해당 기간 전 3개월 평균을 비교합니다.${t === 'W' ? ` 월세는 보증금을 연 ${RATE * 100}%로 환산해 더한 값입니다.` : ''} 거래가 적은 단지는 층·동 차이로 크게 보일 수 있고, 최근 달은 신고가 덜 끝났을 수 있습니다.`;
  markSelected();
}

function drawIndex() {
  // 월별 지수: 평형별 (해당월 ㎡당가 / 그 평형의 전체 평균) 중앙값 → 첫 달 = 100
  const now = new Date();
  const months = Array.from({ length: 13 }, (_, i) => iso(new Date(now.getFullYear(), now.getMonth() - 12 + i, 1)).slice(0, 7));
  const series = [['S', '매매', '#2a78d6'], ['J', '전세', '#eb6834'], ['W', '월세', '#1baf7a']].map(([t, name, color]) => {
    const g = new Map();
    for (const d of S.deals) {
      if (d.t !== t || !d.a) continue;
      const k = `${d.id}|${Math.round(d.a)}`;
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(d);
    }
    const byMonth = new Map();
    for (const l of g.values()) {
      if (l.length < 2) continue;
      const base = mean(l.map(unit));
      for (const d of l) {
        const m = d.d.slice(0, 7);
        if (!byMonth.has(m)) byMonth.set(m, []);
        byMonth.get(m).push(unit(d) / base);
      }
    }
    const raw = months.map(m => byMonth.has(m) ? median(byMonth.get(m)) : null);
    const base = raw.find(v => v != null);
    return {
      name, color,
      points: raw.map((v, i) => v == null ? null : { x: i / 12, y: v / base * 100, tip: `${months[i]} · ${name} <b>${(v / base * 100).toFixed(1)}</b> (${byMonth.get(months[i]).length}건)` }).filter(Boolean),
    };
  });
  const idx = [0, 2, 4, 6, 8, 10, 12];
  chart($('#indexChart'), { series, xLabels: idx.map(i => months[i].slice(2)), xPos: idx.map(i => i / 12), yFmt: v => v.toFixed(0), lines: true });
}

/* ---------- 건축연도 ---------- */
const AGE = [['5년 이내', 0, 5], ['10년 이내', 6, 10], ['15년 이내', 11, 15], ['15년 이상(초과)', 16, 999]];
let ageTab = 0;
function renderYears() {
  const y = new Date().getFullYear();
  const age = c => y - c.build;
  const all = [...S.complexes.values()].filter(c => c.build);
  $('#yearTabs').innerHTML = AGE.map(([n, lo, hi], i) => `<button data-a="${i}" class="${i === ageTab ? 'on' : ''}">${n} (${all.filter(c => age(c) >= lo && age(c) <= hi).length})</button>`).join('');
  const [, lo, hi] = AGE[ageTab], q = $('#yearSearch').value.trim();
  const from = monthsAgo(12);
  const rows = all.filter(c => age(c) >= lo && age(c) <= hi && (!q || c.name.includes(q) || c.dong.includes(q)))
    .sort((a, b) => b.build - a.build || a.name.localeCompare(b.name, 'ko'));
  $('#yearTable').innerHTML = `<table><thead><tr><th>단지</th><th class="n">건축연도</th><th class="n">최근 매매</th><th class="n">최근 전세</th><th class="n">최근 월세</th><th class="n">1년 거래</th></tr></thead><tbody>${
    rows.map(c => {
      const l = S.byId.get(c.id) || [];
      const cell = t => { const d = l.find(v => v.t === t); return d ? `${price(d)}<div class="muted small">${d.a.toFixed(0)}㎡</div>` : '-'; };
      return `<tr class="pick" data-id="${esc(c.id)}"><td><button class="linkbtn">${esc(c.name)}</button><div class="muted small">${esc(c.dong)}</div></td><td class="n">${c.build}<div class="muted small">${age(c)}년차</div></td><td class="n">${cell('S')}</td><td class="n">${cell('J')}</td><td class="n">${cell('W')}</td><td class="n">${l.filter(d => d.d > from).length}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="muted">해당 단지가 없습니다.</td></tr>'}</tbody></table>`;
  markSelected();
}

/* ---------- 시작 ---------- */
function bindTabs(sel, fn) {
  $(sel).addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    $(sel).querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    fn(b);
  });
}

async function officeMap() {
  if (!window.L) return;
  try {
    const p = await getJson(STATIC ? 'data/office.json' : 'api/office');
    if (!p?.lat) return;
    const m = L.map('officeMap', { scrollWheelZoom: false }).setView([p.lat, p.lon], 17);
    tiles().addTo(m);
    L.marker([p.lat, p.lon]).addTo(m).bindPopup('<b>박영희공인중개사무소</b><br>경의로145번길 14').openPopup();
  } catch { /* 지도는 선택 요소 */ }
}

async function main() {
  initMap();
  try {
    const x = await getJson(STATIC ? 'data/summary.json' : 'api/summary');
    if (STATIC) S.asOf = x.generatedAt;
    x.complexes.forEach(c => S.complexes.set(c.id, c));
    S.deals = x.deals;
    for (const d of x.deals) {
      if (!S.byId.has(d.id)) S.byId.set(d.id, []);
      S.byId.get(d.id).push(d);
    }
    $('#stamp').textContent = `국토교통부 실거래 신고자료 · 최근 계약 ${x.deals[0]?.d || '-'} · 단지 ${x.complexes.length}곳 · 조회 ${new Date(x.generatedAt).toLocaleString('ko-KR')}`;
    $('#dong').insertAdjacentHTML('beforeend', [...new Set(x.complexes.map(c => c.dong))].sort().map(d => `<option>${esc(d)}</option>`).join(''));
  } catch (e) {
    $('#error').hidden = false;
    $('#error').textContent = '데이터를 불러오지 못했습니다: ' + e.message;
    $('#stamp').textContent = '';
    return;
  }
  bindTabs('#dealTabs', b => { S.type = b.dataset.t; renderRank(); });
  bindTabs('#chgTabs', b => { S.chgType = b.dataset.t; renderChange(); });
  $('#yearTabs').onclick = e => { const b = e.target.closest('button'); if (b) { ageTab = +b.dataset.a; renderYears(); } };
  for (const s of ['#period', '#areaBand', '#dong']) $(s).onchange = () => renderRank();
  $('#chgSort').onchange = $('#chgDir').onchange = $('#chgSearch').oninput = renderChange;
  $('#yearSearch').oninput = renderYears;
  $('#rank').onclick = e => { const tr = e.target.closest('tr.pick'); if (tr) select(tr.dataset.id, isPhone()); };
  $('#chgTable').onclick = $('#yearTable').onclick = e => { const tr = e.target.closest('tr.pick'); if (tr) select(tr.dataset.id, true); };
  renderRank();
  renderChange();
  renderYears();
  officeMap();
  let timer, width = innerWidth;
  addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (innerWidth === width) return;
      width = innerWidth;
      drawIndex();
      if (S.prices && $('#priceChart')) drawPrices(S.prices);
    }, 250);
  });
}
main();
