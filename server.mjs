// 의정부시 아파트 실거래가 대시보드 서버 (외부 패키지 없음, Node 18+)
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const CACHE = path.join(DATA, 'cache');

const env = Object.fromEntries(
  (await fs.readFile(path.join(ROOT, '.env'), 'utf8').catch(() => ''))
    .split(/\r?\n/).filter(l => /^\w+=/.test(l))
    .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const KEY = process.env.DATA_KEY || env.DATA_KEY;
const PORT = Number(process.env.PORT || env.PORT || 5180);
if (!KEY) { console.error('.env 파일에 DATA_KEY=공공데이터포털키 를 넣어주세요.'); process.exit(1); }

// --phone 옵션일 때만 같은 와이파이의 휴대폰 접속 허용 (기본은 이 컴퓨터만)
const PHONE = process.argv.includes('--phone');
const LOOPBACK = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
// 사설망 IP 주소로 직접 접속한 경우만 인정 (도메인 이름은 거부)
const LAN_HOST = /^(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;
const SGG = '41150';
const MONTHS = 16; // 12개월 변동률 비교를 위해 여유 있게 수집
const HOUR = 3600e3, DAY = 24 * HOUR;
const UA = { 'User-Agent': 'apt-dashboard/1.0', 'Accept-Language': 'ko' };
const GOV = 'https://apis.data.go.kr/1613000';

const OFFICE = {
  name: '의정부역센트럴박영희공인중개사무소', owner: '박영희',
  phones: ['031-836-0002', '010-5397-7485'],
  address: '경기도 의정부시 경의로145번길 14', regNo: '가-040-3011',
};

/* ---------------- 공통 ---------------- */
const inflight = new Map();
async function cached(name, ttl, producer) {
  const file = path.join(CACHE, name + '.json');
  let old = null;
  try { old = JSON.parse(await fs.readFile(file, 'utf8')); } catch {}
  if (old && Date.now() - old.at < ttl) return old.data;
  if (!inflight.has(name)) {
    inflight.set(name, (async () => {
      try {
        const data = await producer();
        await fs.mkdir(CACHE, { recursive: true });
        await fs.writeFile(file, JSON.stringify({ at: Date.now(), data }));
        return data;
      } catch (e) {
        if (old) { console.warn(`[${name}] 갱신 실패, 이전 캐시 사용: ${e.message}`); return old.data; }
        throw e;
      } finally { inflight.delete(name); }
    })());
  }
  return inflight.get(name);
}

async function getText(url, opts = {}, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000), ...opts });
      const t = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return t;
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise(s => setTimeout(s, 800 * i));
    }
  }
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const num = v => Number(String(v ?? '').replace(/[,\s]/g, '')) || 0;
const norm = s => String(s || '').replace(/\(.*?\)/g, '').replace(/아파트|의정부|[\s\-·.,]/g, '').toLowerCase();
const lotKey = (main, sub) => `${num(main)}-${num(sub)}`;

function meters(a, b, c, d) {
  const R = 6371000, p = Math.PI / 180;
  const x = (d - b) * p * Math.cos((a + c) / 2 * p), y = (c - a) * p;
  return Math.round(Math.hypot(x, y) * R);
}

/* ---------------- 실거래가 ---------------- */
function monthList() {
  const now = new Date();
  return Array.from({ length: MONTHS }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    return { ym: `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`, ago: i };
  });
}

function parseXml(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => Object.fromEntries(
    [...m[1].matchAll(/<(\w+)>([^<]*)<\/\1>/g)].map(f => [f[1], f[2].trim().replace(/&amp;/g, '&')])));
}

async function rtms(service, op, ym) {
  const all = [];
  for (let page = 1; ; page++) {
    const xml = await getText(`${GOV}/${service}/${op}?serviceKey=${KEY}&LAWD_CD=${SGG}&DEAL_YMD=${ym}&numOfRows=1000&pageNo=${page}`);
    const code = xml.match(/<resultCode>(\d+)<\/resultCode>/)?.[1];
    if (Number(code) !== 0) throw new Error(`${service} 오류: ${xml.match(/<(?:resultMsg|returnAuthMsg)>([^<]*)/)?.[1] || xml.slice(0, 200)}`);
    all.push(...parseXml(xml));
    if (all.length >= num(xml.match(/<totalCount>(\d+)/)?.[1])) return all;
  }
}

const ymd = r => `${r.dealYear}-${String(r.dealMonth).padStart(2, '0')}-${String(r.dealDay).padStart(2, '0')}`;

async function loadDeals() {
  const months = monthList();
  const results = await pool(months, 4, async ({ ym, ago }) => {
    const ttl = ago < 3 ? 6 * HOUR : 7 * DAY;
    const trade = await cached(`trade_${ym}`, ttl, () => rtms('RTMSDataSvcAptTradeDev', 'getRTMSDataSvcAptTradeDev', ym));
    const rent = await cached(`rent_${ym}`, ttl, () => rtms('RTMSDataSvcAptRent', 'getRTMSDataSvcAptRent', ym));
    return { trade, rent };
  });

  const complexes = new Map();
  const deals = [];
  const touch = (r, extra) => {
    const id = r.aptSeq || `${r.umdNm}|${r.jibun}|${r.aptNm}`;
    let c = complexes.get(id);
    if (!c) complexes.set(id, c = { id, name: r.aptNm, dong: r.umdNm, jibun: r.jibun, build: num(r.buildYear), road: '' });
    for (const [k, v] of Object.entries(extra)) if (v && !c[k]) c[k] = v;
    return id;
  };

  for (const { trade, rent } of results) {
    for (const r of trade) {
      if (r.cdealType === 'O') continue; // 계약 해제 건 제외
      const road = r.roadNm ? `${r.roadNm} ${num(r.roadNmBonbun)}${num(r.roadNmBubun) ? '-' + num(r.roadNmBubun) : ''}` : '';
      const id = touch(r, { road, umdCd: r.umdCd, bonbun: r.bonbun, bubun: r.bubun });
      deals.push({ t: 'S', id, d: ymd(r), a: num(r.excluUseAr), f: num(r.floor), p: num(r.dealAmount), m: 0, k: r.dealingGbn || '' });
    }
    for (const r of rent) {
      const id = touch(r, { road: r.roadnm });
      const monthly = num(r.monthlyRent);
      deals.push({ t: monthly ? 'W' : 'J', id, d: ymd(r), a: num(r.excluUseAr), f: num(r.floor), p: num(r.deposit), m: monthly, k: r.contractType || '' });
    }
  }
  deals.sort((a, b) => b.d.localeCompare(a.d));
  return { complexes, deals };
}

let dealsMemo = null;
function getDeals() {
  if (!dealsMemo || Date.now() - dealsMemo.at > HOUR) {
    const p = loadDeals();
    dealsMemo = { at: Date.now(), p };
    p.catch(() => { dealsMemo = null; });
  }
  return dealsMemo.p;
}

/* ---------------- 상가(상권) 정보 ---------------- */
// [상호, 지점, 대분류, 중분류, 소분류, 법정동, 지번, 도로명, 건물번호, 건물명, 위도, 경도, 층, 법정동코드]
async function fetchStores() {
  const base = `https://apis.data.go.kr/B553077/api/open/sdsc2/storeListInDong?serviceKey=${KEY}&divId=signguCd&key=${SGG}&type=json&numOfRows=1000`;
  const first = JSON.parse(await getText(base + '&pageNo=1'));
  const pages = Math.ceil(first.body.totalCount / 1000);
  const rest = await pool(Array.from({ length: pages - 1 }, (_, i) => i + 2), 4,
    async p => JSON.parse(await getText(base + '&pageNo=' + p)).body.items);
  const rows = [first.body.items, ...rest].flat().map(s => [
    s.bizesNm, s.brchNm, s.indsLclsNm, s.indsMclsNm, s.indsSclsNm, s.ldongNm, lotKey(s.lnoMnno, s.lnoSlno),
    String(s.rdnm || '').replace(/^경기도 의정부시 /, ''), lotKey(s.bldMnno, s.bldSlno), s.bldNm, s.lat, s.lon, s.flrNo, s.ldongCd,
  ]);
  return { ym: first.header.stdrYm, rows };
}
let storeMemo = null;
async function getStores() {
  const data = await cached('stores', 30 * DAY, fetchStores);
  if (storeMemo?.data === data) return storeMemo;
  const lot = new Map(), road = new Map(), dong = new Map(), dongCd = new Map();
  const add = (map, k, s) => { const v = map.get(k) || [0, 0, 0]; v[0] += s[10]; v[1] += s[11]; v[2]++; map.set(k, v); };
  for (const s of data.rows) {
    add(lot, `${s[5]}|${s[6]}`, s);
    add(road, `${s[7]}|${s[8]}`, s);
    add(dong, s[5], s);
    dongCd.set(s[5], s[13]);
  }
  return (storeMemo = { data, lot, road, dong, dongCd });
}

/* ---------------- 생활인프라 (OpenStreetMap) ---------------- */
async function fetchInfra() {
  const bbox = '37.66,126.99,37.80,127.18';
  const q = `[out:json][timeout:90];(
    nwr[highway=bus_stop](${bbox});
    nwr[railway=station](${bbox});
    nwr[amenity~"^(school|college|university|kindergarten|childcare|hospital|clinic|bank|library|police|post_office|fire_station|townhall|community_centre|theatre|cinema|marketplace)$"](${bbox});
    nwr[shop~"^(supermarket|department_store|mall)$"](${bbox});
    nwr[leisure~"^(park|sports_centre)$"](${bbox});
    nwr[building=apartments][name](${bbox});
    nwr[landuse=residential][name](${bbox});
  );out center tags;`;
  let err;
  const main = 'https://overpass-api.de/api/interpreter';
  // 공개 서버는 혼잡할 때가 잦아 간격을 두고 재시도
  for (const [i, url] of [main, main, 'https://overpass.private.coffee/api/interpreter', main].entries()) {
    if (i) await new Promise(r => setTimeout(r, 5000 * i));
    try {
      const t = await getText(url, {
        method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(100000),
      }, 1);
      const j = JSON.parse(t);
      if (!j.elements?.length) throw new Error('빈 응답');
      return j.elements.map(e => {
        const g = e.tags || {};
        const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
        const kind = g.highway === 'bus_stop' ? 'bus' : g.railway === 'station' ? 'station'
          : (g.building === 'apartments' || g.landuse === 'residential') ? 'apt'
          : g.amenity || g.shop || g.leisure;
        return { kind, name: g['name:ko'] || g.name || '', lat, lon };
      }).filter(x => x.lat);
    } catch (e) { err = e; console.warn(`  OSM 조회 실패 (${new URL(url).host}): ${e.message.slice(0, 120)}`); }
  }
  throw new Error('OpenStreetMap 주변시설 조회 실패: ' + err.message);
}
const getInfra = () => cached('infra', 14 * DAY, fetchInfra);

/* ---------------- 좌표 찾기 ---------------- */
function locate(c, stores, infra) {
  const avg = v => ({ lat: v[0] / v[2], lon: v[1] / v[2] });
  const [main, sub = 0] = String(c.jibun || '').split('-');
  const lot = stores.lot.get(`${c.dong}|${lotKey(c.bonbun || main, c.bubun || sub)}`);
  if (lot) return { ...avg(lot), accuracy: '지번 일치' };
  const m = String(c.road || '').match(/^(.*?)\s+(\d+)(?:-(\d+))?$/);
  const road = m && stores.road.get(`${m[1]}|${lotKey(m[2], m[3])}`);
  if (road) return { ...avg(road), accuracy: '도로명주소 일치' };
  const n = norm(c.name);
  const center = stores.dong.get(c.dong);
  if (n.length >= 3 && center) {
    const dc = avg(center);
    const hit = infra.filter(x => x.kind === 'apt' && norm(x.name).includes(n) && meters(x.lat, x.lon, dc.lat, dc.lon) < 2500);
    if (hit.length) return { lat: hit[0].lat, lon: hit[0].lon, accuracy: '지도 단지명 일치' };
  }
  for (let d = 1; d <= 8; d++) {
    for (const b of [num(main) + d, num(main) - d]) {
      const v = stores.lot.get(`${c.dong}|${b}-0`);
      if (v) return { ...avg(v), accuracy: '인근 지번 기준(근사)' };
    }
  }
  return center ? { ...avg(center), accuracy: '법정동 중심(대략 위치)' } : null;
}

/* ---------------- 단지 상세: 건축물대장 + K-apt ---------------- */
async function govJson(url) {
  const t = await getText(url, {}, 2);
  return JSON.parse(t);
}
const itemsOf = j => {
  const it = j?.response?.body?.items?.item ?? j?.response?.body?.items ?? j?.response?.body?.item ?? [];
  return Array.isArray(it) ? it : it ? [it] : [];
};

async function fetchRegister(c, stores) {
  const code = c.umdCd ? c.umdCd : stores.dongCd.get(c.dong)?.slice(5);
  if (!code) return null;
  const [main, sub = 0] = String(c.jibun || '').split('-');
  const bun = String(num(c.bonbun || main)).padStart(4, '0');
  const ji = String(num(c.bubun || sub)).padStart(4, '0');
  const q = `serviceKey=${KEY}&sigunguCd=${SGG}&bjdongCd=${code}&bun=${bun}&ji=${ji}&_type=json&numOfRows=100`;
  const allPages = async op => {
    const out = [];
    for (let page = 1; page <= 5; page++) {
      const j = await govJson(`${GOV}/BldRgstHubService/${op}?${q}&pageNo=${page}`);
      out.push(...itemsOf(j));
      if (out.length >= num(j?.response?.body?.totalCount)) break;
    }
    return out;
  };
  const [recap, title] = await Promise.all([
    allPages('getBrRecapTitleInfo'),
    allPages('getBrTitleInfo'),
  ]);
  if (!recap.length && !title.length) return null;
  const isApt = t => /아파트|공동주택/.test(`${t.mainPurpsCdNm} ${t.etcPurps}`) && num(t.hhldCnt) > 0;
  const homes = title.filter(isApt);
  const r = recap[0] || {};
  const sum = (arr, k) => arr.reduce((s, t) => s + num(t[k]), 0);
  const max = (arr, k) => arr.reduce((s, t) => Math.max(s, num(t[k])), 0);
  // 총괄표제부가 공란이면 동별 표제부 값 중 첫 번째를 사용
  const day = k => [r, ...homes, ...title].map(t => String(t[k] || '').trim()).find(v => /^\d{8}$/.test(v)) || '';
  const parkingFromTitle = ['indrMechUtcnt', 'oudrMechUtcnt', 'indrAutoUtcnt', 'oudrAutoUtcnt'].reduce((s, k) => s + sum(title, k), 0);
  // 주거동이 아닌 건물의 용도에서 시설명만 추려 중복 제거
  const others = title.filter(t => !isApt(t));
  const shops = others.filter(t => /근린생활|판매/.test(`${t.mainPurpsCdNm} ${t.etcPurps}`));
  const annex = others.filter(t => !shops.includes(t))
    .flatMap(t => String(t.etcPurps || t.dongNm || '').split(/[,·/]|\s및\s/))
    .map(x => x.replace(/\(.*?\)|[()]/g, '').trim())
    .filter(x => x && !/기계실|전기실|펌프|저수|저류|발전|쓰레기|재활용|공동주택|^아파트|MDF|통신|열교환|휴게|방재|경비/.test(x));
  if (shops.length) annex.push(`단지 내 상가 ${shops.length}개동`);
  return {
    households: num(r.hhldCnt) || sum(homes, 'hhldCnt') || sum(title, 'hhldCnt'),
    buildings: homes.length || num(r.mainBldCnt),
    topFloor: max(homes, 'grndFlrCnt'),
    basement: max(title, 'ugrndFlrCnt'),
    parking: num(r.totPkngCnt) || parkingFromTitle,
    elevators: sum(homes, 'rideUseElvtCnt') + sum(homes, 'emgenUseElvtCnt'),
    structure: String((homes[0] || {}).strctCdNm || '').trim(),
    useApproval: day('useAprDay'), startDay: day('stcnsDay'), permitDay: day('pmsDay'),
    siteArea: num(r.platArea), totalArea: num(r.totArea) || sum(title, 'totArea'),
    floorRatio: num(r.vlRat) || num((homes[0] || {}).vlRat),
    coverage: num(r.bcRat) || num((homes[0] || {}).bcRat),
    annex: [...new Set(annex)].slice(0, 20),
  };
}

async function fetchKapt(c) {
  let list;
  try {
    list = await cached('kapt_list', 7 * DAY, async () => {
      const j = await govJson(`${GOV}/AptListService4/getSigunguAptList4?serviceKey=${KEY}&sigunguCode=${SGG}&numOfRows=1000&pageNo=1`);
      const items = itemsOf(j);
      if (!items.length) throw new Error('목록 없음');
      return items;
    });
  } catch { return { status: 'unavailable' }; }
  const n = norm(c.name);
  const inDong = list.filter(x => !x.as3 || x.as3 === c.dong);
  const hit = inDong.find(x => norm(x.kaptName) === n)
    || inDong.find(x => norm(x.kaptName).includes(n) || n.includes(norm(x.kaptName)));
  if (!hit) return { status: 'nomatch' };
  const get = op => govJson(`${GOV}/AptBasisInfoServiceV5/${op}?serviceKey=${KEY}&kaptCode=${hit.kaptCode}`)
    .then(j => j?.response?.body?.item || {}).catch(() => ({}));
  const [b, d] = await Promise.all([get('getAphusBassInfoV5'), get('getAphusDtlInfoV5')]);
  return { status: 'ok', code: hit.kaptCode, name: hit.kaptName, basic: b, detail: d };
}

const MANUAL = path.join(DATA, 'manual.json');
const readManual = async () => { try { return JSON.parse(await fs.readFile(MANUAL, 'utf8')); } catch { return {}; } };

/* ---------------- 주변 정보 ---------------- */
function nearby(pos, infra, stores) {
  const near = (filter, limit, radius) => {
    const seen = new Set();
    const all = infra.filter(filter)
      .map(x => ({ name: x.name, lat: x.lat, lon: x.lon, dist: meters(pos.lat, pos.lon, x.lat, x.lon) }))
      .sort((a, b) => a.dist - b.dist)
      .filter(x => { const k = x.name || `${x.lat},${x.lon}`; if (x.name && seen.has(k)) return false; seen.add(k); return true; });
    return { list: all.slice(0, limit), within: all.filter(x => x.dist <= radius).length, radius };
  };
  const storeNear = (test, limit, radius) => {
    const all = stores.data.rows.filter(test)
      .map(s => ({ name: s[0] + (s[1] ? ' ' + s[1] : ''), lat: s[10], lon: s[11], dist: meters(pos.lat, pos.lon, s[10], s[11]) }))
      .sort((a, b) => a.dist - b.dist);
    return { list: all.slice(0, limit), within: all.filter(x => x.dist <= radius).length, radius };
  };
  const kind = (...k) => x => k.includes(x.kind);
  const named = (re, ...k) => x => k.includes(x.kind) && re.test(x.name);
  const bigMart = /이마트(?!24)|홈플러스(?!\s*익스프레스)|롯데마트|코스트코|트레이더스|하나로/;
  return [
    ['🚇', '지하철·경전철역', near(x => x.kind === 'station' && x.name, 4, 1000)],
    ['🚌', '버스정류장', near(kind('bus'), 5, 500)],
    ['🏫', '초등학교', near(named(/초등학교/, 'school'), 3, 1000)],
    ['📘', '중학교', near(named(/중학교/, 'school'), 3, 1000)],
    ['🎓', '고등학교', near(named(/고등학교|고$/, 'school'), 3, 1500)],
    ['🏛️', '대학교', near(kind('college', 'university'), 2, 2000)],
    ['🧒', '유치원·어린이집', near(kind('kindergarten', 'childcare'), 3, 500)],
    ['🛒', '대형마트·백화점', near(x => (kind('department_store', 'mall')(x) || (x.kind === 'supermarket' && bigMart.test(x.name))) && x.name, 3, 2000)],
    ['🧺', '슈퍼마켓', storeNear(s => s[4] === '슈퍼마켓', 3, 500)],
    ['🏪', '편의점', storeNear(s => s[4] === '편의점', 3, 500)],
    ['🥬', '전통시장', near(x => x.kind === 'marketplace' && x.name, 3, 1500)],
    ['🏥', '병원(지도 등록)', near(x => (x.kind === 'hospital' || x.kind === 'clinic') && x.name, 4, 1000)],
    ['💊', '약국', storeNear(s => s[4] === '약국', 3, 500)],
    ['🏦', '은행', near(x => x.kind === 'bank' && x.name, 3, 1000)],
    ['🌳', '공원', near(x => x.kind === 'park' && x.name, 4, 1000)],
    ['🏋️', '체육시설', near(x => x.kind === 'sports_centre' && x.name, 3, 1500)],
    ['📚', '도서관', near(x => x.kind === 'library' && x.name, 3, 2000)],
    ['🎬', '영화관·공연장', near(x => (x.kind === 'cinema' || x.kind === 'theatre') && x.name, 3, 2000)],
    ['🏢', '행정·우체국', near(x => ['townhall', 'community_centre', 'post_office'].includes(x.kind) && x.name, 4, 1500)],
    ['🚓', '경찰·소방', near(x => (x.kind === 'police' || x.kind === 'fire_station') && x.name, 3, 1500)],
  ].map(([icon, title, v]) => ({ icon, title, ...v }));
}

// 거래가 있는 의정부 전체 단지의 반경 500m 점포 수 중앙값 (상권 비교 기준)
let avgMemo = null;
function medianStores(complexes, stores, infra) {
  if (avgMemo?.stores === stores) return avgMemo.value;
  const counts = [];
  for (const c of complexes.values()) {
    const p = locate(c, stores, infra);
    if (!p) continue;
    let n = 0;
    for (const s of stores.data.rows) {
      if (Math.abs(s[10] - p.lat) > 0.0046 || Math.abs(s[11] - p.lon) > 0.0058) continue;
      if (meters(p.lat, p.lon, s[10], s[11]) <= 500) n++;
    }
    counts.push(n);
  }
  const value = counts.sort((a, b) => a - b)[counts.length >> 1] || 0;
  avgMemo = { stores, value };
  return value;
}

/* ---------------- API ---------------- */
async function apiSummary() {
  const { complexes, deals } = await getDeals();
  return { generatedAt: new Date().toISOString(), office: OFFICE, complexes: [...complexes.values()], deals };
}

async function apiComplex(id) {
  const { complexes } = await getDeals();
  const c = complexes.get(id);
  if (!c) return null;
  const warnings = [];
  const soft = (p, label, fallback) => p.catch(e => { warnings.push(`${label}: ${e.message}`); return fallback; });
  const [stores, infra] = await Promise.all([
    soft(getStores(), '상권정보', null),
    soft(getInfra(), '생활인프라', []),
  ]);
  const st = stores || { data: { rows: [], ym: '' }, lot: new Map(), road: new Map(), dong: new Map(), dongCd: new Map() };
  const pos = locate(c, st, infra);
  const [register, kapt, manual] = await Promise.all([
    soft(cached(`reg5_${id.replace(/[^\w가-힣-]/g, '_')}`, 30 * DAY, () => fetchRegister(c, st)), '건축물대장', null),
    soft(fetchKapt(c), 'K-apt', { status: 'unavailable' }),
    readManual(),
  ]);
  let commerce = null, infraOut = [];
  if (pos) {
    if (infra.length) infraOut = nearby(pos, infra, st);
    if (stores) {
      commerce = {
        ym: st.data.ym,
        cityMid500: medianStores(complexes, st, infra),
        stores: st.data.rows
          .map(s => [s[0] + (s[1] ? ' ' + s[1] : ''), s[2], s[3], s[4], s[12] || '', +s[10].toFixed(6), +s[11].toFixed(6), meters(pos.lat, pos.lon, s[10], s[11])])
          .filter(s => s[7] <= 1000)
          .sort((a, b) => a[7] - b[7]),
      };
    }
  }
  return { id, pos, register, kapt, manual: manual[id] || {}, infra: infraOut, commerce, warnings };
}

async function apiOffice() {
  const stores = await getStores();
  const v = stores.road.get('경의로145번길|14-0');
  if (v) return { lat: v[0] / v[2], lon: v[1] / v[2] };
  const near = [...stores.road].filter(([k]) => k.startsWith('경의로145번길|'));
  if (!near.length) return null;
  const s = near.reduce((a, [, x]) => [a[0] + x[0], a[1] + x[1], a[2] + x[2]], [0, 0, 0]);
  return { lat: s[0] / s[2], lon: s[1] / s[2] };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 20000) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(b));
  });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (code, body, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  try {
    // 다른 웹사이트가 DNS 우회로 접근하지 못하도록 로컬 호스트만 허용
    const host = req.headers.host || '';
    if (!LOOPBACK.test(host) && !(PHONE && LAN_HOST.test(host))) return send(403, { error: 'forbidden' });
    if (url.pathname === '/api/summary') return send(200, await apiSummary());
    if (url.pathname === '/api/office') return send(200, await apiOffice());
    if (url.pathname === '/api/complex') {
      const r = await apiComplex(url.searchParams.get('id') || '');
      return r ? send(200, r) : send(404, { error: '단지를 찾을 수 없습니다' });
    }
    if (url.pathname === '/api/manual' && req.method === 'POST') {
      // 직접 입력 저장은 이 컴퓨터에서만
      if (!/^(::1|::ffff:127\.|127\.)/.test(req.socket.remoteAddress || '')) return send(403, { error: '저장은 사무실 컴퓨터에서만 가능합니다' });
      if (!String(req.headers['content-type']).startsWith('application/json')) return send(415, { error: 'json only' });
      const body = JSON.parse(await readBody(req));
      const { complexes } = await getDeals();
      if (!complexes.has(body.id)) return send(404, { error: '단지를 찾을 수 없습니다' });
      const all = await readManual();
      all[body.id] = Object.fromEntries(['moveIn', 'fee', 'community', 'memo']
        .map(k => [k, String(body[k] || '').slice(0, 1000).trim()]));
      await fs.mkdir(DATA, { recursive: true });
      await fs.writeFile(MANUAL, JSON.stringify(all, null, 2));
      return send(200, all[body.id]);
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep)) return send(403, { error: 'forbidden' });
    const data = await fs.readFile(file).catch(() => null);
    if (!data) return send(404, { error: 'not found' });
    send(200, data, TYPES[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    send(500, { error: e.message.replaceAll(KEY, '***') });
  }
});
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `\n  이미 실행 중입니다. 브라우저에서 http://localhost:${PORT} 를 여세요.` : e.message);
  process.exit(1);
});
server.listen(PORT, PHONE ? '0.0.0.0' : '127.0.0.1', () => {
  if (PHONE) {
    const ips = Object.values(os.networkInterfaces()).flat().filter(n => n.family === 'IPv4' && !n.internal && LAN_HOST.test(n.address));
    console.log('\n  휴대폰(같은 와이파이)에서 아래 주소 중 하나를 여세요:');
    ips.forEach(n => console.log(`    http://${n.address}:${PORT}`));
  }
  console.log(`\n  의정부 아파트 대시보드: http://localhost:${PORT}\n  (첫 실행은 데이터 수집에 1~2분 걸릴 수 있습니다)\n`);
  // 미리 데이터 받아두기
  getDeals().then(() => getStores()).then(() => getInfra()).then(() => console.log('  데이터 준비 완료'))
    .catch(e => console.warn('  데이터 준비 중 오류:', e.message));
});
