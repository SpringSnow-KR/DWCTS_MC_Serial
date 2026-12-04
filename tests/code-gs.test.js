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
  return { type: r.type, serial: r.type === 'type1' ? r.serialWithS : r.serial,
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

console.log('\nCode.gs 모두 통과');
