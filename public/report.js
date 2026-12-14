'use strict';
/* 고객 제공용 A4 자료 (인쇄 / PDF 공용). app.js의 전역 함수를 사용한다. */

const OFFICE_INFO = {
  name: '의정부역센트럴박영희공인중개사무소', owner: '박영희', phones: '031-836-0002 · 010-5397-7485',
  address: '경기도 의정부시 경의로145번길 14', regNo: '가-040-3011',
};

const loadTile = src => new Promise(resolve => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  setTimeout(() => resolve(null), 8000);
  img.src = src;
});

// Leaflet 화면 캡처 대신 지도 타일을 직접 그려 인쇄·PDF에서 깨지지 않게 한다
async function mapImage(pos, w, h, zoom = 16) {
  const k = 2, n = 2 ** zoom;
  const cx = (pos.lon + 180) / 360 * n * 256;
  const rad = pos.lat * Math.PI / 180;
  const cy = (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n * 256;
  const left = cx - w / 2, top = cy - h / 2;
  const canvas = document.createElement('canvas');
  canvas.width = w * k; canvas.height = h * k;
  const g = canvas.getContext('2d');
  g.scale(k, k);
  g.fillStyle = '#eee'; g.fillRect(0, 0, w, h);
  const jobs = [];
  for (let tx = Math.floor(left / 256); tx <= Math.floor((left + w) / 256); tx++) {
    for (let ty = Math.floor(top / 256); ty <= Math.floor((top + h) / 256); ty++) {
      jobs.push(loadTile(`https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`)
        .then(img => { if (img) g.drawImage(img, tx * 256 - left, ty * 256 - top); return !!img; }));
    }
  }
  if (!(await Promise.all(jobs)).some(Boolean)) return null;
  const x = w / 2, y = h / 2;
  g.fillStyle = '#c9302f'; g.strokeStyle = '#fff'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x - 18, y - 20, x - 12, y - 36, x, y - 36); g.bezierCurveTo(x + 12, y - 36, x + 18, y - 20, x, y); g.fill(); g.stroke();
  g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y - 24, 5, 0, Math.PI * 2); g.fill();
  g.font = '10px sans-serif';
  const credit = '© OpenStreetMap';
  g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(w - g.measureText(credit).width - 8, h - 15, w, 15);
  g.fillStyle = '#333'; g.fillText(credit, w - g.measureText(credit).width - 4, h - 4);
  return canvas.toDataURL('image/jpeg', 0.92);
}

function priceImage(list, w, h) {
  const start = new Date(monthsAgo(12)).getTime(), span = Date.now() - start;
  const pts = list.filter(d => (d.t === 'S' || d.t === 'J') && new Date(d.d).getTime() >= start);
  if (!pts.length) return null;
  const k = 2, L = 52, R = 10, T = 10, B = 20;
  const canvas = document.createElement('canvas');
  canvas.width = w * k; canvas.height = h * k;
  const g = canvas.getContext('2d');
  g.scale(k, k);
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  let min = Math.min(...pts.map(d => d.p)), max = Math.max(...pts.map(d => d.p));
  const pad = (max - min) * 0.12 || max * 0.05;
  min -= pad; max += pad;
  const X = t => L + (t - start) / span * (w - L - R), Y = v => T + (max - v) / (max - min) * (h - T - B);
  g.font = '10px sans-serif'; g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4;
    g.strokeStyle = '#ddd'; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - R, Y(v)); g.stroke();
    g.fillStyle = '#666'; g.textAlign = 'right'; g.fillText((v / 10000).toFixed(1) + '억', L - 6, Y(v) + 3);
  }
  g.textAlign = 'center';
  for (const n of [12, 9, 6, 3, 0]) {
    const day = monthsAgo(n), x = X(new Date(day).getTime());
    g.fillStyle = '#666'; g.fillText(day.slice(2, 7), Math.min(w - R - 14, Math.max(L + 14, x)), h - 6);
  }
  // 색과 모양을 함께 구분 (흑백 인쇄 대비): 매매 ● / 전세 ◇
  for (const d of pts) {
    const x = X(new Date(d.d).getTime()), y = Y(d.p);
    g.beginPath();
    if (d.t === 'S') { g.fillStyle = '#2a78d6'; g.arc(x, y, 3, 0, Math.PI * 2); g.fill(); }
    else { g.strokeStyle = '#d0521f'; g.lineWidth = 1.5; g.moveTo(x, y - 4); g.lineTo(x + 4, y); g.lineTo(x, y + 4); g.lineTo(x - 4, y); g.closePath(); g.stroke(); }
  }
  return canvas.toDataURL('image/png');
}

const rtable = (head, rows, empty = '해당 거래 없음') => `<table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${
  rows.length ? rows.map(r => `<tr>${r.map(v => `<td>${v}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}">${empty}</td></tr>`}</tbody></table>`;

function sheet(page, total, body, c) {
  const now = new Date().toLocaleDateString('ko-KR');
  return `<div class="sheet">
    <div class="r-head"><div><b>${OFFICE_INFO.name}</b><span>아파트 매물 안내자료</span></div><div>${esc(c.name)}<span>작성일 ${now}</span></div></div>
    <div class="r-body">${body}</div>
    <div class="r-foot"><span>${OFFICE_INFO.name} · 대표 ${OFFICE_INFO.owner} · ${OFFICE_INFO.phones}<br>${OFFICE_INFO.address} · 등록번호 ${OFFICE_INFO.regNo}</span><b>${page} / ${total}</b></div>
  </div>`;
}

async function buildReport(x) {
  const c = S.complexes.get(x.id), deals = S.byId.get(c.id) || [];
  const reg = x.register, k = x.kapt?.status === 'ok' ? x.kapt : null, m = x.manual || {};
  const kb = k?.basic || {}, kd = k?.detail || {};
  const yearAgo = monthsAgo(12);
  const households = reg?.households || +kb.kaptdaCnt || 0;
  const parking = +kd.kaptdPcnt + +kd.kaptdPcntu || reg?.parking || 0;
  const approval = fmtDay(reg?.useApproval || '') || fmtDay(kb.kaptUsedate || '');

  const latest = (t, label) => {
    const d = deals.find(v => v.t === t);
    return `<div class="r-price"><span>최근 ${label}</span><b>${d ? price(d) : '-'}</b><small>${d ? `${d.d} · 전용 ${d.a.toFixed(0)}㎡ · ${d.f}층` : '신고된 거래 없음'}</small></div>`;
  };

  const info = [
    ['소재지', `의정부시 ${esc(c.dong)} ${esc(c.jibun)}`], ['도로명', esc(c.road) || '-'],
    ['사용승인(준공)', approval || `${c.build}년`], ['입주', m.moveIn ? esc(m.moveIn) : approval ? `${approval.slice(0, 7)} 이후(추정)` : '문의'],
    ['세대수', households ? `${households.toLocaleString()}세대` : '-'], ['동수 / 최고층', reg?.buildings ? `${reg.buildings}개동 / ${reg.topFloor || '-'}층` : '-'],
    ['주차', parking ? `${parking.toLocaleString()}대${households ? ` (세대당 ${(parking / households).toFixed(2)}대)` : ''}` : '-'], ['관리비', m.fee ? esc(m.fee) : '문의'],
    ['용적률 / 건폐율', reg?.floorRatio ? `${reg.floorRatio.toFixed(1)}% / ${reg.coverage ? reg.coverage.toFixed(1) + '%' : '-'}` : '-'], ['난방 / 시공사', [kb.codeHeatNm, kb.kaptBcompany].filter(Boolean).map(esc).join(' / ') || '문의'],
  ];
  const infoHtml = `<table class="r-info"><tbody>${Array.from({ length: info.length / 2 }, (_, i) =>
    `<tr>${[info[i * 2], info[i * 2 + 1]].map(([a, b]) => `<th>${a}</th><td>${b}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

  const facilities = [...new Set([
    ...String(kd.welfareFacility || '').split(/[,/]/), ...String(m.community || '').split(/[,/]/), ...(reg?.annex || []),
  ].map(s => s.trim()).filter(Boolean))].slice(0, 24);

  const map = x.pos ? await mapImage(x.pos, 714, 430) : null;

  const p1 = `
    <h1>${esc(c.name)}</h1>
    <p class="r-sub">경기도 의정부시 ${esc(c.dong)} ${esc(c.jibun)} · ${c.build}년 건축</p>
    <div class="r-prices">${latest('S', '매매')}${latest('J', '전세')}${latest('W', '월세 (보증금/월)')}</div>
    <h2>단지 정보</h2>${infoHtml}
    <h2>커뮤니티 · 부대시설</h2><p class="r-chips">${facilities.length ? facilities.map(s => `<span>${esc(s)}</span>`).join('') : '확인된 정보 없음 (문의)'}</p>
    <h2>위치</h2>${map ? `<img class="r-map" src="${map}" alt="단지 위치 지도">` : '<p>지도를 불러오지 못했습니다.</p>'}`;

  /* 2쪽: 시세 */
  const bands = new Map();
  for (const d of deals) {
    const key = Math.floor(d.a);
    if (!bands.has(key)) bands.set(key, []);
    bands.get(key).push(d);
  }
  const top = [...bands].sort((a, b) => b[1].length - a[1].length).slice(0, 7).sort((a, b) => a[0] - b[0]);
  const avg = (list, t, key) => { const v = list.filter(d => d.t === t && d.d > yearAgo); return v.length ? mean(v.map(d => d[key])) : null; };
  const areaRows = top.map(([, l]) => {
    const a = mean(l.map(d => d.a)), s = avg(l, 'S', 'p'), j = avg(l, 'J', 'p'), wp = avg(l, 'W', 'p'), wm = avg(l, 'W', 'm');
    return [`${a.toFixed(1)}㎡ (${py(a)}평)`, s ? money(s) : '-', j ? money(j) : '-', s && j ? Math.round(j / s * 100) + '%' : '-', wp != null ? `${money(wp)} / ${Math.round(wm)}만` : '-'];
  });
  const change = t => changes(t).perId.get(c.id) || [];
  const changeRows = ['S', 'J', 'W'].map(t => [TYPE[t], ...[0, 1, 2, 3].map(i => pct(change(t)[i]))]);
  const sel = bands.has(S.band) ? S.band : top[0]?.[0];
  const chartImg = priceImage(bands.get(sel) || [], 714, 210);
  const recent = (t, n) => deals.filter(d => d.t === t).slice(0, n).map(d => [d.d.slice(2), price(d), `${d.a.toFixed(0)}㎡`, `${d.f}층`]);

  const p2 = `
    <h2>면적별 평균 시세 <small>최근 1년 신고 기준 · 전용면적</small></h2>
    ${rtable(['전용면적', '매매', '전세', '전세가율', '월세(보증금/월)'], areaRows)}
    <h2>가격 변동률 <small>같은 면적끼리 비교</small></h2>
    ${rtable(['구분', '1개월', '3개월', '6개월', '1년'], changeRows)}
    <h2>가격 추이 <small>전용 ${sel ?? '-'}㎡ · ● 매매 ◇ 전세</small></h2>
    ${chartImg ? `<img src="${chartImg}" alt="가격 추이" style="width:100%">` : '<p>최근 1년 매매·전세 거래가 없습니다.</p>'}
    <div class="r-two">
      <div><h2>최근 매매</h2>${rtable(['계약일', '금액', '전용', '층'], recent('S', 8))}</div>
      <div><h2>최근 전세</h2>${rtable(['계약일', '보증금', '전용', '층'], recent('J', 8))}</div>
    </div>`;

  /* 3쪽: 주변환경 */
  const infraRows = x.infra.map(g => {
    const p = g.list[0];
    return [g.title, p ? esc(p.name || '(이름 미등록)') : '-', p ? `${dist(p.dist)} · ${walk(p.dist)}분` : '-'];
  });
  const half = Math.ceil(infraRows.length / 2);
  const stores = (x.commerce?.stores || []).filter(s => s[7] <= 500);
  const groups = STORE_GROUPS.map(([name, f]) => [name, stores.filter(f).length]);
  const cats = count(stores, 1).slice(0, 6);
  const max = cats[0]?.[1] || 1;

  const p3 = `
    <h2>주변 생활인프라 <small>가장 가까운 곳 · 직선거리, 도보시간은 추정</small></h2>
    ${infraRows.length ? `<div class="r-two r-infra">${[infraRows.slice(0, half), infraRows.slice(half)].map(r => rtable(['분류', '가장 가까운 곳', '거리·도보'], r)).join('')}</div>` : '<p>주변시설 정보를 불러오지 못했습니다.</p>'}
    <h2>주변 상권 <small>반경 500m · 총 ${stores.length.toLocaleString()}곳</small></h2>
    ${x.commerce ? `<div class="r-groups">${groups.map(([n, v]) => `<div><span>${n}</span><b>${v}곳</b></div>`).join('')}</div>
    <div class="r-bars">${cats.map(([n, v]) => `<div><span>${esc(n)}</span><u><i style="width:${v / max * 100}%"></i></u><em>${v}곳</em></div>`).join('')}</div>` : '<p>상권정보를 불러오지 못했습니다.</p>'}
    <div class="r-contact">
      <p>이 단지의 매매·전세·월세 상담은</p>
      <h3>${OFFICE_INFO.name}</h3>
      <b>${OFFICE_INFO.phones}</b>
      <p>대표 ${OFFICE_INFO.owner} · ${OFFICE_INFO.address} · 등록번호 ${OFFICE_INFO.regNo}</p>
    </div>
    <p class="r-note">자료출처: 국토교통부 실거래가·건축물대장, 소상공인시장진흥공단 상가정보, OpenStreetMap. 본 자료는 참고용이며 실거래 신고 지연·정정·해제, 현장 변동에 따라 실제와 다를 수 있습니다. 계약 전 등기사항증명서·건축물대장 등 공부와 현장을 확인하시기 바랍니다.</p>`;

  let root = $('#report');
  if (!root) { root = document.createElement('div'); root.id = 'report'; document.body.appendChild(root); }
  root.innerHTML = [p1, p2, p3].map((body, i) => sheet(i + 1, 3, body, c)).join('');
  await Promise.all([...root.querySelectorAll('img')].map(img => img.decode().catch(() => {})));
  return { root, c };
}

let busy = false;
async function output(kind, button) {
  if (busy) return;
  if (!S.detail || S.detail.id !== S.sel) { alert('단지 정보를 불러오는 중입니다. 잠시 후 다시 눌러주세요.'); return; }
  if (kind === 'pdf' && (!window.html2canvas || !window.jspdf)) { alert('PDF 도구를 불러오지 못했습니다. 인터넷 연결을 확인하거나, 인쇄 화면에서 "PDF로 저장"을 선택하세요.'); return; }
  busy = true;
  const label = button.textContent;
  button.textContent = '만드는 중…';
  try {
    const { root, c } = await buildReport(S.detail);
    if (kind === 'print') { window.print(); return; }
    const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
    const sheets = [...root.querySelectorAll('.sheet')];
    for (const [i, el] of sheets.entries()) {
      // windowWidth를 고정해 휴대폰에서도 PC와 같은 A4 배치로 만든다
      const canvas = await html2canvas(el, { scale: 2, useCORS: true, backgroundColor: '#fff', windowWidth: 1200, logging: false });
      if (i) pdf.addPage();
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 210 * canvas.height / canvas.width);
    }
    const d = new Date();
    pdf.save(`${c.name.replace(/[\\/:*?"<>|]/g, '')}_안내자료_${iso(d).replace(/-/g, '')}.pdf`);
  } catch (e) {
    console.error(e);
    alert('자료를 만들지 못했습니다: ' + e.message);
  } finally {
    busy = false;
    button.textContent = label;
  }
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-out]');
  if (b) output(b.dataset.out, b);
});
