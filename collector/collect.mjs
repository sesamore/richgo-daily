// 관심부동산 매물 수집기 (리치고 m.richgo.ai 공개 MCP 서버) — Node 22
// 출력: asil-daily 와 같은 파이프 구분 19열(1행 = 단지×전용 그룹) → pipeline/build_daily.py 그대로 사용
// 사용법: node collector/collect.mjs SEED.tsv MAP.tsv OUT.txt
//  - SEED.tsv : 대상 단지(구·동·아실코드·단지명). 리치고 MCP 에는 동 단위 단지 목록 도구가 없어 시드 목록을 쓴다.
//  - MAP.tsv  : 시드 단지 → 리치고 danji_id 캐시. 없는 단지만 search_apartments 로 찾아 채운다.
// 환경변수: RICHGO_INTERVAL_MS(호출 간격, 기본 5200 — 공개 한도 IP당 10분 120회), RICHGO_MAX_ERR_RATE(기본 0.05),
//           RICHGO_MAX_SEARCH(한 번에 새로 찾을 최대 단지 수, 기본 400)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [SEED, MAP, OUT] = process.argv.slice(2);
if (!OUT) { console.error('사용법: node collect.mjs SEED.tsv MAP.tsv OUT.txt'); process.exit(2); }

const HH_MIN = 50;            // 세대수 하한
const PRICE_MAX = 140000;     // 만원 (14억)
const EX_MIN = 63;            // 전용 ㎡
const INTERVAL = parseInt(process.env.RICHGO_INTERVAL_MS || '5200');
const MAX_ERR_RATE = parseFloat(process.env.RICHGO_MAX_ERR_RATE || '0.05');
const MAX_SEARCH = parseInt(process.env.RICHGO_MAX_SEARCH || '400');
const URL = 'https://m.richgo.ai/api/mcp';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let last = 0, calls = 0;
async function call(name, args) {
  let err;
  for (let t = 0; t < 4; t++) {
    const wait = last + INTERVAL - Date.now(); if (wait > 0) await sleep(wait);
    last = Date.now(); calls++;
    try {
      const r = await fetch(URL, { method: 'POST', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', 'User-Agent': 'richgo-daily (github actions)' },
        body: JSON.stringify({ jsonrpc: '2.0', id: calls, method: 'tools/call', params: { name, arguments: args } }) });
      if (r.status === 429) { err = new Error('HTTP 429'); await sleep(60000 * (t + 1)); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const txt = await r.text();
      const j = JSON.parse(txt.trim().startsWith('{') ? txt : txt.split('data:').pop());
      if (j.error) throw new Error('RPC ' + JSON.stringify(j.error).slice(0, 120));
      if (j.result?.isError) throw new Error('TOOL ' + JSON.stringify(j.result.content).slice(0, 120));
      return j.result.structuredContent ?? JSON.parse(j.result.content?.[0]?.text || '{}');
    } catch (e) { err = e; await sleep(2000 * 2 ** t); }
  }
  throw err;
}

const norm = (s) => (s || '').replace(/\(.*?\)|아파트|\s/g, '').toLowerCase();
const num = (s) => parseFloat(String(s ?? '').split('~')[0]) || 0;

// 시드·캐시 읽기
const seed = readFileSync(SEED, 'utf-8').trim().split('\n').slice(1).map(l => { const [gu, dn, aseq, apt] = l.split('\t'); return { gu, dn, aseq, apt }; });
const map = {};
if (existsSync(MAP)) for (const l of readFileSync(MAP, 'utf-8').trim().split('\n').slice(1)) {
  const [aseq, gu, dn, apt, id, rname] = l.split('\t'); if (aseq) map[aseq] = { id, rname };
}
const t0 = Date.now(); const err = [];
console.log('대상 단지', seed.length, '캐시', Object.keys(map).length);

// 1) 리치고 단지 ID 찾기 (캐시에 없는 단지만)
let searched = 0;
for (const s of seed) {
  if (map[s.aseq] || searched >= MAX_SEARCH) continue;
  searched++;
  try {
    const q = (s.dn + ' ' + s.apt.replace(/\(.*?\)/g, '')).slice(0, 40);
    const res = (await call('search_apartments', { query: q })).results || [];
    const cand = res.filter(r => (r.address || '').includes(s.gu));
    const hit = cand.find(r => norm(r.name) === norm(s.apt)) || cand.find(r => norm(r.name).includes(norm(s.apt)) || norm(s.apt).includes(norm(r.name))) || (cand.length === 1 ? cand[0] : null);
    map[s.aseq] = hit ? { id: hit.danji_id, rname: hit.name } : { id: '-', rname: '' };
  } catch (e) { err.push('검색 ' + s.apt + ' ' + e.message); }
  if (searched % 50 === 0) console.log('검색', searched);
}
writeFileSync(MAP, '아실코드\t구\t동\t단지명\t리치고ID\t리치고단지명\n' +
  seed.filter(s => map[s.aseq]).map(s => [s.aseq, s.gu, s.dn, s.apt, map[s.aseq].id, map[s.aseq].rname].join('\t')).join('\n') + '\n');
console.log('새로 검색', searched, '매핑 실패', seed.filter(s => map[s.aseq]?.id === '-').length);

// 2) 단지 개요(평형별 매물 수·호가 범위)
const rows = []; const seen = new Set(); let done = 0, skipDong = 0;
const targets = seed.filter(s => map[s.aseq] && map[s.aseq].id !== '-');
for (const s of targets) {
  const id = map[s.aseq].id; if (seen.has(id)) continue; seen.add(id);
  try {
    const o = await call('get_apartment_overview', { danji_id: id });
    const jibun = o.address?.jibun || '';
    if (!jibun.includes(s.dn.replace(/\d+가$/, ''))) { skipDong++; map[s.aseq].id = '-'; continue; } // 동이 다르면 다른 단지로 보고 제외
    const hh = o.households || 0; const mv = parseInt((o.construct_date || '0').slice(0, 4)) || 0;
    const tflr = (String(o.floors || '').match(/\d+/g) || []).pop() || '';  // '5~11층' → 11
    if (hh < HH_MIN) continue;
    for (const p of o.pyeongs || []) {
      const ex = num(p.private_area_m2), sp = num(p.supply_area_m2), L = p.sale_listings || {};
      if (!L.count || L.asking_min_manwon == null || ex < EX_MIN || L.asking_min_manwon > PRICE_MAX) continue;
      const minp = L.asking_min_manwon, maxp = L.asking_max_manwon ?? minp;
      const rp = p.richgo_sale_price_manwon ? `리치고 시세 ${(p.richgo_sale_price_manwon / 10000).toFixed(1)}억` : '';
      const lt = p.latest_trade?.price_manwon ? `실거래 ${(p.latest_trade.price_manwon / 10000).toFixed(1)}억(${(p.latest_trade.contract_date || '').slice(2)})` : '';
      const desc = [`${p.pyeong}평`, rp, lt].filter(Boolean).join(' · ').replace(/\|/g, '/');
      rows.push([s.gu, s.dn, id, s.apt, hh, mv, ex, sp, 0, L.count, minp, Math.round((minp + maxp) / 2), maxp, '', '', tflr, desc.slice(0, 45), L.as_of || '', '0/0/0']);
    }
  } catch (e) { err.push('개요 ' + s.apt + ' ' + e.message); }
  if (++done % 50 === 0) console.log('개요', done, '/', targets.length);
}
// 동 불일치로 제외한 단지는 캐시에 '-' 로 남겨 다음부터 건너뛴다
writeFileSync(MAP, '아실코드\t구\t동\t단지명\t리치고ID\t리치고단지명\n' +
  seed.filter(s => map[s.aseq]).map(s => [s.aseq, s.gu, s.dn, s.apt, map[s.aseq].id, map[s.aseq].rname].join('\t')).join('\n') + '\n');

const errRate = err.length / Math.max(1, searched + done);
console.log(JSON.stringify({ seed: seed.length, searched, overview: done, dongMismatch: skipDong, groups: rows.length, calls, err: err.length, errRate: +errRate.toFixed(3), sec: Math.round((Date.now() - t0) / 1000) }));
if (err.length) console.log('오류 예시:', err.slice(0, 5).join(' / '));
if (!rows.length) { console.error('수집 결과 0건 — 접속 차단 또는 응답 구조 변경'); process.exit(1); }
if (errRate > MAX_ERR_RATE) { console.error('오류율 초과', errRate); process.exit(1); }
writeFileSync(OUT, rows.map(r => r.join('|')).join('\n') + '\n', 'utf-8');
console.log('저장', OUT, rows.length, '행');
