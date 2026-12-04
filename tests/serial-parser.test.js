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
  ['괄호 라벨 메모리', '(L)64GB 2RX4 PC5-4800B-RA0-1010-XT(S)802C0F23033DC184DF(P)MTC40F2046S1RC48BA1(c)IGCC',
    { type: 'type1', serialWithS: 'S802C0F23033DC184DF', serialWithoutS: '802C0F23033DC184DF',
      model: 'MTC40F2046S1RC48BA1', desc: '64GB 2RX4 PC5-4800B-RA0-1010-XT', warnings: [] }],
  ['괄호 라벨 메모리 (S 붙어 옴)', '(S)S802C0F23033DC19FCD(P)MTC40F2046S1RC48BA1',
    { type: 'type1', serialWithS: 'S802C0F23033DC19FCD', warnings: [] }],
  ['SN/MPN/PSID 구분자 없음', 'SN:240446F1DF32MPN:MTFDKBK1T0QFM-1BD1AABYYPSID:576E6ADEA71959C442A7EDFF56BBCBEB',
    { type: 'type2', serial: '240446F1DF32', model: 'MTFDKBK1T0QFM-1BD1AABYY', warnings: [] }],
  ['SN/MPN/PSID 구분자 없음 2', 'SN:24084764E600MPN:MTFDKBK1T0QFM-1BD1AABYYPSID:03B191BBA6A78DA8C7AAFD218343C394',
    { type: 'type2', serial: '24084764E600', model: 'MTFDKBK1T0QFM-1BD1AABYY', warnings: [] }],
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

// 브랜드 구분: 형식으로 판단 (마이크론 = 괄호 라벨 메모리 / SN+MPN+PSID 스토리지)
const brand = l => parseSerialLine(l).brand;
assert.strictEqual(brand('(L)64GB 2RX4(S)802C0F23033DC184DF(P)MTC40F2046S1RC48BA1(c)IGCC'), 'micron');
assert.strictEqual(brand('SN:240446F1DF32MPN:MTFDKBK1T0QFM-1BD1AABYYPSID:576E6ADEA71959C442A7EDFF56BBCBEB'), 'micron');
assert.strictEqual(brand('https://cru.to/?p=CT500&s=2117E5A1B2C3'), 'crucial');
assert.strictEqual(brand('PN:CT500P3;SN:2117E5A1B2C3'), 'crucial');
assert.strictEqual(brand('S802C0F220133D5146A'), 'crucial'); // S802C0F 로 시작해도 형식이 단독이면 크루셜
assert.strictEqual(brand('21172ED24D6B'), 'crucial');
// 모델명이 우선: SN/MPN 형식이어도 CT.. 제품이면 크루셜, 마이크론 형식 QR에 MT.. 제품이면 마이크론
assert.strictEqual(brand('SN:2117E5A1B2C3MPN:CT500MX500SSD1PSID:576E'), 'crucial');
assert.strictEqual(brand('MPN: CT1000 SN: 2117E5A1B2C3'), 'crucial');
assert.strictEqual(brand('SN:2117E5A1B2C3MPN:XYZ123PSID:576E'), 'micron'); // 모르는 이름이면 형식 기준
const { brandFromModel } = require('../js/serial-parser');
assert.deepStrictEqual(['MTC40F', 'MTFDKBK1T0', 'CT500', 'CP2K16G', 'BL8G32', 'XYZ', ''].map(brandFromModel),
  ['micron', 'micron', 'crucial', 'crucial', 'crucial', null, null]);
assert.strictEqual(brand('hello'), undefined);
// 크루셜 SSD도 'SN:.. MPN:CT.. PSID:..' / 'SN:.. PN:CT.. PSID: ..' 모양으로 찍힘 (PSID는 가짜 값)
// -> QR 모양만 보면 마이크론으로 오판하므로 MPN/PN 제품명으로 구분
assert.strictEqual(brand('SN:2416E8A7A004 MPN:CT500MX500SSD1 PSID:FAKEFAKEFAKE'), 'crucial');
assert.strictEqual(brand('SN:2533522D66AA PN:CT500T500SSD8 PSID: FAKEFAKEFAKE'), 'crucial');
assert.strictEqual(brand('SN:2404E892F550 MPN:CT240BX500SSD1'), 'crucial');
assert.strictEqual(brand('SN:24084764ED78MPN:MTFDKBK1T0QFM-1BD1AABYYPSID:FAKEFAKEFAKE'), 'micron');
console.log('PASS 브랜드 구분');

// 중복 판정: 형식이 달라도 같은 시리얼이면 같은 키
const { dedupKey, toSinoKorean } = require('../js/serial-parser');
assert.strictEqual(
  dedupKey(parseSerialLine('https://cru.to/?p=CT500&s=2117E5A1B2C3')),
  dedupKey(parseSerialLine('PN:CT500;SN:2117e5a1b2c3')));
assert.notStrictEqual(dedupKey(parseSerialLine('S802ABCDEFGHIJKLMN1')), dedupKey(parseSerialLine('S802ABCDEFGHIJKLMN2')));
assert.strictEqual(dedupKey(parseSerialLine('hello')), null);
// 괄호 라벨 QR과 S802 단독 바코드는 같은 메모리면 중복
assert.strictEqual(
  dedupKey(parseSerialLine('(L)64GB(S)802C0F23033DC184DF(P)MTC40F2046S1RC48BA1')),
  dedupKey(parseSerialLine('S802C0F23033DC184DF')));
console.log('PASS 중복 키');

// 한자어 수사
const sino = { 1: '일', 5: '오', 10: '십', 11: '십일', 20: '이십', 100: '백', 101: '백일', 110: '백십',
  125: '백이십오', 200: '이백', 1000: '천', 2024: '이천이십사' };
for (const [n, w] of Object.entries(sino)) assert.strictEqual(toSinoKorean(n), w, n);
console.log('PASS 한자어 수사');

if (fail) { console.log(`\n${fail}건 실패`); process.exit(1); }
console.log('\n모두 통과');
