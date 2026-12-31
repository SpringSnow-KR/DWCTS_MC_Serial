/**
 * ============================================================
 *  QR 시리얼 추출기 - 구글 시트 저장용 서버 코드 (Google Apps Script)
 * ============================================================
 * 이 파일은 손으로 관리하는 원본입니다. (Index/Style/Parser/App.html 은
 * tools/build-gas.js 가 자동으로 만들어 줍니다)
 *
 * 저장 방식
 *  - 작업 묶음(분기점)마다 시트 탭을 하나씩 씁니다. 예: "2026-12-04 1차"
 *  - 웹앱 화면에서 시트를 고르거나 새로 만든 뒤 '시트에 저장'을 누르면
 *    중복·인식실패를 뺀 정상 건만 그 시트 맨 아래에 이어서 저장됩니다.
 *  - 같은 시트에 이미 있는 시리얼은 다시 저장하지 않습니다(중복 방지).
 *  - 1행 헤더가 아래 SCAN_HEADERS 와 같은 시트만 "스캔 시트"로 인식합니다.
 *    (같은 스프레드시트의 다른 시트는 건드리지 않습니다)
 * ============================================================
 */

// 별도 스프레드시트에 저장하려면 그 주소의 /d/ 와 /edit 사이 ID를 넣으세요.
// 비워두면 이 스크립트가 붙어 있는 스프레드시트에 저장합니다.
var SPREADSHEET_ID = '';

// 1~9열: 스캔 저장 시 기록. 이 9개 헤더가 맞는 시트만 "스캔 시트"로 인식합니다.
var SCAN_HEADERS = ['저장일시', '순번', '유형', '시리얼', 'S제외', '모델명', '규격', '경고', '원본'];
// 10~12열: 브랜드(스캔 시 기록) + RMA 조회 탭이 채우는 값. 예전 시트엔 처음 쓸 때 자동으로 만듭니다.
// 13~16열: SAP에서 가져온 값 ("도우미용 복사"에 쓰임)
// 17~18열: 2K 세트 제품(CT2K/CP2K)의 세트 번호(시트 안에서 유일)와 세트 안 순서(1, 2). 단품은 빈칸
var EXTRA_HEADERS = ['브랜드', '확정제품명', '조회상태', 'Created on', 'Sales order', 'SO Item No', 'Delivery', '2K세트', '세트순서'];
var ALL_HEADERS = SCAN_HEADERS.concat(EXTRA_HEADERS);
var COL = { type: 3, serial: 4, brand: 10, confirmed: 11, status: 12, sap: 13, kitSet: 17, kitPos: 18 }; // 1부터 시작하는 열 번호
var BRAND_LABEL = { crucial: '크루셜', micron: '마이크론' };
var LOOKUP_STATUS = ['일치', '불일치', '조회됨', '조회불가', '미조회', '수동'];

// ------------------------------------------------------------
// 웹앱 진입점
// ------------------------------------------------------------
function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('QR 시리얼 추출기')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Index.html 안에서 Style/Parser/App.html 을 끼워 넣기 위한 함수
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ------------------------------------------------------------
// 내부 유틸
// ------------------------------------------------------------
function spreadsheet_() {
  return SPREADSHEET_ID
    ? SpreadsheetApp.openById(SPREADSHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
}

function isScanSheet_(sheet) {
  if (sheet.getLastColumn() < SCAN_HEADERS.length) return false;
  var head = sheet.getRange(1, 1, 1, SCAN_HEADERS.length).getValues()[0];
  return SCAN_HEADERS.every(function (h, i) { return String(head[i]).trim() === h; });
}

// 10~12열 헤더가 없으면 만들어 줍니다. (이미 있으면 아무것도 안 함, lock 안에서 부르세요)
function ensureExtraColumns_(sheet) {
  if (sheet.getMaxColumns() < ALL_HEADERS.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), ALL_HEADERS.length - sheet.getMaxColumns());
  }
  var head = sheet.getRange(1, SCAN_HEADERS.length + 1, 1, EXTRA_HEADERS.length).getValues()[0];
  var ok = EXTRA_HEADERS.every(function (h, i) { return String(head[i]).trim() === h; });
  if (ok) return;
  sheet.getRange(1, SCAN_HEADERS.length + 1, sheet.getMaxRows(), EXTRA_HEADERS.length).setNumberFormat('@');
  sheet.getRange(1, SCAN_HEADERS.length + 1, 1, EXTRA_HEADERS.length).setValues([EXTRA_HEADERS]).setFontWeight('bold');
}

function getScanSheet_(name) {
  var sheet = spreadsheet_().getSheetByName(String(name || ''));
  if (!sheet || !isScanSheet_(sheet)) {
    throw new Error('"' + name + '" 스캔 시트를 찾을 수 없습니다. 새로고침 후 다시 골라주세요.');
  }
  return sheet;
}

// 중복 판정 키. 화면(serial-parser.js 의 dedupKey)과 똑같은 규칙이어야 합니다.
function keyOf_(typeLabel, serial) {
  serial = String(serial || '').trim().toUpperCase();
  if (!serial) return null;
  if (typeLabel === '메모리') return 'M:' + serial;
  if (typeLabel === '스토리지') return 'S:' + serial;
  return null;
}

function readKeys_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, COL.type, last - 1, 2).getValues(); // 유형, 시리얼
  var keys = [];
  values.forEach(function (r) {
    var k = keyOf_(String(r[0]).trim(), r[1]);
    if (k) keys.push(k);
  });
  return keys;
}

// 스캔 원본에 =, +, -, @ 로 시작하는 글자가 있으면 시트가 수식으로 읽지 않도록 막습니다.
function safeText_(v) {
  var s = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function nowStr_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

// ------------------------------------------------------------
// 화면(google.script.run)에서 부르는 함수들
// ------------------------------------------------------------

// 스캔 시트 목록 (탭 순서대로) -> [{ name, count }]
function listScanSheets() {
  return spreadsheet_().getSheets()
    .filter(isScanSheet_)
    .map(function (s) { return { name: s.getName(), count: Math.max(0, s.getLastRow() - 1) }; });
}

// 새 스캔 시트 만들기. 같은 이름의 스캔 시트가 이미 있으면 그걸 그대로 씁니다.
function createScanSheet(name) {
  name = String(name || '').trim();
  if (!name) throw new Error('시트 이름을 입력하세요.');
  if (name.length > 100) throw new Error('시트 이름은 100자 이하로 입력하세요.');
  if (/[\[\]\*\?:\/\\]/.test(name)) throw new Error('시트 이름에는 [ ] * ? : / \\ 를 쓸 수 없습니다.');

  var ss = spreadsheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = ss.getSheetByName(name);
    if (sheet) {
      if (!isScanSheet_(sheet)) throw new Error('"' + name + '" 이름의 다른 시트가 이미 있습니다. 다른 이름을 쓰세요.');
    } else {
      sheet = ss.insertSheet(name, ss.getSheets().length);
      // 시리얼이 숫자/지수(예: 8021E5)로 바뀌지 않도록 전체를 텍스트 서식으로
      sheet.getRange(1, 1, sheet.getMaxRows(), SCAN_HEADERS.length).setNumberFormat('@');
      sheet.getRange(1, 1, 1, SCAN_HEADERS.length).setValues([SCAN_HEADERS]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    ensureExtraColumns_(sheet);
    return { name: name, sheets: listScanSheets() };
  } finally {
    lock.releaseLock();
  }
}

// 시트에 이미 저장된 시리얼 키 목록 (화면의 중복 검사용)
function getSheetKeys(name) {
  var sheet = getScanSheet_(name);
  return { name: name, count: Math.max(0, sheet.getLastRow() - 1), keys: readKeys_(sheet) };
}

/**
 * 스캔 결과 저장
 * items: [{ type:'type1'|'type2', brand:'crucial'|'micron', serial, serialWithoutS, model, desc, warnings:[], raw,
 *            kit: null | { no, pos:1|2 } }]   (kit.no 는 이번 요청 안에서 같은 세트끼리 같은 번호)
 *  - type1(메모리)의 serial 은 S 포함 값
 * 반환: { savedKeys:[], skippedKeys:[], total }
 */
function saveScans(name, items) {
  if (!items || !items.length) throw new Error('저장할 항목이 없습니다.');
  if (items.length > 2000) throw new Error('한 번에 2000건까지만 저장할 수 있습니다.');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000); // 두 사람이 동시에 저장해도 순번/중복이 꼬이지 않게
  try {
    var sheet = getScanSheet_(name);
    ensureExtraColumns_(sheet);
    var existing = {};
    readKeys_(sheet).forEach(function (k) { existing[k] = true; });

    var stamp = nowStr_();
    var startNo = Math.max(0, sheet.getLastRow() - 1);
    // 2K 세트 번호: 시트에 이미 있는 가장 큰 번호 다음부터, 요청 안의 세트마다 하나씩
    var kitBase = 0, kitMap = {};
    if (sheet.getLastRow() >= 2) {
      sheet.getRange(2, COL.kitSet, sheet.getLastRow() - 1, 1).getValues().forEach(function (r) {
        var n = parseInt(r[0], 10);
        if (n > kitBase) kitBase = n;
      });
    }
    var rows = [], savedKeys = [], skippedKeys = [];

    items.forEach(function (it) {
      var typeLabel = it.type === 'type1' ? '메모리' : it.type === 'type2' ? '스토리지' : '';
      var serial = String(it.serial || '').trim().toUpperCase();
      var key = keyOf_(typeLabel, serial);
      if (!key) return;
      if (existing[key]) { skippedKeys.push(key); return; }
      existing[key] = true;
      savedKeys.push(key);
      var kitSet = '', kitPos = '';
      if (it.kit && it.kit.no && (it.kit.pos === 1 || it.kit.pos === 2)) {
        if (!kitMap[it.kit.no]) kitMap[it.kit.no] = ++kitBase;
        kitSet = String(kitMap[it.kit.no]);
        kitPos = String(it.kit.pos);
      }
      rows.push([
        stamp,
        String(startNo + rows.length + 1),
        typeLabel,
        serial,
        it.type === 'type1' ? String(it.serialWithoutS || serial.replace(/^S/, '')) : '',
        safeText_(it.model),
        safeText_(it.desc),
        safeText_((it.warnings || []).join(' / ')),
        safeText_(it.raw),
        BRAND_LABEL[it.brand] || '',
        '', '', '', '', '', '', // 확정제품명, 조회상태, SAP 4개 값 (RMA 조회 탭에서 채움)
        kitSet, kitPos
      ]);
    });

    if (rows.length) {
      var range = sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, ALL_HEADERS.length);
      range.setNumberFormat('@');
      range.setValues(rows);
    }
    return { savedKeys: savedKeys, skippedKeys: skippedKeys, total: Math.max(0, sheet.getLastRow() - 1) };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------
// RMA 조회 탭
// ------------------------------------------------------------

/**
 * 시트의 스캔 행 전부 (RMA 조회 화면용)
 * 반환: { name, rows:[{ row, no, type, serial, serialWithoutS, model, raw, brand, confirmed, status,
 *                         sap:{ created, order, item, delivery }, kit:{ set, pos } }] }
 *  - kit.set 이 있으면 2K 세트 제품 (같은 set 번호 2행이 한 세트)
 *  - row = 시트의 행 번호 (저장할 때 이 행을 찾아 씁니다)
 *  - brand = 'crucial' | 'micron' | '' (예전 시트는 빈칸 -> 화면이 원본(raw)으로 판별)
 */
function getLookupRows(name) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = getScanSheet_(name);
    ensureExtraColumns_(sheet);
    var last = sheet.getLastRow();
    var rows = [];
    if (last >= 2) {
      var brandOf = { '크루셜': 'crucial', '마이크론': 'micron' };
      sheet.getRange(2, 1, last - 1, ALL_HEADERS.length).getValues().forEach(function (r, i) {
        var type = String(r[COL.type - 1]).trim();
        var serial = String(r[COL.serial - 1]).trim().toUpperCase();
        if (!serial || (type !== '메모리' && type !== '스토리지')) return;
        rows.push({
          row: i + 2,
          no: String(r[1]),
          type: type === '메모리' ? 'type1' : 'type2',
          serial: serial,
          serialWithoutS: String(r[4]).trim().toUpperCase(),
          model: String(r[5]).trim(),
          raw: String(r[8]),
          brand: brandOf[String(r[COL.brand - 1]).trim()] || '',
          confirmed: String(r[COL.confirmed - 1]).trim(),
          status: String(r[COL.status - 1]).trim(),
          sap: {
            created: String(r[COL.sap - 1]).trim(),
            order: String(r[COL.sap]).trim(),
            item: String(r[COL.sap + 1]).trim(),
            delivery: String(r[COL.sap + 2]).trim()
          },
          kit: { set: String(r[COL.kitSet - 1]).trim(), pos: String(r[COL.kitPos - 1]).trim() }
        });
      });
    }
    return { name: name, rows: rows };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 조회 결과 저장 (확정제품명 / 조회상태 / 비어 있던 브랜드)
 * updates: [{ row, serial, brand, confirmed, status, sap:{ created, order, item, delivery } }]
 *  - sap 이 없으면 시트에 있던 SAP 값은 그대로 둡니다.
 *  - row 의 시리얼이 serial 과 다르면(그 사이 시트가 바뀜) 그 행은 건너뜁니다.
 * 반환: { saved, skipped }
 */
function saveLookup(name, updates) {
  if (!updates || !updates.length) throw new Error('저장할 항목이 없습니다.');
  if (updates.length > 5000) throw new Error('한 번에 5000건까지만 저장할 수 있습니다.');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = getScanSheet_(name);
    ensureExtraColumns_(sheet);
    var last = sheet.getLastRow();
    if (last < 2) throw new Error('시트에 저장된 스캔이 없습니다.');

    var n = last - 1;
    var serials = sheet.getRange(2, COL.serial, n, 1).getValues();
    var range = sheet.getRange(2, COL.brand, n, EXTRA_HEADERS.length); // 브랜드 ~ 세트순서 (세트 열은 읽기만, 그대로 되돌려 씀)
    var vals = range.getValues();
    var saved = 0, skipped = 0;

    updates.forEach(function (u) {
      var i = Number(u.row) - 2;
      if (!(i >= 0 && i < n) || String(serials[i][0]).trim().toUpperCase() !== String(u.serial || '').trim().toUpperCase()) {
        skipped++;
        return;
      }
      var status = LOOKUP_STATUS.indexOf(u.status) !== -1 ? u.status : '';
      var confirmed = String(u.confirmed || '').trim().slice(0, 100);
      if (BRAND_LABEL[u.brand]) vals[i][0] = BRAND_LABEL[u.brand]; // 제품명으로 확정한 브랜드가 우선 (예전에 잘못 저장된 값도 바로잡음)
      vals[i][1] = safeText_(confirmed);
      vals[i][2] = confirmed ? status : (status === '미조회' || status === '조회불가' ? status : '');
      if (u.sap) {
        ['created', 'order', 'item', 'delivery'].forEach(function (k, j) {
          vals[i][3 + j] = safeText_(String(u.sap[k] || '').trim().slice(0, 50));
        });
      }
      saved++;
    });

    if (saved) range.setNumberFormat('@').setValues(vals);
    return { saved: saved, skipped: skipped };
  } finally {
    lock.releaseLock();
  }
}
