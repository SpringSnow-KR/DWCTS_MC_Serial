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
assert.deepStrictEqual(R.lookupRow(map, mem), { confirmed: 'CT16G4DFRA32AT', status: '조회됨', info: null });
assert.deepStrictEqual(R.lookupRow(map, sto), { confirmed: 'CT4000X9SSD9', status: '일치', info: null });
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
assert.deepStrictEqual(R.lookupRow(map, { type: 'type2', serial: 'AAAAAAAAAAAA', model: 'CT9' }), { confirmed: '', status: '미조회', info: null });
assert.deepStrictEqual(R.lookupRow(map, { type: 'type2', serial: 'AAAAAAAAAAAA', confirmed: 'MINE', status: '수동' }), { confirmed: 'MINE', status: '수동', info: null });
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

// ---- SAP 부가정보 + 조회불가 ----
const full = [
  ['선택', 'Serial No', 'Mat Desc', 'Created on', 'Sales order', 'SO Item No', 'Delivery', 'Batch'],
  ['', 'S802C0F23033DC19FD5', 'MTC40F2046S1RC48BA1R', '2024-01-03', '0609521605', '1910', '0423688496', 'B1'],
  ['', '2452E8DBF71F', '', '', '', '', '', ''],                 // 시리얼만 있고 값 없음
  ['', '2452E8DBF71F', '', '', '', '', '', ''],                 // 같은 빈 줄 반복
  ['', 'AAAAAAAAAAAA', '', '', '', '', '', ''],
  ['', 'AAAAAAAAAAAA', 'CT1', '2025-01-01', '1', '2', '3', '']];  // 빈 줄 뒤에 값 있는 줄 -> 값 사용
const fr = R.parseSapMatrix(full);
assert.strictEqual(fr.count, 3);
assert.strictEqual(fr.map['2452E8DBF71F'], '');
assert.strictEqual(fr.map['AAAAAAAAAAAA'], 'CT1');
assert.deepStrictEqual(fr.info['S802C0F23033DC19FD5'], { created: '2024-01-03', order: '0609521605', item: '1910', delivery: '0423688496' });
// 메모리: S 없는 시리얼로도 찾고, 앞자리 0 유지
let m = R.lookupRow(fr.map, { type: 'type1', serial: 'S802C0F23033DC19FD5', serialWithoutS: '802C0F23033DC19FD5', model: 'MTC40F2046S1RC48BA1' }, fr.info);
assert.deepStrictEqual(m, { confirmed: 'MTC40F2046S1RC48BA1R', status: '불일치', info: fr.info['S802C0F23033DC19FD5'] });
// 조회불가: SAP에 시리얼 있는데 값 없음 (미조회와 구분)
m = R.lookupRow(fr.map, { type: 'type2', serial: '2452E8DBF71F', model: 'CT4000X9SSD9' }, fr.info);
assert.strictEqual(m.status, '조회불가');
assert.strictEqual(m.confirmed, '');
assert.strictEqual(R.lookupRow(fr.map, { type: 'type2', serial: 'FFFFFFFFFFFF' }, fr.info).status, '미조회');
// 조회불가여도 손으로 고친 값은 유지
m = R.lookupRow(fr.map, { type: 'type2', serial: '2452E8DBF71F', confirmed: 'FIXED', status: '수동' }, fr.info);
assert.deepStrictEqual([m.confirmed, m.status], ['FIXED', '수동']);
// 부가정보 열이 없는 파일도 에러 없이 빈 값
assert.deepStrictEqual(R.parseSapMatrix(normal).info['2452E8DBF71F'], { created: '2025-01-01', order: '', item: '', delivery: '' });
// 메모리: SAP에 'S802...' 줄과 '802...' 줄이 따로 있을 때
const memRow = { type: 'type1', serial: 'S802C0F23033DC19FD5', serialWithoutS: '802C0F23033DC19FD5', model: '' };
const both = R.parseSapMatrix([
  ['선택', 'Serial No', 'Mat Desc', 'Created on', 'Sales order', 'SO Item No', 'Delivery'],
  ['', 'S802C0F23033DC19FD5', '', '', '', '', ''],                       // S 포함 줄은 비어 있고
  ['', '802C0F23033DC19FD5', 'MTC40F', '2024-01-03', '0609521605', '1910', '0423688496'], // S 뺀 줄에 값
  ['', 'S802C0F23033DC19FD6', 'AAA', '2024-02-02', '1', '2', '3'],       // S 포함 줄에만 값
  ['', '802C0F23033DC19FD6', '', '', '', '', ''],
  ['', 'S802C0F23033DC19FD7', 'S-VAL', 'c1', 'o1', 'i1', 'd1'],          // 둘 다 값 -> S 포함 우선
  ['', '802C0F23033DC19FD7', 'N-VAL', 'c2', 'o2', 'i2', 'd2'],
  ['', 'S802C0F23033DC19FD8', '', '', '', '', ''],                       // 둘 다 비어 있음
  ['', '802C0F23033DC19FD8', '', '', '', '', ''],
]);
const mr = n => ({ type: 'type1', serial: 'S802C0F23033DC19FD' + n, serialWithoutS: '802C0F23033DC19FD' + n, model: '' });
let x = R.lookupRow(both.map, mr(5), both.info);
assert.deepStrictEqual([x.confirmed, x.status, x.info.order], ['MTC40F', '조회됨', '0609521605']); // S 뺀 줄 값 사용
x = R.lookupRow(both.map, mr(6), both.info);
assert.deepStrictEqual([x.confirmed, x.status, x.info.order], ['AAA', '조회됨', '1']);            // S 포함 줄 값 사용
x = R.lookupRow(both.map, mr(7), both.info);
assert.deepStrictEqual([x.confirmed, x.info.order], ['S-VAL', 'o1']);                              // 둘 다 있으면 S 포함 우선
x = R.lookupRow(both.map, mr(8), both.info);
assert.deepStrictEqual([x.confirmed, x.status], ['', '조회불가']);                                   // 둘 다 비어 있음
assert.strictEqual(R.lookupRow(both.map, mr(9), both.info).status, '미조회');                        // 아예 없음
console.log('PASS SAP 부가정보 / 조회불가 / S 유무 두 줄');
console.log('\nrma-lookup 모두 통과');

// ---- 2K 세트 ----
assert.strictEqual(R.to2K('CP16G56C46U5'), 'CP2K16G56C46U5');
assert.strictEqual(R.to2K('CT16G56C46U5T'), 'CT2K16G56C46U5T');
assert.strictEqual(R.to2K('CP2K16G56C46U5'), 'CP2K16G56C46U5'); // 이미 2K면 그대로
assert.strictEqual(R.to2K('ct2k16g'), 'ct2k16g');
assert.strictEqual(R.to2K(''), '');
assert.deepStrictEqual(R.kitCheck('CP2K16G', 'CP2K16G'), { a: 'CP2K16G', b: 'CP2K16G', warn: '' });
assert.strictEqual(R.kitCheck('CP16G', 'CP2K16G').warn, '');                       // 2K 유무만 다르면 같은 제품
assert.deepStrictEqual(R.kitCheck('CP2K16G', ''), { a: 'CP2K16G', b: 'CP2K16G', warn: '한쪽 시리얼만 조회됨' });
assert.deepStrictEqual(R.kitCheck('', 'CP2K16G'), { a: 'CP2K16G', b: 'CP2K16G', warn: '한쪽 시리얼만 조회됨' });
assert.strictEqual(R.kitCheck('CP2K16G', 'CP2K32G').warn, '세트 두 시리얼의 제품명이 다름');
assert.deepStrictEqual(R.kitCheck('', ''), { a: '', b: '', warn: '' });
console.log('PASS 2K 세트 규칙');
console.log('\nrma-lookup(2K) 통과');
