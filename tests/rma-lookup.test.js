// 실행: node tests/rma-lookup.test.js - SAP 조회 엑셀 해석 / 매칭 / 집계 검증
'use strict';
const assert = require('assert');
const R = require('../js/rma-lookup');

const head = ['선택', 'Serial No', 'Mat Desc', 'Created on'];
const normal = [head,
  ['', 'S802C1C2423E692E8A7', 'CT16G4DFRA32AT', '2024-11-06'],
  ['', '2452E8DBF71F', 'CT4000X9SSD9', '2025-01-01'],
  ['', 'S802C1A2501EB1251E9', 'CT16G56C46U5T', '2025-01-08']];
// 10월 파일처럼 열 내용이 뒤바뀐 경우 (Serial No 열에 제품명)
const swapped = [head,
  ['', 'CP2K16G4DFRA32A', 'S802C1A2517EB531C23', '2025-10-24'],
  ['', 'CT8G4DFRA32A', 'S802C1A2211E7106AF0', '2022-03-23']];

let r = R.parseSapMatrix(normal);
assert.strictEqual(r.count, 3);
assert.strictEqual(r.swapped, false);
assert.strictEqual(r.map['S802C1C2423E692E8A7'], 'CT16G4DFRA32AT');
r = R.parseSapMatrix(swapped);
assert.strictEqual(r.swapped, true);
assert.strictEqual(r.map['S802C1A2517EB531C23'], 'CP2K16G4DFRA32A');
// 제목 줄이 위에 더 있어도 헤더를 찾음
assert.strictEqual(R.parseSapMatrix([['조회 결과'], [], ...normal]).count, 3);
// 같은 시리얼 두 번: 먼저 나온 것 + conflicts 집계
r = R.parseSapMatrix([...normal, ['', '2452E8DBF71F', 'OTHER', '']]);
assert.strictEqual(r.map['2452E8DBF71F'], 'CT4000X9SSD9');
assert.strictEqual(r.conflicts, 1);
assert.throws(() => R.parseSapMatrix([['a', 'b'], ['1', '2']]), /열 이름/);
assert.throws(() => R.parseSapMatrix([head, ['', 'abc', 'def', '']]), /시리얼 열/);
console.log('PASS SAP 엑셀 해석');

const map = R.parseSapMatrix(normal).map;
const mem = { type: 'type1', serial: 'S802C1C2423E692E8A7', serialWithoutS: '802C1C2423E692E8A7', model: '' };
const sto = { type: 'type2', serial: '2452E8DBF71F', model: 'CT4000X9SSD9' };
assert.deepStrictEqual(R.lookupRow(map, mem), { confirmed: 'CT16G4DFRA32AT', status: '조회됨' });
assert.deepStrictEqual(R.lookupRow(map, sto), { confirmed: 'CT4000X9SSD9', status: '일치' });
assert.strictEqual(R.lookupRow(map, { ...sto, model: 'CT1' }).status, '불일치');
assert.strictEqual(R.lookupRow(map, { type: 'type2', serial: '2452E8DBF71F', model: 'CT4000X9SSD' }).status, '불일치');
// SAP 쪽 T / -T 접미는 같은 제품으로 봄
assert.strictEqual(R.sameModel('CT16G56C46U5', 'CT16G56C46U5T'), true);
assert.strictEqual(R.sameModel('CT1000E100SSD8', 'CT1000E100SSD8-T'), true);
assert.strictEqual(R.sameModel('CT1000E100SSD8T', 'CT1000E100SSD8'), false);
// SAP에 S 없이 들어 있어도 찾음
const noS = { '802C1C2423E692E8A7': 'X1' };
assert.strictEqual(R.findModel(noS, mem), 'X1');
// 못 찾음 / 수동 값 보존
assert.deepStrictEqual(R.lookupRow(map, { type: 'type2', serial: 'AAAAAAAAAAAA', model: 'CT9' }), { confirmed: '', status: '미조회' });
assert.deepStrictEqual(R.lookupRow(map, { type: 'type2', serial: 'AAAAAAAAAAAA', confirmed: 'MINE', status: '수동' }), { confirmed: 'MINE', status: '수동' });
// SAP에서 찾으면 수동 값보다 SAP 우선
assert.strictEqual(R.lookupRow(map, { ...sto, confirmed: 'MINE', status: '수동' }).confirmed, 'CT4000X9SSD9');
console.log('PASS 매칭');

const sum = R.summarize([
  { brand: 'crucial', confirmed: 'B' }, { brand: 'crucial', confirmed: 'A' }, { brand: 'crucial', confirmed: 'A' },
  { brand: 'micron', confirmed: 'M1' }, { brand: 'micron', confirmed: '' }, { brand: '', confirmed: '' }]);
assert.deepStrictEqual(sum.list.map(x => x.brand + x.model + x.count), ['crucialA2', 'crucialB1', 'micronM11']);
assert.deepStrictEqual(sum.byBrand, { crucial: 4, micron: 2 });
assert.strictEqual(sum.unresolved, 2);
assert.strictEqual(sum.total, 6);
console.log('PASS 집계');
console.log('\nrma-lookup 모두 통과');
