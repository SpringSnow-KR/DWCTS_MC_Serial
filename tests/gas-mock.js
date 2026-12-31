// 구글 시트/앱스크립트 API를 흉내 내는 아주 작은 가짜 환경.
// apps-script/Code.gs 를 실제 구글 없이 node에서 돌려보기 위한 테스트 도구입니다.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeSheet(name) {
  const cells = []; // cells[r][c], 0부터
  const formats = {};
  const sheet = {
    name, cells, formats, frozen: 0,
    getName: () => name,
    getMaxRows: () => 1000,
    getMaxColumns: () => 26,
    insertColumnsAfter: () => {},
    getLastRow: () => {
      for (let r = cells.length - 1; r >= 0; r--) if ((cells[r] || []).some(v => v !== '' && v != null)) return r + 1;
      return 0;
    },
    getLastColumn: () => cells.reduce((m, row) => {
      let last = 0;
      (row || []).forEach((v, i) => { if (v !== '' && v != null) last = i + 1; });
      return Math.max(m, last);
    }, 0),
    setFrozenRows: n => { sheet.frozen = n; },
    getRange: (r, c, nr = 1, nc = 1) => { const range = {
      getValues: () => Array.from({ length: nr }, (_, i) =>
        Array.from({ length: nc }, (_, j) => { const v = (cells[r - 1 + i] || [])[c - 1 + j]; return v == null ? '' : v; })),
      setValues: vals => {
        if (vals.length !== nr || vals.some(row => row.length !== nc)) throw new Error('범위 크기 불일치');
        vals.forEach((row, i) => row.forEach((v, j) => {
          cells[r - 1 + i] = cells[r - 1 + i] || [];
          // 실제 시트처럼: 텍스트 서식이 아니면 숫자처럼 보이는 문자열은 숫자로 바뀜
          const fmt = formats[(c + j)];
          cells[r - 1 + i][c - 1 + j] = fmt !== '@' && /^\d+(\.\d+)?(E\d+)?$/i.test(String(v)) ? Number(v) : v;
        }));
        return range;
      },
      setNumberFormat: f => { for (let j = 0; j < nc; j++) formats[c + j] = f; return range; },
      setFontWeight: () => range,
    }; return range; },
  };
  return sheet;
}

function makeEnv() {
  const sheets = [];
  const ss = {
    getSheets: () => sheets.slice(),
    getSheetByName: n => sheets.find(s => s.name === n) || null,
    insertSheet: (n, idx) => { const s = makeSheet(n); sheets.splice(idx == null ? sheets.length : idx, 0, s); return s; },
  };
  const ctx = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: () => '2026-12-04 13:00:00' },
    Session: { getScriptTimeZone: () => 'Asia/Seoul' },
    HtmlService: {},
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
  return { ctx, ss, makeSheet, sheets };
}

module.exports = { makeEnv };
