/*
  app.js : QR 시리얼 추출기 화면 동작
  - 스캔 입력(키보드 이벤트) -> 한 줄 완성(Enter) -> SerialParser로 판별 -> 결과 표에 추가
  - 판별 로직 자체는 js/serial-parser.js 에 있습니다.
*/
(function () {
  'use strict';

  var SP = window.SerialParser;
  var parseLine = SP.parseSerialLine;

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
  var soundToggle = document.getElementById('soundToggle');
  var dupCountLabel = document.getElementById('dupCountLabel');
  var failCountLabel = document.getElementById('failCountLabel');

  // 스캔 결과 전체 (스캔한 순서대로). 화면은 매번 이 배열로부터 다시 그립니다.
  // entry: { id, parsed }
  var entries = [];
  var nextId = 1;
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
  // 소리: 찍힐 때마다 순번을 한국어로 읽어줌 (일, 이, 삼 ...)
  //  - 중복 = "중복", 인식 실패 = "실패", 길이/문자 이상 = 순번 + "확인"
  //  - 한국어 음성이 없는 PC면 삑 소리로 대체
  // ------------------------------------------------------------
  var soundOn = true;
  var koVoice = null;
  var audioCtx = null;

  function pickVoice() {
    if (!('speechSynthesis' in window)) return;
    var voices = window.speechSynthesis.getVoices();
    koVoice = voices.filter(function (v) { return /^ko/i.test(v.lang); })[0] || null;
  }
  if ('speechSynthesis' in window) {
    pickVoice();
    window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
  }

  function beep(freq, ms, times) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      for (var i = 0; i < (times || 1); i++) {
        var t = audioCtx.currentTime + i * (ms / 1000 + 0.06);
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.15, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(t);
        osc.stop(t + ms / 1000);
      }
    } catch (e) { /* 소리 장치 없음 - 무시 */ }
  }

  // kind: 'ok' | 'warn' | 'dup' | 'fail'
  function announce(kind, number) {
    if (!soundOn) return;
    var text = kind === 'dup' ? '중복'
             : kind === 'fail' ? '실패'
             : SP.toSinoKorean(number) + (kind === 'warn' ? ' 확인' : '');

    if (koVoice) {
      var synth = window.speechSynthesis;
      synth.cancel(); // 빠르게 연속 스캔 시 밀리지 않도록 이전 음성은 끊고 최신 것만
      var u = new SpeechSynthesisUtterance(text);
      u.voice = koVoice;
      u.lang = koVoice.lang;
      u.rate = 1.5;
      synth.speak(u);
    } else if (kind === 'ok') {
      beep(880, 80, 1);
    } else if (kind === 'dup') {
      beep(330, 120, 2);
    } else {
      beep(220, 250, 1);
    }
  }

  // ------------------------------------------------------------
  // 결과 표 (entries 배열 -> 화면)
  // ------------------------------------------------------------

  // entries를 훑어서 순번/중복 정보를 계산합니다.
  //  - 순번: 중복·미확인을 뺀 "정상 건"에만 1, 2, 3 ... (지우면 자동으로 다시 매김)
  //  - 중복: 같은 시리얼이 앞에 있으면 그 건의 순번을 기록
  function computeView() {
    var firstByKey = {};
    var num = 0, dup = 0, fail = 0;
    var view = entries.map(function (e) {
      var key = SP.dedupKey(e.parsed);
      var v = { entry: e, num: null, dupOf: null };
      if (!key) {
        fail++;
      } else if (firstByKey[key]) {
        v.dupOf = firstByKey[key];
        dup++;
      } else {
        v.num = ++num;
        firstByKey[key] = v;
      }
      return v;
    });
    return { rows: view, total: num, dup: dup, fail: fail };
  }

  function render(highlightIds) {
    var view = computeView();
    countLabel.textContent = view.total;
    dupCountLabel.textContent = view.dup;
    failCountLabel.textContent = view.fail;
    emptyMsg.style.display = entries.length ? 'none' : 'block';

    var frag = document.createDocumentFragment();
    for (var i = view.rows.length - 1; i >= 0; i--) { // 최신이 위로
      frag.appendChild(buildRow(view.rows[i], highlightIds));
    }
    resultBody.innerHTML = '';
    resultBody.appendChild(frag);
    saveState();
    return view;
  }

  function buildRow(v, highlightIds) {
    var parsed = v.entry.parsed;
    var tr = document.createElement('tr');
    if (highlightIds && highlightIds.indexOf(v.entry.id) !== -1) tr.classList.add('flash');

    // 순번
    var numTd = document.createElement('td');
    numTd.className = 'num';
    if (v.num) {
      numTd.textContent = v.num;
    } else if (v.dupOf) {
      numTd.innerHTML = '<span class="dup-badge">중복</span>';
    } else {
      numTd.textContent = '-';
    }
    tr.appendChild(numTd);

    // 유형
    var tagTd = document.createElement('td');
    var tag = document.createElement('span');
    tag.className = 'tag ' + parsed.type;
    tag.textContent = parsed.type === 'type1' ? '메모리' : parsed.type === 'type2' ? '스토리지' : '미확인';
    tagTd.appendChild(tag);
    tr.appendChild(tagTd);

    // 시리얼
    var serialTd = document.createElement('td');
    if (parsed.type === 'type1') {
      serialTd.appendChild(buildSerialRow('S 포함', parsed.serialWithS));
      serialTd.appendChild(buildSerialRow('S 제외', parsed.serialWithoutS));
    } else if (parsed.type === 'type2') {
      serialTd.appendChild(buildSerialRow('SN', parsed.serial));
    } else {
      var span = document.createElement('span');
      span.className = 'unknown-msg';
      span.textContent = '형식을 인식하지 못했습니다.';
      serialTd.appendChild(span);
    }
    if (v.dupOf) {
      tr.classList.add('dup-row');
      var dupMsg = document.createElement('div');
      dupMsg.className = 'dup-msg';
      dupMsg.textContent = '이미 찍은 시리얼 (' + v.dupOf.num + '번과 같음) - 전체 복사에서 제외';
      serialTd.appendChild(dupMsg);
    } else if (parsed.warnings && parsed.warnings.length) {
      tr.classList.add('serial-warn-row');
      var warn = document.createElement('div');
      warn.className = 'serial-warn';
      warn.textContent = '⚠ ' + parsed.warnings.join(' / ') + ' - 다시 스캔해서 확인하세요';
      serialTd.appendChild(warn);
    }
    tr.appendChild(serialTd);

    // 모델명
    var modelTd = document.createElement('td');
    if (parsed.type !== 'unknown' && parsed.model) {
      modelTd.appendChild(buildSerialRow('모델명', parsed.model));
      if (parsed.desc) {
        var desc = document.createElement('div');
        desc.className = 'desc';
        desc.title = parsed.desc;
        desc.textContent = parsed.desc;
        modelTd.appendChild(desc);
      }
    } else {
      modelTd.textContent = '-';
      modelTd.className = 'muted';
    }
    tr.appendChild(modelTd);

    // 원본
    var rawTd = document.createElement('td');
    var raw = document.createElement('span');
    raw.className = 'raw';
    raw.title = parsed.raw;
    raw.textContent = truncateText(parsed.raw, 12);
    rawTd.appendChild(raw);
    tr.appendChild(rawTd);

    // 개별 지우기
    var delTd = document.createElement('td');
    var delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-btn';
    delBtn.title = '이 건 지우기';
    delBtn.setAttribute('aria-label', '이 건 지우기');
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', function () { removeEntry(v.entry.id); });
    delTd.appendChild(delBtn);
    tr.appendChild(delTd);

    return tr;
  }

  function processLine(rawLine) {
    var parsed = parseLine(rawLine);
    if (!parsed) return;

    var entry = { id: nextId++, parsed: parsed };
    entries.push(entry);

    // 방금 찍은 건이 중복이면 원래 건도 같이 반짝이게
    var view = computeView();
    var me = view.rows[view.rows.length - 1];
    var highlight = [entry.id];
    if (me.dupOf) highlight.push(me.dupOf.entry.id);
    render(highlight);

    if (me.dupOf) {
      announce('dup');
      showToast('중복: ' + me.dupOf.num + '번과 같은 시리얼입니다.', true);
    } else if (!me.num) {
      announce('fail');
    } else if (parsed.warnings.length) {
      announce('warn', me.num);
      showToast('시리얼 이상: ' + parsed.warnings.join(' / '), true);
    } else {
      announce('ok', me.num);
    }
    keepFocus();
  }

  var lastRemoved = null; // 되돌리기용
  function removeEntry(id) {
    var idx = entries.findIndex(function (e) { return e.id === id; });
    if (idx === -1) return;
    lastRemoved = { entry: entries[idx], index: idx };
    entries.splice(idx, 1);
    render();
    showToast('1건 지웠습니다. (Ctrl+Z 되돌리기)');
  }
  function undoRemove() {
    if (!lastRemoved) return;
    entries.splice(lastRemoved.index, 0, lastRemoved.entry);
    render([lastRemoved.entry.id]);
    lastRemoved = null;
    showToast('되돌렸습니다.');
  }
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'KeyZ' && lastRemoved) {
      e.preventDefault();
      undoRemove();
    }
  });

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

  // 전체 복사: 중복·미확인 제외, 찍은 순서대로. 엑셀 한 열에 붙도록 줄 단위.
  // RMA 모드: 모델명(A열)\t시리얼(B열). 모델명을 모르면 A열은 빈칸
  function copyAllResults() {
    var view = computeView();
    var valid = view.rows.filter(function (v) { return v.num; });
    if (valid.length === 0) return;
    var isRma = document.body.classList.contains('rma-mode');
    var lines = valid.flatMap(function (v) {
      var r = v.entry.parsed;
      if (r.type === 'type1') {
        var values = includeWithoutS ? [r.serialWithS, r.serialWithoutS] : [r.serialWithS];
        return isRma ? values.map(function (x) { return (r.model || '') + '\t' + x; }) : values;
      }
      return [isRma ? ((r.model || '') + '\t' + r.serial) : r.serial];
    });
    writeClipboard(lines.join('\n')).then(
      function () { flashButton(copyAllBtn, '복사됨! (' + valid.length + '건)'); },
      function () { showToast('복사에 실패했습니다.', true); }
    );
  }

  function setRmaMode(isRma) {
    document.body.classList.toggle('rma-mode', isRma);
    modeLabelDefault.classList.toggle('active', !isRma);
    modeLabelRma.classList.toggle('active', isRma);
    keepFocus();
  }

  // 전체 지우기: 100~200건을 한 번에 날리지 않도록 2초 안에 한 번 더 눌러야 지워짐
  var clearArmed = null;
  function clearResults() {
    if (!entries.length) return;
    if (!clearArmed) {
      clearResultsBtn.textContent = '한 번 더 누르면 ' + entries.length + '건 삭제';
      clearResultsBtn.classList.add('armed');
      clearArmed = setTimeout(disarmClear, 2000);
      return;
    }
    disarmClear();
    entries = [];
    lastRemoved = null;
    render();
    keepFocus();
  }
  function disarmClear() {
    clearTimeout(clearArmed);
    clearArmed = null;
    clearResultsBtn.textContent = '전체 지우기';
    clearResultsBtn.classList.remove('armed');
  }

  // ------------------------------------------------------------
  // 새로고침/창 닫힘에 대비해 브라우저에 자동 저장 (이 PC·이 브라우저에만 남음)
  // ------------------------------------------------------------
  var STORE_KEY = 'qrSerialExtractor.v1';
  function saveState() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        raws: entries.map(function (e) { return e.parsed.raw; }),
        sound: soundOn
      }));
    } catch (e) { /* 저장 불가 환경 - 무시 */ }
  }
  function loadState() {
    try {
      var data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!data) return;
      (data.raws || []).forEach(function (raw) {
        var parsed = parseLine(raw);
        if (parsed) entries.push({ id: nextId++, parsed: parsed });
      });
      if (data.sound === false) soundOn = false;
    } catch (e) { /* 무시 */ }
  }

  copyAllBtn.addEventListener('click', copyAllResults);
  clearResultsBtn.addEventListener('click', clearResults);
  rmaToggle.addEventListener('change', function (e) { setRmaMode(e.target.checked); });
  includeWithoutSToggle.addEventListener('change', function (e) {
    includeWithoutS = e.target.checked;
    keepFocus();
  });
  soundToggle.addEventListener('change', function (e) {
    soundOn = e.target.checked;
    if (!soundOn && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    saveState();
    keepFocus();
  });

  loadState();
  soundToggle.checked = soundOn;
  render();
  keepFocus();
})();
