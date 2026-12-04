/*
  rma-lookup.js : SAP 조회 엑셀 -> 시리얼 매칭 / 제품명별 집계 (순수 로직, 화면과 무관)
  - 브라우저: window.RmaLookup 로 사용
  - Node(테스트): require('./rma-lookup') 로 사용
*/
(function (root) {
  'use strict';

  // 시리얼처럼 생긴 값: 메모리 S802...(S 있거나 없거나) / 스토리지 12자리 0-9A-F
  var SERIAL_LIKE = /^(S?802[0-9A-Z]{10,}|[0-9A-F]{12})$/i;
  var SERIAL_HEADER = /^serial\s*no\.?$/i;
  var MODEL_HEADER = /^mat\.?\s*desc/i;
  // 도우미용 복사에 쓰는 SAP 열 (열 이름으로 찾음)
  var EXTRA_HEADERS = { created: /^created\s*on/i, order: /^sales\s*order/i, item: /^so\s*item/i, delivery: /^delivery/i };

  function cell(v) { return v === null || v === undefined ? '' : String(v).trim(); }

  // SAP 엑셀(2차원 배열) -> { map: {시리얼: 제품명}, count, conflicts }
  // 열 이름만 믿으면 안 됨: 어떤 달 파일은 'Serial No' 열에 제품명, 'Mat Desc' 열에 시리얼이 들어 있음.
  // 그래서 'Serial No' / 'Mat Desc' 두 열을 찾은 뒤, 내용이 시리얼처럼 생긴 쪽을 시리얼 열로 봄.
  function parseSapMatrix(matrix) {
    var headerRow = -1, c1 = -1, c2 = -1, extraCols = {};
    for (var r = 0; r < Math.min(matrix.length, 30) && headerRow < 0; r++) {
      var row = matrix[r] || [];
      var a = -1, b = -1, ex = {};
      for (var c = 0; c < row.length; c++) {
        var t = cell(row[c]);
        if (SERIAL_HEADER.test(t)) a = c;
        else if (MODEL_HEADER.test(t)) b = c;
        else Object.keys(EXTRA_HEADERS).forEach(function (k) { if (ex[k] === undefined && EXTRA_HEADERS[k].test(t)) ex[k] = c; });
      }
      if (a >= 0 && b >= 0) { headerRow = r; c1 = a; c2 = b; extraCols = ex; }
    }
    if (headerRow < 0) throw new Error("'Serial No' 와 'Mat Desc' 열 이름을 찾지 못했습니다. SAP 조회 엑셀이 맞는지 확인하세요.");

    var data = matrix.slice(headerRow + 1);
    var score = function (col) {
      var seen = 0, hit = 0;
      for (var i = 0; i < data.length && seen < 300; i++) {
        var v = cell((data[i] || [])[col]);
        if (!v) continue;
        seen++;
        if (SERIAL_LIKE.test(v)) hit++;
      }
      return seen ? hit / seen : 0;
    };
    var s1 = score(c1), s2 = score(c2);
    if (Math.max(s1, s2) < 0.5) throw new Error('시리얼 열을 판단하지 못했습니다. (시리얼처럼 보이는 값이 없음)');
    var serialCol = s1 >= s2 ? c1 : c2;
    var modelCol = serialCol === c1 ? c2 : c1;

    // map: 시리얼 -> 제품명 ('' = SAP에 시리얼만 있고 제품명이 없음 -> 조회불가)
    // info: 시리얼 -> { created, order, item, delivery }
    var map = {}, info = {}, count = 0, conflicts = 0;
    data.forEach(function (row) {
      row = row || [];
      var serial = cell(row[serialCol]).toUpperCase();
      if (!serial) return;
      var model = cell(row[modelCol]);
      var extra = {};
      ['created', 'order', 'item', 'delivery'].forEach(function (k) { extra[k] = extraCols[k] === undefined ? '' : cell(row[extraCols[k]]); });
      if (map[serial] === undefined) { map[serial] = model; info[serial] = extra; count++; }
      else if (map[serial] === '' && model) { map[serial] = model; info[serial] = extra; } // 빈 줄 뒤에 값 있는 줄이 나오면 그걸 사용
      else if (model && map[serial] !== model) conflicts++; // 같은 시리얼이 다른 제품명으로 두 번 -> 먼저 나온 것 사용
    });
    return { map: map, info: info, count: count, conflicts: conflicts, swapped: serialCol !== c1 };
  }

  // 메모리는 S 포함 -> S 제외 순서로, 스토리지는 시리얼 그대로 찾음. 못 찾으면 null
  function findModel(map, row) {
    var keys = row.type === 'type1'
      ? [row.serial, row.serialWithoutS, 'S' + row.serial.replace(/^S/, ''), row.serial.replace(/^S/, '')]
      : [row.serial];
    for (var i = 0; i < keys.length; i++) {
      var k = String(keys[i] || '').toUpperCase();
      if (k && map[k] !== undefined) return map[k];
    }
    return null;
  }

  // 스캔한 모델명과 SAP 제품명이 같은지 (SAP 쪽 끝의 T / -T 는 포장 구분이라 무시)
  function sameModel(scanned, sap) {
    var a = String(scanned || '').toUpperCase().replace(/\s+/g, '');
    var b = String(sap || '').toUpperCase().replace(/\s+/g, '');
    return a === b || a + 'T' === b || a + '-T' === b;
  }

  // 같은 규칙으로 SAP 부가정보(Created on 등) 찾기
  function findInfo(info, row) {
    var keys = row.type === 'type1'
      ? [row.serial, row.serialWithoutS, 'S' + row.serial.replace(/^S/, ''), row.serial.replace(/^S/, '')]
      : [row.serial];
    for (var i = 0; i < keys.length; i++) {
      var k = String(keys[i] || '').toUpperCase();
      if (k && info && info[k]) return info[k];
    }
    return null;
  }

  // 한 행 조회 -> { confirmed, status, info }
  //  status: 일치 | 불일치(SAP 값 있는데 조금 다름) | 조회됨(스캔에 모델명 없음)
  //          | 조회불가(SAP에 시리얼만 있고 값 없음) | 미조회(SAP에 시리얼 없음) | 수동(직접 고침)
  //  info: SAP의 { created, order, item, delivery } (없으면 null -> 시트에 저장된 값 유지)
  //  못 찾았거나 조회불가인데 이미 손으로 고친 값(수동)이 있으면 그대로 둠
  function lookupRow(map, row, infoMap) {
    var sap = findModel(map, row);
    if (sap === null || sap === '') {
      var status = sap === null ? '미조회' : '조회불가';
      if (row.confirmed && row.status === '수동') return { confirmed: row.confirmed, status: '수동', info: null };
      return { confirmed: '', status: status, info: sap === '' ? findInfo(infoMap, row) : null };
    }
    var st = !row.model ? '조회됨' : sameModel(row.model, sap) ? '일치' : '불일치';
    return { confirmed: sap, status: st, info: findInfo(infoMap, row) };
  }

  // 집계: 확정제품명(없으면 '(미확정)')별 개수, 브랜드별 합계
  //  rows: [{ brand, confirmed }]
  function summarize(rows) {
    var byModel = {}, byBrand = { crucial: 0, micron: 0 }, unresolved = 0;
    rows.forEach(function (r) {
      var brand = r.brand === 'micron' ? 'micron' : 'crucial';
      var model = r.confirmed || '';
      byBrand[brand]++;
      if (!model) { unresolved++; return; }
      var key = brand + '|' + model;
      byModel[key] = byModel[key] || { brand: brand, model: model, count: 0 };
      byModel[key].count++;
    });
    var list = Object.keys(byModel).map(function (k) { return byModel[k]; });
    list.sort(function (a, b) {
      if (a.brand !== b.brand) return a.brand === 'crucial' ? -1 : 1;
      return a.model < b.model ? -1 : a.model > b.model ? 1 : 0;
    });
    return { list: list, byBrand: byBrand, unresolved: unresolved, total: rows.length };
  }

  var api = { parseSapMatrix: parseSapMatrix, findModel: findModel, findInfo: findInfo, sameModel: sameModel, lookupRow: lookupRow, summarize: summarize };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.RmaLookup = api;
  }
})(typeof window !== 'undefined' ? window : this);
