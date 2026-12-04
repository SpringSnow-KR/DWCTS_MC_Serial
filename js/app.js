/*
  app.js : QR 시리얼 추출기 화면 동작
  - 스캔 입력(키보드 이벤트) -> 한 줄 완성(Enter) -> SerialParser로 판별 -> 결과 표에 추가
  - 판별 로직 자체는 js/serial-parser.js 에 있습니다.
*/
(function () {
  'use strict';

  var parseLine = window.SerialParser.parseSerialLine;

  var scanInput = document.getElementById('scanInput');
  var resultBody = document.getElementById('resultBody');
  var emptyMsg = document.getElementById('emptyMsg');
  var countLabel = document.getElementById('countLabel');
  var copyAllBtn = document.getElementById('copyAllBtn');
  var clearResultsBtn = document.getElementById('clearResultsBtn');
  var rmaToggle = document.getElementById('rmaToggle');
  var includeWithoutSToggle = document.getElementById('includeWithoutSToggle');
  var modeLabelDefault = document.getElementById('modeLabelDefault');
  var modeLabelRma = document.getElementById('modeLabelRma');

  var scanCount = 0;
  var allResults = [];
  var includeWithoutS = true;
  var scanBuffer = '';

  // ------------------------------------------------------------
  // 유틸
  // ------------------------------------------------------------
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function truncateText(str, n) {
    return str.length > n ? str.slice(0, n) + '…' : str;
  }

  var toastTimer = null;
  function showToast(message, isError) {
    var toast = document.getElementById('toast');
    toast.textContent = message;
    toast.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove('show'); }, 2800);
  }

  // 클립보드 복사: navigator.clipboard가 막힌 환경(일부 file:// 등)에서는 예전 방식으로 대체
  function writeClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    }
    return legacyCopy(text);
  }
  function legacyCopy(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      keepFocus();
      ok ? resolve() : reject(new Error('copy failed'));
    });
  }

  function flashButton(btn, text) {
    var original = btn.dataset.label || btn.textContent;
    btn.dataset.label = original;
    btn.textContent = text;
    setTimeout(function () { btn.textContent = original; }, 1200);
  }

  // ------------------------------------------------------------
  // 스캔 입력창 포커스 유지 (버튼/토글을 눌러도 바로 다음 스캔 가능)
  // ------------------------------------------------------------
  function keepFocus() { scanInput.focus(); }
  document.addEventListener('click', keepFocus);

  // ------------------------------------------------------------
  // 한/영 상태와 무관하게 물리 키(e.code) 기준으로 문자 재구성
  // (한글 입력 상태에서 스캐너가 값을 쏘면 IME 조합으로 글자가 깨지는 문제 방지)
  // ------------------------------------------------------------
  var CODE_MAP = {};
  for (var i = 0; i < 26; i++) {
    var letter = String.fromCharCode(65 + i);
    CODE_MAP['Key' + letter] = { normal: letter.toLowerCase(), shift: letter };
  }
  var DIGIT_SHIFT = { Digit0: ')', Digit1: '!', Digit2: '@', Digit3: '#', Digit4: '$', Digit5: '%', Digit6: '^', Digit7: '&', Digit8: '*', Digit9: '(' };
  for (var d = 0; d <= 9; d++) {
    CODE_MAP['Digit' + d] = { normal: String(d), shift: DIGIT_SHIFT['Digit' + d] };
    CODE_MAP['Numpad' + d] = { normal: String(d), shift: String(d) };
  }
  Object.assign(CODE_MAP, {
    Semicolon: { normal: ';', shift: ':' },
    Space: { normal: ' ', shift: ' ' },
    Minus: { normal: '-', shift: '_' },
    Equal: { normal: '=', shift: '+' },
    Comma: { normal: ',', shift: '<' },
    Period: { normal: '.', shift: '>' },
    Slash: { normal: '/', shift: '?' },
    Quote: { normal: "'", shift: '"' },
    BracketLeft: { normal: '[', shift: '{' },
    BracketRight: { normal: ']', shift: '}' },
    Backslash: { normal: '\\', shift: '|' },
    Backquote: { normal: '`', shift: '~' },
    NumpadSubtract: { normal: '-', shift: '-' },
    NumpadAdd: { normal: '+', shift: '+' },
    NumpadMultiply: { normal: '*', shift: '*' },
    NumpadDivide: { normal: '/', shift: '/' },
    NumpadDecimal: { normal: '.', shift: '.' }
  });

  // 한글 IME 상태에서 키 하나에 keydown이 2번 오는 현상 방지:
  // keyup 없이 같은 키 keydown이 60ms 안에 또 오면 중복으로 버림
  var DUP_WINDOW_MS = 60;
  var pressedKeys = {};

  function isDuplicateKeydown(e) {
    if (e.repeat) return false;
    var now = Date.now();
    var last = pressedKeys[e.code];
    pressedKeys[e.code] = now;
    return last !== undefined && (now - last) < DUP_WINDOW_MS;
  }
  scanInput.addEventListener('keyup', function (e) { delete pressedKeys[e.code]; });
  scanInput.addEventListener('blur', function () { pressedKeys = {}; });

  function syncDisplay() { scanInput.value = scanBuffer; }

  scanInput.addEventListener('keydown', function (e) {
    // Ctrl/Cmd/Alt 조합(붙여넣기 등)은 브라우저 기본 동작에 맡김
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.code && isDuplicateKeydown(e)) {
      e.preventDefault();
      return;
    }

    if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter') {
      e.preventDefault();
      pressedKeys = {};
      var raw = scanBuffer;
      scanBuffer = '';
      syncDisplay();
      processLine(raw);
      return;
    }

    if (e.code === 'Backspace') {
      e.preventDefault();
      scanBuffer = scanBuffer.slice(0, -1);
      syncDisplay();
      return;
    }

    // Esc: 입력 중이던 줄 비우기
    if (e.code === 'Escape') {
      e.preventDefault();
      scanBuffer = '';
      syncDisplay();
      return;
    }

    // 영문 상태: 브라우저가 알려준 글자(e.key)가 ASCII 한 글자면 그대로 사용
    // (Shift 정보 없이 대문자/기호를 보내는 스캐너도 정확히 인식)
    if (e.key && e.key.length === 1 && /[\x20-\x7E]/.test(e.key)) {
      e.preventDefault();
      scanBuffer += e.key;
      syncDisplay();
      return;
    }

    // 한글 IME 상태(e.key = 'Process' 또는 한글): 물리 키 위치로 재구성
    var mapped = CODE_MAP[e.code];
    if (mapped) {
      e.preventDefault();
      // Caps Lock 켜짐 -> 영문자는 (Shift XOR CapsLock) 기준 (숫자/기호는 Shift만)
      var useShift = e.shiftKey;
      if (/^Key[A-Z]$/.test(e.code) && e.getModifierState && e.getModifierState('CapsLock')) {
        useShift = !useShift;
      }
      scanBuffer += useShift ? mapped.shift : mapped.normal;
      syncDisplay();
    }
  });

  // IME 조합 시작 억제 + 그래도 끼어든 문자는 버퍼 기준으로 되돌림
  scanInput.addEventListener('compositionstart', function (e) { e.preventDefault(); });
  scanInput.addEventListener('input', function () {
    if (scanInput.value !== scanBuffer) syncDisplay();
  });

  // 붙여넣기: 여러 줄이면 줄마다 처리, 한 줄이면 버퍼에 이어붙이고 Enter 대기
  scanInput.addEventListener('paste', function (e) {
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text');
    if (!text) return;

    var lines = text.split(/\r?\n/);
    if (lines.length > 1) {
      lines[0] = scanBuffer + lines[0];
      scanBuffer = '';
      lines.forEach(function (line) { if (line.trim()) processLine(line); });
    } else {
      scanBuffer += text;
    }
    syncDisplay();
  });

  // ------------------------------------------------------------
  // 결과 표
  // ------------------------------------------------------------
  function processLine(rawLine) {
    var parsed = parseLine(rawLine);
    if (!parsed) return;

    scanCount++;
    countLabel.textContent = scanCount;
    emptyMsg.style.display = 'none';

    var tr = document.createElement('tr');

    var tagTd = document.createElement('td');
    var tag = document.createElement('span');
    tag.className = 'tag ' + parsed.type;
    tag.textContent = parsed.type === 'type1' ? '메모리'
                    : parsed.type === 'type2' ? '스토리지'
                    : '미확인';
    tagTd.appendChild(tag);
    tr.appendChild(tagTd);

    var serialTd = document.createElement('td');
    if (parsed.type === 'type1') {
      serialTd.appendChild(buildSerialRow('S 포함', parsed.serialWithS));
      serialTd.appendChild(buildSerialRow('S 제외', parsed.serialWithoutS));
      allResults.push({ type: 'type1', serialWithS: parsed.serialWithS, serialWithoutS: parsed.serialWithoutS });
    } else if (parsed.type === 'type2') {
      serialTd.appendChild(buildSerialRow('SN', parsed.serial));
      allResults.push({ type: 'type2', serial: parsed.serial, model: parsed.model || '' });
    } else {
      var span = document.createElement('span');
      span.className = 'unknown-msg';
      span.textContent = '형식을 인식하지 못했습니다.';
      serialTd.appendChild(span);
    }

    if (parsed.warnings && parsed.warnings.length) {
      tr.classList.add('serial-warn-row');
      var warn = document.createElement('div');
      warn.className = 'serial-warn';
      warn.textContent = '⚠ ' + parsed.warnings.join(' / ') + ' - 다시 스캔해서 확인하세요';
      serialTd.appendChild(warn);
      showToast('시리얼 이상: ' + parsed.warnings.join(' / '), true);
    }
    tr.appendChild(serialTd);

    var modelTd = document.createElement('td');
    if (parsed.type === 'type2' && parsed.model) {
      modelTd.appendChild(buildSerialRow('모델명', parsed.model));
    } else {
      modelTd.textContent = '-';
      modelTd.className = 'muted';
    }
    tr.appendChild(modelTd);

    var rawTd = document.createElement('td');
    rawTd.innerHTML = '<span class="raw" title="' + escapeHtml(parsed.raw) + '">' +
      escapeHtml(truncateText(parsed.raw, 12)) + '</span>';
    tr.appendChild(rawTd);

    resultBody.prepend(tr);
    keepFocus();
  }

  function buildSerialRow(label, value) {
    var wrap = document.createElement('div');
    wrap.className = 'serial-cell';
    wrap.innerHTML =
      '<span class="label">' + escapeHtml(label) + '</span>' +
      '<span class="value" title="' + escapeHtml(value) + '">' + escapeHtml(value) + '</span>';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-btn';
    btn.textContent = '복사';
    btn.addEventListener('click', function () {
      writeClipboard(value).then(
        function () { flashButton(btn, '복사됨!'); },
        function () { showToast('복사에 실패했습니다.', true); }
      );
    });
    wrap.appendChild(btn);
    return wrap;
  }

  // 전체 복사: 엑셀 한 열에 붙도록 줄 단위.
  // RMA 모드: 스토리지 = 모델명(A열)\t시리얼(B열), 메모리 = (빈 A열)\t시리얼
  function copyAllResults() {
    if (allResults.length === 0) return;
    var isRma = document.body.classList.contains('rma-mode');
    var lines = allResults.flatMap(function (r) {
      if (r.type === 'type1') {
        var values = includeWithoutS ? [r.serialWithS, r.serialWithoutS] : [r.serialWithS];
        return isRma ? values.map(function (v) { return '\t' + v; }) : values;
      }
      return [isRma ? (r.model + '\t' + r.serial) : r.serial];
    });
    writeClipboard(lines.join('\n')).then(
      function () { flashButton(copyAllBtn, '복사됨! (' + allResults.length + '건)'); },
      function () { showToast('복사에 실패했습니다.', true); }
    );
  }

  function setRmaMode(isRma) {
    document.body.classList.toggle('rma-mode', isRma);
    modeLabelDefault.classList.toggle('active', !isRma);
    modeLabelRma.classList.toggle('active', isRma);
    keepFocus();
  }

  function clearResults() {
    resultBody.innerHTML = '';
    scanCount = 0;
    countLabel.textContent = 0;
    allResults = [];
    emptyMsg.style.display = 'block';
    keepFocus();
  }

  copyAllBtn.addEventListener('click', copyAllResults);
  clearResultsBtn.addEventListener('click', clearResults);
  rmaToggle.addEventListener('change', function (e) { setRmaMode(e.target.checked); });
  includeWithoutSToggle.addEventListener('change', function (e) {
    includeWithoutS = e.target.checked;
    keepFocus();
  });

  keepFocus();
})();
