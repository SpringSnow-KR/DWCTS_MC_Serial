// index.html / css / js 원본으로 앱스크립트용 HTML 파일들을 만듭니다.
//   node tools/build-gas.js          -> apps-script/ 에 Index/Style/Parser/App.html 생성
//   node tools/build-gas.js --check  -> 생성본이 원본과 맞는지만 검사 (npm test 에서 사용)
// 앱스크립트는 .html 파일만 올릴 수 있어서 CSS/JS를 <style>/<script>로 감싸 따로 둡니다.
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const NOTE = '자동 생성 파일 - 직접 고치지 말고 원본을 고친 뒤 npm run build 하세요.';

function build() {
  let index = read('index.html');
  const swaps = [
    ['<link rel="stylesheet" href="css/style.css">', "<?!= include('Style'); ?>"],
    ['<script src="js/serial-parser.js"></script>', "<?!= include('Parser'); ?>"],
    ['<script src="js/app.js"></script>', "<?!= include('App'); ?>"],
    // ② RMA 조회 탭: 로직 + 화면 코드를 Rma.html 하나로 합쳐 넣음 (두 번째 태그는 비움)
    ['<script src="js/rma-lookup.js"></script>', "<?!= include('Rma'); ?>"],
    ['<script src="js/rma-app.js"></script>', ''],
  ];
  for (const [from, to] of swaps) {
    if (!index.includes(from)) throw new Error('index.html 에서 찾을 수 없음: ' + from);
    index = index.replace(from, to);
  }
  // 템플릿 문법(<? ?>)이 원본에 섞여 있으면 앱스크립트가 오작동하므로 막음
  for (const f of ['css/style.css', 'js/serial-parser.js', 'js/app.js', 'js/rma-lookup.js', 'js/rma-app.js']) {
    if (read(f).includes('<?')) throw new Error(f + ' 에 "<?" 가 있으면 안 됩니다.');
  }
  index = index.replace('<!DOCTYPE html>', '<!DOCTYPE html>\n<!-- ' + NOTE + ' (원본: index.html) -->');
  return {
    'Index.html': index,
    'Style.html': '<!-- ' + NOTE + ' (원본: css/style.css) -->\n<style>\n' + read('css/style.css') + '</style>\n',
    'Parser.html': '<!-- ' + NOTE + ' (원본: js/serial-parser.js) -->\n<script>\n' + read('js/serial-parser.js') + '</script>\n',
    'App.html': '<!-- ' + NOTE + ' (원본: js/app.js) -->\n<script>\n' + read('js/app.js') + '</script>\n',
    'Rma.html': '<!-- ' + NOTE + ' (원본: js/rma-lookup.js + js/rma-app.js) -->\n<script>\n' + read('js/rma-lookup.js') + '\n' + read('js/rma-app.js') + '</script>\n',
  };
}

const out = build();
const dir = path.join(root, 'apps-script');
if (process.argv.includes('--check')) {
  const stale = Object.keys(out).filter(f => {
    const p = path.join(dir, f);
    return !fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== out[f];
  });
  if (stale.length) {
    console.log('FAIL 앱스크립트 생성본이 옛날 것: ' + stale.join(', ') + ' -> npm run build');
    process.exit(1);
  }
  console.log('PASS 앱스크립트 생성본 최신');
} else {
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, c] of Object.entries(out)) fs.writeFileSync(path.join(dir, f), c);
  console.log('apps-script/ 에 ' + Object.keys(out).join(', ') + ' 생성');
}
