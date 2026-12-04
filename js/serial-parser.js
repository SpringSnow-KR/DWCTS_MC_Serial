/*
  serial-parser.js : QR/바코드 스캔 문자열 -> 시리얼 판별 (순수 로직, 화면과 무관)
  - 브라우저: window.SerialParser 로 사용
  - Node(테스트): require('./serial-parser') 로 사용
*/
(function (root) {
  'use strict';

  // 정상 시리얼 길이 (이 길이가 아니면 결과에 경고 표시)
  var SERIAL_RULES = {
    storageLength: 12, // 스토리지(크루셜 SSD): 12자리 (0-9, A-F)
    memoryLength: 19   // 메모리(S802...): S 포함 19자리
  };

  // ---- 한글 자판으로 쳐진 글자 -> 원래 영문 키로 되돌리기 (두벌식) ----
  // 예: "HT센://ㅊ겨.새/?ㅔ=..." -> "HTtps://cru.to/?p=..."
  var HANGUL_INIT = ['r','R','s','e','E','f','a','q','Q','t','T','d','w','W','c','z','x','v','g'];
  var HANGUL_VOWEL = ['k','o','i','O','j','p','u','P','h','hk','ho','hl','y','n','nj','np','nl','b','m','ml','l'];
  var HANGUL_FINAL = ['','r','R','rt','s','sw','sg','e','f','fr','fa','fq','ft','fx','fv','fg','a','q','qt','t','T','d','w','c','z','x','v','g'];
  // 호환 자모 ㄱ(U+3131) ~ ㅎ(U+314E)
  var HANGUL_COMPAT_CONS = ['r','R','rt','s','sw','sg','e','E','f','fr','fa','fq','ft','fx','fv','fg','a','q','Q','qt','t','T','d','w','W','c','z','x','v','g'];

  function restoreHangulKeys(text) {
    if (!/[ㄱ-ㅣ가-힣]/.test(text)) return text;
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 0xAC00 && c <= 0xD7A3) {
        var idx = c - 0xAC00;
        out += HANGUL_INIT[Math.floor(idx / 588)] + HANGUL_VOWEL[Math.floor((idx % 588) / 28)] + HANGUL_FINAL[idx % 28];
      } else if (c >= 0x3131 && c <= 0x314E) {
        out += HANGUL_COMPAT_CONS[c - 0x3131];
      } else if (c >= 0x314F && c <= 0x3163) {
        out += HANGUL_VOWEL[c - 0x314F];
      } else {
        out += text.charAt(i);
      }
    }
    return out;
  }

  // 스캔 한 줄 -> { type, raw, ..., warnings: [] } / 빈 줄이면 null
  //  type1(메모리)  : serialWithS, serialWithoutS
  //  type2(스토리지): serial, model
  //  unknown        : 인식 실패
  function parseSerialLine(rawLine) {
    // 제어문자(스캐너 GS/RS 등) -> 공백, 앞뒤 공백 제거, 한글 자판 글자 복원
    var line = restoreHangulKeys(String(rawLine || '').replace(/[\x00-\x1F\x7F]/g, ' ').trim());
    if (!line) return null;

    var result = null;

    // 형식 A: 크루셜 URL QR -> https://cru.to/?p=모델&s=시리얼&o=...
    var urlSerial = line.match(/[?&]s=([A-Za-z0-9]+)/i);
    if (/^https?:\/\//i.test(line) && urlSerial) {
      var urlModel = line.match(/[?&]p=([A-Za-z0-9\-]+)/i);
      result = {
        type: 'type2',
        raw: line,
        serial: urlSerial[1].toUpperCase(),
        model: urlModel ? urlModel[1].toUpperCase() : null
      };
    }

    // 형식 B: SN: 포함 다중 정보 QR -> SN: 뒤 영숫자만, 모델은 PN:/MPN:
    if (!result) {
      var snMatch = line.match(/\bSN\s*:\s*([A-Za-z0-9]+)/i);
      if (snMatch) {
        var pnMatch = line.match(/\bM?PN\s*:\s*([A-Za-z0-9\-]+)/i);
        result = {
          type: 'type2',
          raw: line,
          serial: snMatch[1].toUpperCase(),
          model: pnMatch ? pnMatch[1].toUpperCase() : null
        };
      }
    }

    // 형식 C: S802로 시작하는 메모리 시리얼
    if (!result && /^S802/i.test(line)) {
      var mem = line.replace(/\s+/g, '').toUpperCase();
      result = { type: 'type1', raw: line, serialWithS: mem, serialWithoutS: mem.slice(1) };
    }

    // 형식 D: 접두어 없는 시리얼 바코드 (예: 21172ED24D6B) -> 스토리지
    if (!result && /^[0-9A-F]{10,14}$/i.test(line)) {
      result = { type: 'type2', raw: line, serial: line.toUpperCase(), model: null };
    }

    if (!result) return { type: 'unknown', raw: line, warnings: [] };

    // ---- 길이/문자 검증 ----
    var warnings = [];
    if (result.type === 'type2') {
      var s = result.serial;
      if (s.length !== SERIAL_RULES.storageLength) {
        warnings.push('길이 ' + s.length + '자리 (정상 ' + SERIAL_RULES.storageLength + '자리)');
      }
      if (/[^0-9A-F]/i.test(s)) warnings.push('0-9, A-F 외 문자 포함');
    } else {
      var m = result.serialWithS;
      if (m.length !== SERIAL_RULES.memoryLength) {
        warnings.push('길이 ' + m.length + '자리 (정상 ' + SERIAL_RULES.memoryLength + '자리)');
      }
      if (/[^0-9A-Z]/i.test(m)) warnings.push('영문/숫자 외 문자 포함');
    }
    result.warnings = warnings;
    return result;
  }

  // 중복 판정 기준값: 메모리 = S 포함 시리얼, 스토리지 = SN, 미확인 = null(중복 판정 안 함)
  function dedupKey(parsed) {
    if (!parsed) return null;
    if (parsed.type === 'type1') return 'M:' + parsed.serialWithS;
    if (parsed.type === 'type2') return 'S:' + parsed.serial;
    return null;
  }

  // 숫자 -> 한자어 수사 (음성 안내용). 1 -> 일, 10 -> 십, 125 -> 백이십오, 2000 -> 이천
  var SINO_DIGITS = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
  var SINO_UNITS = ['', '십', '백', '천'];
  function toSinoKorean(n) {
    n = Math.floor(Number(n));
    if (!(n > 0) || n >= 10000) return String(n);
    var s = String(n);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var digit = Number(s[i]);
      var unit = SINO_UNITS[s.length - 1 - i];
      if (digit === 0) continue;
      // 십/백/천 앞의 '일'은 읽지 않음 (일십 X -> 십)
      out += (digit === 1 && unit ? '' : SINO_DIGITS[digit]) + unit;
    }
    return out;
  }

  var api = {
    SERIAL_RULES: SERIAL_RULES,
    restoreHangulKeys: restoreHangulKeys,
    parseSerialLine: parseSerialLine,
    dedupKey: dedupKey,
    toSinoKorean: toSinoKorean
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SerialParser = api;
  }
})(typeof window !== 'undefined' ? window : this);
