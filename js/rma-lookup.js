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

  // SAP에서 시리얼 찾기 -> { key, model }  (못 찾으면 null)
  //  메모리: SAP에 'S802...' 줄과 '802...' 줄이 따로 있을 수 있음. 둘 다 보고 제품명이 있는 쪽을 씀
  //   (둘 다 있으면 S 포함 줄 우선, 둘 다 비어 있으면 model '' = 조회불가)
  //  스토리지: 시리얼 그대로
  function locate(map, row) {
    var serial = String(row.serial || '');
    var keys = row.type === 'type1'
      ? [serial, row.serialWithoutS, 'S' + serial.replace(/^S/, ''), serial.replace(/^S/, '')]
      : [serial];
    var empty = null;
    for (var i = 0; i < keys.length; i++) {
      var k = String(keys[i] || '').toUpperCase();
      if (!k || map[k] === undefined) continue;
      if (map[k] !== '') return { key: k, model: map[k] };
      if (!empty) empty = { key: k, model: '' };
    }
    return empty;
  }

  // 제품명만 필요할 때: 제품명 / '' (SAP에 시리얼만 있음) / null (SAP에 없음)
  function findModel(map, row) {
    var f = locate(map, row);
    return f ? f.model : null;
  }

  // 스캔한 모델명과 SAP 제품명이 같은지 (SAP 쪽 끝의 T / -T 는 포장 구분이라 무시)
  function sameModel(scanned, sap) {
    var a = String(scanned || '').toUpperCase().replace(/\s+/g, '');
    var b = String(sap || '').toUpperCase().replace(/\s+/g, '');
    return a === b || a + 'T' === b || a + '-T' === b;
  }

  // 한 행 조회 -> { confirmed, status, info }
  //  status: 일치 | 불일치(SAP 값 있는데 조금 다름) | 조회됨(스캔에 모델명 없음)
  //          | 조회불가(SAP에 시리얼만 있고 값 없음) | 미조회(SAP에 시리얼 없음) | 수동(직접 고침)
  //  info: SAP의 { created, order, item, delivery } (없으면 null -> 시트에 저장된 값 유지)
  //  SAP 값이 없는(조회불가/미조회) 건은 손으로 고친 값이 있어도 상태는 그대로 둠
  //  (손으로 고친 이름은 유지하되 SAP 값이 없으니 계속 조회불가/미조회로 보임)
  function lookupRow(map, row, infoMap) {
    var f = locate(map, row);
    var info = f && infoMap && infoMap[f.key] ? infoMap[f.key] : null;
    if (!f || f.model === '') {
      var status = !f ? '미조회' : '조회불가';
      if (row.confirmed && row.status === '수동') return { confirmed: row.confirmed, status: '수동', info: null };
      return { confirmed: '', status: status, info: info };
    }
    var st = !row.model ? '조회됨' : sameModel(row.model, f.model) ? '일치' : '불일치';
    return { confirmed: f.model, status: st, info: info };
  }

  // 2K 세트 제품명: SAP이 CT16G..., CP16G... 처럼 2K 없이 줘도 세트로 찍었으면 CT2K16G..., CP2K16G... 로 확정
  //  (CT/CP 바로 뒤에 2K 삽입. 이미 2K가 있으면 그대로)
  function to2K(model) {
    var m = String(model || '').trim();
    if (!m) return m;
    return /^(CT|CP)2K/i.test(m) ? m : m.replace(/^(CT|CP)/i, function (p) { return p + '2K'; });
  }

  // 2K 세트(시리얼 2개)의 제품명 점검: a, b = 두 시리얼의 확정 제품명 ('' = 없음)
  //  -> { a, b, warn }  한쪽만 있으면 없는 쪽을 같은 이름으로 채우고 경고, 서로 다르면 그대로 두고 경고
  function kitCheck(a, b) {
    a = a || ''; b = b || '';
    if (!a && !b) return { a: a, b: b, warn: '' };
    if (!a) return { a: b, b: b, warn: '한쪽 시리얼만 조회됨' };
    if (!b) return { a: a, b: a, warn: '한쪽 시리얼만 조회됨' };
    return { a: a, b: b, warn: to2K(a).toUpperCase() === to2K(b).toUpperCase() ? '' : '세트 두 시리얼의 제품명이 다름' };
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

  var api = { parseSapMatrix: parseSapMatrix, findModel: findModel, locate: locate, sameModel: sameModel, lookupRow: lookupRow, summarize: summarize, to2K: to2K, kitCheck: kitCheck };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.RmaLookup = api;
  }
})(typeof window !== 'undefined' ? window : this);
