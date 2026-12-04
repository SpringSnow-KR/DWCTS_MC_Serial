// 실행: node tests/code-gs.test.js  - apps-script/Code.gs 를 가짜 시트 환경에서 검증
'use strict';
const assert = require('assert');
const { makeEnv } = require('./gas-mock');
const { parseSerialLine, dedupKey } = require('../js/serial-parser');

const { ctx, ss, sheets } = makeEnv();
// google.script.run 처럼 주고받는 값을 JSON으로 한 번 거침
const G = new Proxy({}, { get: (_, fn) => (...args) => {
  const r = ctx[fn](...JSON.parse(JSON.stringify(args)));
  return r === undefined ? r : JSON.parse(JSON.stringify(r));
} });

// 화면이 보내는 것과 똑같이 item 만들기
const item = line => {
  const r = parseSerialLine(line);
  return { type: r.type, brand: r.brand, serial: r.type === 'type1' ? r.serialWithS : r.serial,
    serialWithoutS: r.serialWithoutS || '', model: r.model || '', desc: r.desc || '', warnings: r.warnings, raw: r.raw };
};

// 1) 시트 없음 -> 목록 비어 있음, 일반 시트는 무시
ss.insertSheet('시트1').getRange(1, 1, 1, 2).setValues([['아무', '데이터']]);
assert.deepStrictEqual(G.listScanSheets(), []);

// 2) 새 시트 만들기 / 이름 검사 / 다른 시트와 이름 충돌
const created = G.createScanSheet('2026-12-04 1차');
assert.strictEqual(created.name, '2026-12-04 1차');
assert.deepStrictEqual(created.sheets.map(s => s.name), ['2026-12-04 1차']);
assert.throws(() => G.createScanSheet('a/b'), /쓸 수 없습니다/);
assert.throws(() => G.createScanSheet('  '), /입력하세요/);
assert.throws(() => G.createScanSheet('시트1'), /다른 시트가 이미/);
assert.strictEqual(G.createScanSheet('2026-12-04 1차').name, '2026-12-04 1차'); // 같은 스캔 시트면 재사용
assert.strictEqual(sheets.length, 2);
console.log('PASS 시트 만들기');

// 3) 저장 + 중복 건너뛰기 + 숫자로 바뀌지 않음
const lines = [
  '(L)64GB 2RX4 PC5-4800B-RA0-1010-XT(S)802C0F23033DC184DF(P)MTC40F2046S1RC48BA1(c)IGCC',
  'SN:240446F1DF32MPN:MTFDKBK1T0QFM-1BD1AABYYPSID:576E6ADEA71959C442A7EDFF56BBCBEB',
  '240847640070', // 숫자만 있는 스토리지 시리얼: 텍스트로 남아야 함
];
let res = G.saveScans('2026-12-04 1차', lines.map(item));
assert.strictEqual(res.savedKeys.length, 3);
assert.strictEqual(res.total, 3);
const s = ss.getSheetByName('2026-12-04 1차');
const rows = s.getRange(2, 1, 3, 9).getValues();
assert.deepStrictEqual(rows[0].slice(1, 7), ['1', '메모리', 'S802C0F23033DC184DF', '802C0F23033DC184DF', 'MTC40F2046S1RC48BA1', '64GB 2RX4 PC5-4800B-RA0-1010-XT']);
assert.deepStrictEqual(rows[1].slice(1, 6), ['2', '스토리지', '240446F1DF32', '', 'MTFDKBK1T0QFM-1BD1AABYY']);
assert.strictEqual(rows[2][3], '240847640070');
assert.strictEqual(typeof rows[2][3], 'string');
console.log('PASS 저장');

// 4) 같은 시리얼 다시 저장 -> 건너뜀, 새 것만 이어서 순번 4
res = G.saveScans('2026-12-04 1차', [item(lines[0]), item('S802C0F23033DC19FCD'), item('S802C0F23033DC19FCD')]);
assert.deepStrictEqual(res.skippedKeys, ['M:S802C0F23033DC184DF', 'M:S802C0F23033DC19FCD']); // 이미 있음 + 같은 요청 안의 반복
assert.deepStrictEqual(res.savedKeys, ['M:S802C0F23033DC19FCD']);
assert.strictEqual(s.getRange(5, 2).getValues()[0][0], '4');
assert.strictEqual(res.total, 4);
console.log('PASS 중복 건너뛰기');

// 5) 시트 키 = 화면 dedupKey 규칙과 같아야 함
const keys = G.getSheetKeys('2026-12-04 1차').keys;
lines.forEach(l => assert.ok(keys.includes(dedupKey(parseSerialLine(l))), l));
console.log('PASS 키 규칙 일치');

// 6) 수식 주입 방지, 미확인/빈 항목 무시, 없는 시트 오류
G.createScanSheet('수식');
G.saveScans('수식', [{ type: 'type2', serial: 'ABCDEF123456', raw: '=IMPORTXML("x")', model: '+1', warnings: [] }, { type: 'unknown', raw: 'x' }]);
const f = ss.getSheetByName('수식').getRange(2, 1, 1, 9).getValues()[0];
assert.strictEqual(f[8], "'=IMPORTXML(\"x\")");
assert.strictEqual(f[5], "'+1");
assert.strictEqual(ss.getSheetByName('수식').getLastRow(), 2);
assert.throws(() => G.saveScans('없는시트', [item(lines[0])]), /찾을 수 없습니다/);
assert.throws(() => G.saveScans('수식', []), /없습니다/);
console.log('PASS 수식 차단/예외');

// 7) 브랜드 저장 + 12열 헤더
assert.deepStrictEqual(s.getRange(1, 10, 1, 3).getValues()[0], ['브랜드', '확정제품명', '조회상태']);
assert.deepStrictEqual(s.getRange(2, 10, 3, 1).getValues().map(r => r[0]), ['마이크론', '마이크론', '크루셜']);
console.log('PASS 브랜드 열');

// 8) RMA 조회: 행 읽기 -> 저장 -> 다시 읽기
let lk = G.getLookupRows('2026-12-04 1차');
assert.strictEqual(lk.rows.length, 4);
assert.deepStrictEqual(lk.rows[0], { row: 2, no: '1', type: 'type1', serial: 'S802C0F23033DC184DF', serialWithoutS: '802C0F23033DC184DF',
  model: 'MTC40F2046S1RC48BA1', raw: lk.rows[0].raw, brand: 'micron', confirmed: '', status: '',
  sap: { created: '', order: '', item: '', delivery: '' }, kit: { set: '', pos: '' } });
assert.strictEqual(lk.rows[1].type, 'type2');
let sv = G.saveLookup('2026-12-04 1차', [
  { row: 2, serial: 'S802C0F23033DC184DF', brand: 'micron', confirmed: 'MTC40F2046S1RC48BA1', status: '일치',
    sap: { created: '2024-01-03', order: '0609521605', item: '1910', delivery: '0423688496' } },
  { row: 4, serial: '240847640070', brand: 'crucial', confirmed: '', status: '미조회' },
  { row: 3, serial: 'ZZZZ', confirmed: 'X', status: '수동' },     // 시리얼 다름 -> 건너뜀
  { row: 99, serial: 'A', confirmed: 'X', status: '수동' },        // 없는 행 -> 건너뜀
]);
assert.deepStrictEqual(sv, { saved: 2, skipped: 2 });
lk = G.getLookupRows('2026-12-04 1차');
assert.deepStrictEqual([lk.rows[0].confirmed, lk.rows[0].status], ['MTC40F2046S1RC48BA1', '일치']);
// SAP 4개 값: 글자 그대로(앞자리 0 유지) 저장, sap 없이 저장하면 기존 값 유지
assert.deepStrictEqual(lk.rows[0].sap, { created: '2024-01-03', order: '0609521605', item: '1910', delivery: '0423688496' });
G.saveLookup('2026-12-04 1차', [{ row: 2, serial: 'S802C0F23033DC184DF', confirmed: 'MTC40F2046S1RC48BA1', status: '일치' }]);
assert.strictEqual(G.getLookupRows('2026-12-04 1차').rows[0].sap.order, '0609521605');
// 조회불가 상태 저장 (제품명 비어도 상태는 남음)
G.saveLookup('2026-12-04 1차', [{ row: 3, serial: '240446F1DF32', confirmed: '', status: '조회불가' }]);
assert.strictEqual(G.getLookupRows('2026-12-04 1차').rows[1].status, '조회불가');
assert.deepStrictEqual([lk.rows[2].confirmed, lk.rows[2].status], ['', '미조회']);
assert.deepStrictEqual([lk.rows[1].confirmed, lk.rows[1].status], ['', '']);
// 수동 수정 + 수식 차단 + 이상한 상태값 무시
G.saveLookup('2026-12-04 1차', [{ row: 4, serial: '240847640070', confirmed: '=1+1', status: '수동' }, { row: 3, serial: '240446F1DF32', confirmed: 'CT1', status: 'hack' }]);
lk = G.getLookupRows('2026-12-04 1차');
assert.strictEqual(lk.rows[2].confirmed, "'=1+1");
assert.strictEqual(lk.rows[1].status, ''); // 'hack' 같은 이상한 상태값은 버림
// 저장은 건드리지 않은 열(원본 9열)을 바꾸지 않음
assert.deepStrictEqual(s.getRange(2, 1, 1, 9).getValues()[0].slice(1, 4), ['1', '메모리', 'S802C0F23033DC184DF']);
console.log('PASS RMA 조회 저장');

// 9) 예전 시트(9열만)도 읽고 저장하면 12열로 자동 확장
const old = ss.insertSheet('옛날 시트');
old.getRange(1, 1, 1, 9).setValues([['저장일시', '순번', '유형', '시리얼', 'S제외', '모델명', '규격', '경고', '원본']]);
old.getRange(2, 1, 1, 9).setValues([['t', '1', '스토리지', '240847640070', '', 'CT500', '', '', 'raw']]);
lk = G.getLookupRows('옛날 시트');
assert.strictEqual(lk.rows.length, 1);
assert.strictEqual(lk.rows[0].brand, '');
assert.deepStrictEqual(old.getRange(1, 10, 1, 3).getValues()[0], ['브랜드', '확정제품명', '조회상태']);
G.saveLookup('옛날 시트', [{ row: 2, serial: '240847640070', brand: 'crucial', confirmed: 'CT500', status: '조회됨' }]);
assert.deepStrictEqual(old.getRange(2, 10, 1, 3).getValues()[0], ['크루셜', 'CT500', '조회됨']);
console.log('PASS 예전 시트 호환');

// 10) 2K 세트: 세트 번호는 시트 안에서 이어서 매김, 단품은 빈칸
G.createScanSheet('2K시트');
const kit = (line, no, pos) => ({ ...item(line), kit: { no, pos } });
let kr = G.saveScans('2K시트', [
  kit('S802C1A2543EBD5BE88', 1, 1), kit('S802C1A2547EBE407DE', 1, 2),
  item('S802C1A2517EB541460'),                                     // 단품
  kit('S802C1A2507EB2921F5', 2, 1), kit('S802C1A2550EBECD3CE', 2, 2)]);
assert.strictEqual(kr.savedKeys.length, 5);
let kl = G.getLookupRows('2K시트').rows;
assert.deepStrictEqual(kl.map(r => r.kit), [{ set: '1', pos: '1' }, { set: '1', pos: '2' }, { set: '', pos: '' }, { set: '2', pos: '1' }, { set: '2', pos: '2' }]);
// 두 번째 저장: 클라이언트 번호가 1부터 다시 시작해도 시트 번호는 이어서 3
G.saveScans('2K시트', [kit('S802C172321E80EB74C', 1, 1), kit('S802C1A2518EB5AA23C', 1, 2)]);
kl = G.getLookupRows('2K시트').rows;
assert.deepStrictEqual(kl.slice(5).map(r => r.kit), [{ set: '3', pos: '1' }, { set: '3', pos: '2' }]);
// 조회 결과 저장이 세트 열을 건드리지 않음
G.saveLookup('2K시트', [{ row: 2, serial: 'S802C1A2543EBD5BE88', brand: 'crucial', confirmed: 'CP2K16G56C46U5', status: '조회됨' }]);
kl = G.getLookupRows('2K시트').rows;
assert.deepStrictEqual([kl[0].kit, kl[0].confirmed], [{ set: '1', pos: '1' }, 'CP2K16G56C46U5']);
console.log('PASS 2K 세트 저장');

console.log('\nCode.gs 모두 통과');
