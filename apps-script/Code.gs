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

var SCAN_HEADERS = ['저장일시', '순번', '유형', '시리얼', 'S제외', '모델명', '규격', '경고', '원본'];
var COL = { type: 3, serial: 4 }; // 1부터 시작하는 열 번호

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
 * items: [{ type:'type1'|'type2', serial, serialWithoutS, model, desc, warnings:[], raw }]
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
    var existing = {};
    readKeys_(sheet).forEach(function (k) { existing[k] = true; });

    var stamp = nowStr_();
    var startNo = Math.max(0, sheet.getLastRow() - 1);
    var rows = [], savedKeys = [], skippedKeys = [];

    items.forEach(function (it) {
      var typeLabel = it.type === 'type1' ? '메모리' : it.type === 'type2' ? '스토리지' : '';
      var serial = String(it.serial || '').trim().toUpperCase();
      var key = keyOf_(typeLabel, serial);
      if (!key) return;
      if (existing[key]) { skippedKeys.push(key); return; }
      existing[key] = true;
      savedKeys.push(key);
      rows.push([
        stamp,
        String(startNo + rows.length + 1),
        typeLabel,
        serial,
        it.type === 'type1' ? String(it.serialWithoutS || serial.replace(/^S/, '')) : '',
        safeText_(it.model),
        safeText_(it.desc),
        safeText_((it.warnings || []).join(' / ')),
        safeText_(it.raw)
      ]);
    });

    if (rows.length) {
      var range = sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, SCAN_HEADERS.length);
      range.setNumberFormat('@');
      range.setValues(rows);
    }
    return { savedKeys: savedKeys, skippedKeys: skippedKeys, total: Math.max(0, sheet.getLastRow() - 1) };
  } finally {
    lock.releaseLock();
  }
}
