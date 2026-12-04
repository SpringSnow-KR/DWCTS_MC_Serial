/*
  rma-app.js : ② RMA 조회 탭 화면 동작
  - 시트에 저장된 스캔 행 불러오기 -> SAP 조회 엑셀과 시리얼 매칭 -> 확정 제품명/상태 표시
  - 못 찾은 건은 손으로 입력 ('수동') -> 제품명별 수량 집계 -> 시트에 저장
  - 매칭/집계 규칙 자체는 js/rma-lookup.js, 시트 읽기/쓰기는 Code.gs (getLookupRows / saveLookup)
*/
(function () {
  'use strict';

  var A = window.AppShared;
  var RL = window.RmaLookup;
  var SP = window.SerialParser;
  var esc = A.escapeHtml;

  var el = function (id) { return document.getElementById(id); };
  var sheetSelect = el('rmaSheetSelect');
  var info = el('rmaInfo');
  var sapFile = el('sapFile');
  var saveBtn = el('rmaSaveBtn');
  var copyBtn = el('rmaCopyBtn');
  var filterSel = el('rmaFilter');
  var body = el('rmaBody');

  // rows: 시트의 스캔 한 건. cur = 화면에 보이는 값, orig = 시트에 저장돼 있는 값
  var st = { loaded: false, sheet: '', rows: [], sap: null, sapName: '', saving: false };

  function setInfo(text, isError) {
    info.textContent = text;
    info.classList.toggle('error', !!isError);
  }

  // ------------------------------------------------------------
  // 시트 목록 / 행 불러오기
  // ------------------------------------------------------------
  function loadSheetList() {
    setInfo('시트 목록 불러오는 중...');
    A.gs().withSuccessHandler(function (list) {
      sheetSelect.innerHTML = '';
      list.forEach(function (s) {
        var opt = document.createElement('option');
        opt.value = s.name;
        opt.textContent = s.name + ' (' + s.count + '건)';
        sheetSelect.appendChild(opt);
      });
      if (!list.length) { setInfo('스캔 시트가 없습니다. ① 탭에서 먼저 저장하세요.', true); return; }
      sheetSelect.value = st.sheet && list.some(function (s) { return s.name === st.sheet; }) ? st.sheet : list[list.length - 1].name;
      loadRows();
    }).withFailureHandler(function (err) {
      setInfo('시트 목록을 못 불러왔습니다: ' + err.message, true);
    }).listScanSheets();
  }

  function loadRows() {
    var name = sheetSelect.value;
    if (!name) return;
    st.sheet = name;
    setInfo("'" + name + "' 시트 불러오는 중...");
    A.gs().withSuccessHandler(function (res) {
      if (res.name !== sheetSelect.value) return;
      st.rows = res.rows.map(function (r) {
        var formBrand = (SP.parseSerialLine(r.raw) || {}).brand || r.brand || 'crucial';
        var row = {
          row: r.row, no: r.no, type: r.type, serial: r.serial, serialWithoutS: r.serialWithoutS,
          model: r.model, raw: r.raw, formBrand: formBrand, brand: formBrand, serverBrand: r.brand,
          orig: { confirmed: r.confirmed, status: r.status },
          cur: { confirmed: r.confirmed, status: r.status },
          sap: r.sap,                 // 화면에 있는 SAP 값 (Created on 등)
          origSap: JSON.stringify(r.sap),
          kit: r.kit && r.kit.set ? { set: r.kit.set, pos: Number(r.kit.pos) || 0 } : null, // 2K 세트 (같은 set 2행이 한 세트)
          mate: null, kitWarn: ''
        };
        refreshBrand(row);
        return row;
      });
      st.loaded = true;
      linkKits();
      reconcileKits();
      if (st.sap) applySap(); // 이미 SAP 파일을 올려둔 상태면 새 시트에도 바로 적용
      setInfo("'" + name + "' 시트 " + st.rows.length + '건' + (st.sap ? '' : ' - SAP 조회 엑셀을 올리면 제품명을 찾아줍니다.'));
      render();
    }).withFailureHandler(function (err) {
      setInfo('시트를 못 읽었습니다: ' + err.message, true);
    }).getLookupRows(name);
  }

  // ------------------------------------------------------------
  // SAP 엑셀
  // ------------------------------------------------------------
  function readSapFile(file) {
    if (!window.XLSX) { setInfo('엑셀 읽기 라이브러리를 못 불러왔습니다. 인터넷 연결을 확인하고 새로고침하세요.', true); return; }
    setInfo('엑셀 읽는 중...');
    var reader = new FileReader();
    reader.onerror = function () { setInfo('파일을 읽지 못했습니다.', true); };
    reader.onload = function () {
      var parsed = null, lastErr = null;
      try {
        var wb = XLSX.read(new Uint8Array(reader.result), { type: 'array' });
        for (var i = 0; i < wb.SheetNames.length && !parsed; i++) {
          try {
            var matrix = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[i]], { header: 1, defval: '', raw: false });
            parsed = RL.parseSapMatrix(matrix);
          } catch (e) { lastErr = e; }
        }
      } catch (e) { lastErr = e; }
      if (!parsed) { setInfo('SAP 엑셀을 해석하지 못했습니다: ' + (lastErr ? lastErr.message : '알 수 없는 오류'), true); return; }
      st.sap = parsed;
      st.sapName = file.name;
      if (st.loaded) { applySap(); render(); }
      var note = parsed.swapped ? ' (Serial No/Mat Desc 열이 뒤바뀐 파일 - 자동 보정)' : '';
      var conf = parsed.conflicts ? ' / 같은 시리얼에 제품명이 다른 중복 ' + parsed.conflicts + '건(먼저 나온 값 사용)' : '';
      setInfo('SAP ' + file.name + ': 시리얼 ' + parsed.count + '건 읽음' + note + conf, !!parsed.conflicts);
    };
    reader.readAsArrayBuffer(file);
  }

  // 브랜드: 확정 제품명 -> 스캔한 모델명 -> QR 형식 순으로 판단 (제품명이 MT면 마이크론, CT/CP/BL이면 크루셜)
  function refreshBrand(r) {
    r.brand = SP.brandFromModel(r.cur.confirmed) || SP.brandFromModel(r.model) || r.formBrand;
  }

  // ---- 2K 세트: 같은 세트 번호의 두 행을 서로 짝(mate)으로 연결 ----
  function linkKits() {
    var bySet = {};
    st.rows.forEach(function (r) { r.mate = null; if (r.kit) (bySet[r.kit.set] = bySet[r.kit.set] || []).push(r); });
    Object.keys(bySet).forEach(function (k) {
      var g = bySet[k];
      if (g.length === 2) { g[0].mate = g[1]; g[1].mate = g[0]; }
    });
  }
  // 세트의 두 제품명 점검: 한쪽만 있으면 같은 이름으로 채우고 경고, 서로 다르면 경고만
  //  (이름만 채우고 상태는 그대로 둠: SAP 값이 없는 쪽은 계속 조회불가/미조회로 보임)
  function reconcileKits() {
    st.rows.forEach(function (r) {
      if (!r.kit || !r.mate || r.kit.pos === 2 && r.mate.kit.pos === 1) return; // 세트당 한 번만
      var c = RL.kitCheck(r.cur.confirmed, r.mate.cur.confirmed);
      r.cur = { confirmed: c.a, status: r.cur.status };
      r.mate.cur = { confirmed: c.b, status: r.mate.cur.status };
      r.kitWarn = r.mate.kitWarn = c.warn;
      refreshBrand(r); refreshBrand(r.mate);
    });
  }
  // 세트의 2번째 행(짝이 있는 경우)은 수량·복사에서 세트 1건으로만 침
  function isKitSecond(r) { return !!(r.kit && r.mate && r.kit.pos === 2); }

  // 모든 행에 SAP 매칭 적용. SAP에서 못 찾았는데 이미 확정값이 있으면 그 값 유지 (다른 달 파일을 올려도 안 지워짐)
  function applySap() {
    st.rows.forEach(function (r) {
      var res = RL.lookupRow(st.sap.map, { type: r.type, serial: r.serial, serialWithoutS: r.serialWithoutS, model: r.model, confirmed: r.cur.confirmed, status: r.cur.status }, st.sap.info);
      if ((res.status === '미조회' || res.status === '조회불가') && r.cur.confirmed) return;
      // 2K 세트로 찍은 건: SAP이 2K 없이 줘도 CT2K / CP2K 제품으로 확정
      var confirmed = r.kit && res.confirmed ? RL.to2K(res.confirmed) : res.confirmed;
      r.cur = { confirmed: confirmed, status: res.status };
      if (res.info) r.sap = res.info; // SAP에서 못 찾으면 시트에 있던 값 유지
      refreshBrand(r);
    });
    reconcileKits();
  }

  // ------------------------------------------------------------
  // 화면
  // ------------------------------------------------------------
  function isDirty(r) {
    return r.cur.confirmed !== r.orig.confirmed || r.cur.status !== r.orig.status ||
      JSON.stringify(r.sap) !== r.origSap || r.brand !== r.serverBrand;
  }

  function visible(r) {
    var f = filterSel.value;
    if (f === 'check') return r.cur.status === '미조회' || r.cur.status === '조회불가' || r.cur.status === '불일치' || !r.cur.status;
    if (f === 'micron' || f === 'crucial') return r.brand === f;
    return true;
  }

  function render() {
    var has = st.rows.length > 0;
    el('rmaSummary').hidden = !has;
    el('rmaTableWrap').hidden = !has;
    el('rmaEmpty').hidden = has;
    if (!has) { el('rmaEmpty').textContent = st.loaded ? '이 시트에 저장된 시리얼이 없습니다.' : '시트를 고르면 저장된 시리얼을 불러옵니다.'; return; }

    var frag = document.createDocumentFragment();
    st.rows.forEach(function (r) { if (visible(r)) frag.appendChild(buildRow(r)); });
    body.innerHTML = '';
    body.appendChild(frag);
    renderSummary();
  }

  function renderSummary() {
    // 2K 세트는 수량 1 (두 번째 시리얼 행은 세지 않음)
    var counted = st.rows.filter(function (r) { return !isKitSecond(r); });
    var kitSets = counted.filter(function (r) { return r.kit && r.mate; }).length;
    var sum = RL.summarize(counted.map(function (r) { return { brand: r.brand, confirmed: r.cur.confirmed }; }));
    var checks = st.rows.filter(function (r) { return r.cur.status === '불일치'; }).length;
    var blocked = st.rows.filter(function (r) { return r.cur.status === '조회불가'; }).length;
    el('rmaTotals').innerHTML =
      '전체 <b>' + sum.total + '</b>건' + (kitSets ? ' (2K 세트 ' + kitSets + '개 포함, 세트 1개 = 1건)' : '') + ' · 크루셜 <b>' + sum.byBrand.crucial + '</b> · 마이크론 <b>' + sum.byBrand.micron + '</b>' +
      (sum.unresolved ? ' · <span class="warn">제품명 미확정 <b>' + sum.unresolved + '</b>건</span>' : ' · 모두 확정') +
      (blocked ? ' · <span class="warn">조회불가 ' + blocked + '건 (SAP에 시리얼만 있음)</span>' : '') +
      (checks ? ' · <span class="warn">불일치 확인 ' + checks + '건</span>' : '');

    var html = sum.list.map(function (x) {
      return '<tr><td><span class="tag brand brand-' + x.brand + '">' + (x.brand === 'micron' ? '마이크론' : '크루셜') + '</span></td>' +
        '<td>' + esc(x.model) + '</td><td class="qty">' + x.count + '</td></tr>';
    }).join('');
    if (sum.unresolved) html += '<tr><td></td><td class="warn" style="color:var(--color-danger)">(제품명 미확정)</td><td class="qty">' + sum.unresolved + '</td></tr>';
    html += '<tr class="sum"><td></td><td>합계</td><td class="qty">' + sum.total + '</td></tr>';
    el('rmaQtyBody').innerHTML = html;

    var dirty = st.rows.filter(isDirty).length;
    saveBtn.textContent = st.saving ? '저장 중...' : '조회결과 시트에 저장 (' + dirty + '건)';
    saveBtn.disabled = st.saving || dirty === 0;
    el('rmaSummary').dataset.sum = JSON.stringify(sum);
  }

  function buildRow(r) {
    var tr = document.createElement('tr');
    tr.className = 'st-' + (r.cur.status || '미조회');
    tr.innerHTML =
      '<td class="muted">' + esc(r.no) + '</td>' +
      '<td><span class="tag brand brand-' + r.brand + '">' + (r.brand === 'micron' ? '마이크론' : '크루셜') + '</span></td>' +
      '<td><span class="tag ' + r.type + '">' + (r.type === 'type1' ? '메모리' : '스토리지') + '</span>' +
        (r.kit ? '<span class="tag kit">2K 세트' + esc(r.kit.set) + ' ' + (r.kit.pos || '') + '/2</span>' : '') + '</td>' +
      '<td>' + esc(r.serial) + '</td>' +
      '<td>' + (r.model ? esc(r.model) : '<span class="muted">-</span>') + '</td>' +
      '<td></td><td></td>';

    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'model-input';
    input.value = r.cur.confirmed;
    input.placeholder = r.model ? '스캔값: ' + r.model : '제품명 입력';
    input.setAttribute('autocomplete', 'off');
    var badge = document.createElement('span');

    var warn = document.createElement('span');
    warn.className = 'kit-warn';
    function paintStatus() {
      var s = r.cur.status || '미조회';
      tr.className = 'st-' + s;
      badge.className = 'st-badge st-' + s;
      badge.textContent = s;
      warn.textContent = r.kitWarn ? '⚠ ' + r.kitWarn : '';
    }
    r.ui = { input: input, paint: paintStatus, tr: tr };
    paintStatus();
    input.addEventListener('input', function () {
      var v = input.value.trim();
      // SAP 값이 있는 건(일치/불일치/조회됨/수동)을 고치면 '수동'.
      // SAP 값이 없는 건(조회불가/미조회)은 고쳐도 상태 그대로 (SAP 값이 없으면 항상 조회불가/미조회)
      var noSap = r.cur.status === '조회불가' || r.cur.status === '미조회' || !r.cur.status;
      r.cur = { confirmed: v, status: noSap ? (r.cur.status || '미조회') : (v ? '수동' : '미조회') };
      refreshBrand(r);
      tr.children[1].innerHTML = '<span class="tag brand brand-' + r.brand + '">' + (r.brand === 'micron' ? '마이크론' : '크루셜') + '</span>';
      // 2K 세트는 두 시리얼이 같은 제품이므로 짝에게도 같은 이름을 넣음
      if (r.kit && r.mate) {
        var m = r.mate;
        var mNoSap = m.cur.status === '조회불가' || m.cur.status === '미조회' || !m.cur.status;
        m.cur = { confirmed: v, status: mNoSap ? (m.cur.status || '미조회') : (v ? '수동' : '미조회') };
        refreshBrand(m);
        r.kitWarn = m.kitWarn = RL.kitCheck(r.cur.confirmed, m.cur.confirmed).warn;
        if (m.ui) { m.ui.input.value = v; m.ui.paint(); var mt = m.ui.tr.children[1]; if (mt) mt.innerHTML = '<span class="tag brand brand-' + m.brand + '">' + (m.brand === 'micron' ? '마이크론' : '크루셜') + '</span>'; }
      }
      paintStatus();
      renderSummary(); // 입력칸은 다시 그리지 않음 (커서 유지)
    });
    tr.children[5].appendChild(input);
    tr.children[6].appendChild(badge);
    tr.children[6].appendChild(warn);
    return tr;
  }

  function writeClip(text, okMsg, isWarn) {
    var done = function () { A.showToast(okMsg, !!isWarn); };
    var fail = function () { A.showToast('복사에 실패했습니다.', true); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fail);
    else {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      ok ? done() : fail();
    }
  }

  // 수량 표 복사: 브랜드 \t 제품명 \t 수량 (엑셀에 바로 붙여넣기)
  function copySummary() {
    var sum = JSON.parse(el('rmaSummary').dataset.sum || 'null');
    if (!sum) return;
    var lines = sum.list.map(function (x) { return [x.brand === 'micron' ? '마이크론' : '크루셜', x.model, x.count].join('\t'); });
    if (sum.unresolved) lines.push(['', '(제품명 미확정)', sum.unresolved].join('\t'));
    lines.push(['', '합계', sum.total].join('\t'));
    writeClip(lines.join('\n'), '수량 표를 복사했습니다.');
  }

  // 도우미용 복사 4가지: DRAM_CT / SSD_CT / DRAM_MT / SSD_MT
  //  DRAM = 메모리, SSD = 스토리지, CT = 크루셜, MT = 마이크론
  // 시트 순번 순서 그대로, 한 줄에
  //   확정제품명 \t 시리얼 \t Created on \t Sales order \t SO Item No \t Delivery
  //  - DRAM(메모리)은 확정제품명 \t 시리얼 두 칸만 (SAP 값 없음)
  //  - 메모리 시리얼은 S 뺀 값. 값이 없는 칸은 빈칸으로 두고 탭은 그대로 유지
  //  - 상태(일치/불일치/수동/조회불가/미조회) 상관없이 그 묶음 전부 복사 (보기 필터와도 무관)
  //  DRAM_CT_2K(별도 버튼): 2K 세트 제품만, 세트당 한 줄 `확정제품명 \t 시리얼1` (시리얼1 = 세트의 첫 번째 시리얼, S 제외)
  //  DRAM_CT 는 2K 세트가 아닌 건만
  function copyHelper(type, brand, kit) {
    var label = (type === 'type1' ? 'DRAM' : 'SSD') + '_' + (brand === 'micron' ? 'MT' : 'CT') + (kit ? '_2K' : '');
    var rows = st.rows.filter(function (r) { return r.type === type && r.brand === brand && !!r.kit === !!kit; });
    if (kit) rows = rows.filter(function (r) { return !isKitSecond(r); }); // 세트당 첫 번째 시리얼 행만
    if (!rows.length) { A.showToast('도우미용(' + label + ') 복사할 건이 없습니다.', true); return; }
    var blank = 0;
    var lines = rows.map(function (r) {
      var serial = r.type === 'type1' ? (r.serialWithoutS || r.serial.replace(/^S/, '')) : r.serial;
      var s = r.sap || {};
      if (!r.cur.confirmed) blank++;
      // DRAM(메모리) 버튼은 SAP 값 없이 제품명 + 시리얼 두 칸만
      if (r.type === 'type1') return [r.cur.confirmed, serial].join('\t');
      return [r.cur.confirmed, serial, s.created || '', s.order || '', s.item || '', s.delivery || ''].join('\t');
    });
    writeClip(lines.join('\n'), '도우미용(' + label + ') ' + rows.length + '건 복사' + (blank ? ' (제품명 빈 ' + blank + '건 포함)' : ''), !!blank);
  }

  // ------------------------------------------------------------
  // 저장 (바뀐 행만)
  // ------------------------------------------------------------
  function save() {
    var targets = st.rows.filter(isDirty);
    if (!targets.length || st.saving) return;
    var name = st.sheet;
    st.saving = true;
    renderSummary();
    var updates = targets.map(function (r) {
      return { row: r.row, serial: r.serial, brand: r.brand, confirmed: r.cur.confirmed, status: r.cur.status, sap: r.sap };
    });
    A.gs().withSuccessHandler(function (res) {
      st.saving = false;
      if (name === st.sheet) {
        targets.forEach(function (r) { r.orig = { confirmed: r.cur.confirmed, status: r.cur.status }; r.origSap = JSON.stringify(r.sap); r.serverBrand = r.brand; });
        renderSummary();
      }
      A.showToast(res.saved + "건 저장했습니다." + (res.skipped ? ' (' + res.skipped + '건은 시트가 바뀌어 건너뜀 - 새로고침 하세요)' : ''), !!res.skipped);
    }).withFailureHandler(function (err) {
      st.saving = false;
      renderSummary();
      A.showToast('저장 실패: ' + err.message + ' - 다시 눌러주세요', true);
    }).saveLookup(name, updates);
  }

  // ------------------------------------------------------------
  // 시작
  // ------------------------------------------------------------
  function init() {
    if (!A.sheetEnabled) {
      el('rmaNoSheet').hidden = false;
      el('rmaBar').hidden = true;
      el('rmaEmpty').hidden = true;
      return;
    }
    var started = false;
    document.addEventListener('tabchange', function (e) {
      if (e.detail.tab === 2 && !started) { started = true; loadSheetList(); }
    });
    sheetSelect.addEventListener('change', function () { st.loaded = false; loadRows(); });
    el('rmaReloadBtn').addEventListener('click', function () {
      if (st.rows.some(isDirty) && !window.confirm('저장 안 된 조회 결과가 있습니다. 새로고침하면 사라집니다. 계속할까요?')) return;
      loadSheetList();
    });
    sapFile.addEventListener('change', function () { if (sapFile.files[0]) readSapFile(sapFile.files[0]); });
    filterSel.addEventListener('change', render);
    saveBtn.addEventListener('click', save);
    copyBtn.addEventListener('click', copySummary);
    Array.prototype.forEach.call(document.querySelectorAll('.helper-btn'), function (btn) {
      btn.addEventListener('click', function () { copyHelper(btn.dataset.type, btn.dataset.brand, btn.dataset.kit === '1'); });
    });
  }
  init();
})();
