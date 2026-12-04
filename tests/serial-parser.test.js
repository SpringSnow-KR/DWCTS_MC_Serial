// 실행: node tests/serial-parser.test.js  (외부 패키지 불필요)
'use strict';
const assert = require('assert');
const { parseSerialLine } = require('../js/serial-parser');

const cases = [
  ['URL QR', 'https://cru.to/?p=CT1000P3SSD8&s=2117E5A1B2C3&o=x',
    { type: 'type2', serial: '2117E5A1B2C3', model: 'CT1000P3SSD8', warnings: [] }],
  ['URL QR 대문자(CapsLock)', 'HTTPS://CRU.TO/?P=CT500&S=2117e5a1b2c3',
    { type: 'type2', serial: '2117E5A1B2C3', model: 'CT500', warnings: [] }],
  ['URL QR 한글 자판', 'HT센://ㅊ겨.새/?ㅔ=CT500&ㄴ=2117E5A1B2C3',
    { type: 'type2', serial: '2117E5A1B2C3', model: 'CT500' }],
  ['SN/PN QR + 구분자', 'PN:CT2000T500SSD8;SN:2117E5A1B2C3;DATE:2021',
    { type: 'type2', serial: '2117E5A1B2C3', model: 'CT2000T500SSD8', warnings: [] }],
  ['SN/MPN QR', 'MPN: CT1000 SN: 2117E5A1B2C3',
    { type: 'type2', serial: '2117E5A1B2C3', model: 'CT1000' }],
  ['메모리', 's802abcdefghijklmn1',
    { type: 'type1', serialWithS: 'S802ABCDEFGHIJKLMN1', serialWithoutS: '802ABCDEFGHIJKLMN1', warnings: [] }],
  ['순수 바코드', '21172ed24d6b',
    { type: 'type2', serial: '21172ED24D6B', model: null, warnings: [] }],
  ['제어문자 제거', '\x1d21172ED24D6B\x1e',
    { type: 'type2', serial: '21172ED24D6B' }],
  ['미확인', 'hello world', { type: 'unknown' }],
];

let fail = 0;
for (const [name, input, expected] of cases) {
  try {
    const r = parseSerialLine(input);
    for (const k of Object.keys(expected)) assert.deepStrictEqual(r[k], expected[k], k);
    console.log('PASS', name);
  } catch (e) {
    fail++;
    console.log('FAIL', name, '-', e.message);
  }
}

// 경고 케이스
assert.strictEqual(parseSerialLine(''), null);
assert.strictEqual(parseSerialLine('   '), null);
assert.strictEqual(parseSerialLine('21172ED24D6').warnings.length, 1);       // 11자리
assert.strictEqual(parseSerialLine('S802ABC').warnings.length, 1);           // 메모리 길이 이상
assert.ok(parseSerialLine('SN:2117G5A1B2C3').warnings.some(w => w.includes('A-F'))); // 허용 외 문자
console.log('PASS 경고/빈 줄');

// 중복 판정: 형식이 달라도 같은 시리얼이면 같은 키
const { dedupKey, toSinoKorean } = require('../js/serial-parser');
assert.strictEqual(
  dedupKey(parseSerialLine('https://cru.to/?p=CT500&s=2117E5A1B2C3')),
  dedupKey(parseSerialLine('PN:CT500;SN:2117e5a1b2c3')));
assert.notStrictEqual(dedupKey(parseSerialLine('S802ABCDEFGHIJKLMN1')), dedupKey(parseSerialLine('S802ABCDEFGHIJKLMN2')));
assert.strictEqual(dedupKey(parseSerialLine('hello')), null);
console.log('PASS 중복 키');

// 한자어 수사
const sino = { 1: '일', 5: '오', 10: '십', 11: '십일', 20: '이십', 100: '백', 101: '백일', 110: '백십',
  125: '백이십오', 200: '이백', 1000: '천', 2024: '이천이십사' };
for (const [n, w] of Object.entries(sino)) assert.strictEqual(toSinoKorean(n), w, n);
console.log('PASS 한자어 수사');

if (fail) { console.log(`\n${fail}건 실패`); process.exit(1); }
console.log('\n모두 통과');
