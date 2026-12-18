/* 갤럭시 Z 폴드 시연판 화면. 데이터는 ../js 의 CaveStore(소스 계층)에서 받고 여기서는 그리기만 합니다.
 * 데이터 출처 결정:
 *  1) 주소에 ?source= 가 있으면 그대로 따릅니다(예: ?source=rest&base=/api, ?source=mock).
 *  2) 백엔드가 이 페이지를 서비스하면(http/https) 같은 서버의 /api 를 먼저 확인해, 응답하면 REST(실제 DB), 아니면 예시 데이터.
 *  3) 파일로 열었으면(file://) 예시 데이터.
 * 어느 쪽이든 상단 배지에 지금 출처가 표시됩니다. DB 접속 정보는 이 파일에 없습니다. */
(function (g) {
  var U = g.CaveUtil, CFG = g.CAVE_CONFIG;
  var MIN = 60000, H = 3600000, D = 86400000;
  var $ = function (id) { return document.getElementById(id); };
  var LOOK = {
    alert: { label: '경고', cls: 'alert' }, warn: { label: '주의', cls: 'warn' },
    off: { label: '수신 없음', cls: 'off' }, ok: { label: '정상', cls: 'ok' }
  };
  var META = {
    temp: { label: '온도', unit: '℃', dec: 1, minSpan: 1, max: 30 },
    hum: { label: '습도', unit: '%', dec: 1, minSpan: 2, max: 100 },
    co2: { label: 'CO2', unit: 'ppm', dec: 0, minSpan: 200, max: 2500 },
    radon: { label: '라돈', unit: 'Bq/m³', dec: 0, minSpan: 40, max: 400 },
    level: { label: '수위', unit: 'cm', dec: 1, minSpan: 2, max: 100 },
    ec: { label: '전기전도도', unit: 'mS/cm', dec: 3, minSpan: 0.02, max: 1 },  // DB conductivity_ms_cm (2026-12-11)
    /* 라돈 센서(S6)가 자체로 재는 온도·습도. 서버 필드 radon_temp / radon_hum (config.metricFields, 웹 dash.js 와 같은 값) */
    rtemp: { label: '온도(라돈센서)', unit: '℃', dec: 1, minSpan: 1, max: 30 },
    rhum: { label: '습도(라돈센서)', unit: '%', dec: 0, minSpan: 2, max: 100 }
  };
  /* ── 센서별 항목: 한곳에 모은 설정(2026-12-11) ──
   * 1순위: 서버 /config 의 sensors[].metrics (센서마다 항목 목록). 화면 키(temp…) 나 서버 필드명(config.metricFields.fields) 모두 받습니다.
   *        문자열 대신 {key, label, unit, dec} 객체로 오면 라벨·단위도 그 값으로 씁니다. sensors[].defaultMetric 이 있으면 기본 항목으로 씁니다.
   * 2순위(대비값): /config 에 metrics 가 없을 때만 아래 SPEC.fallback (2026-12-11 확정 사양, 적힌 순서 = 화면 순서)
   *   대기 센서 = 온도·습도·CO2 / S4 = 온도·습도·CO2·수위·전기전도도 / S6 = 온도(대기)·습도(대기)·CO2·라돈·온도(라돈센서)·습도(라돈센서)
   * 표시 순서는 BASE_M(웹 METRIC_ORDER 와 같음). BASE_M 에 없는 /config 항목은 뒤에 붙입니다.
   * 기본 항목: sensors[].defaultMetric → SPEC.defaultPriority 중 그 센서에 있는 첫 항목 → 첫 항목
   * 지도 색: 웹과 같이 수질(water, S4)만 파랑, S6 을 포함한 나머지는 대기 환경 빨강 */
  var BASE_M = ['temp', 'hum', 'co2', 'radon', 'rtemp', 'rhum', 'level', 'ec'];   // 화면 표시 순서(라돈센서 온도·습도 rtemp·rhum 포함)
  var SPEC = {
    fallback: { '4': ['temp', 'hum', 'co2', 'level', 'ec'], '6': ['temp', 'hum', 'co2', 'radon', 'rtemp', 'rhum'] },
    fallbackDefault: ['temp', 'hum', 'co2'],                                       // 위에 없는 센서(대기)
    kind: { '4': 'water' },                                                        // 서버가 kind 를 안 줄 때의 지도 종류(그 밖은 air)
    defaultPriority: ['radon', 'co2']                                     // 기본 항목 우선순위: S6 은 라돈, 그 밖(S4 포함)은 CO2 — 웹 firstMetric 과 같음
  };
  var RANGES = [{ v: '1h', label: '1시간', ms: H, step: MIN }, { v: '6h', label: '6시간', ms: 6 * H, step: 5 * MIN },
    { v: '24h', label: '24시간', ms: D, step: 15 * MIN }, { v: '7d', label: '7일', ms: 7 * D, step: 2 * H }];
  var S = { sel: null, dl: 'th', metric: 'co2', range: '24h', custom: null, cam: null, rr: '24h', rcustom: null };   // custom: '기간 설정'으로 고른 {from, to}(ms). rr/rcustom: 라돈 카드의 기간
  var MIN_SPAN = 5 * MIN;                                                       // 직접 지정: 최소 5분. 2026-12-17: 90일 제한 해제(서버가 집계 테이블로 읽음)
  var DATA_START = U.make(2025, 2, 1);                                          // DB 의 첫 데이터(2025-02)
  var AUTO_STEPS = [MIN, 5 * MIN, 15 * MIN, 30 * MIN, H, 2 * H, 6 * H, 12 * H, D, 2 * D, 7 * D]; // 직접 지정 시 자동 간격 후보(데스크톱과 같음)
  var store, source, info = { kind: 'mock', note: '' };
  var hoursKey = '', cache = {};
  /* 그래프 두 개(주 추이 / 라돈 카드)의 요소 id. 그리기·짚기(툴팁)는 같은 함수를 키로 나눠 씁니다 */
  var CH = {
    main: { chart: 'chart', host: 'svgHost', title: 'chartTitle', sub: 'chartSub', stats: 'stats', tip: 'tip', vline: 'vline' },
    /* 라돈 카드: 웹과 달리 한 그래프에 겹치지 않고 항목마다 그래프 하나(좁은 화면에서 단위가 다른 세 값을 읽기 쉽게) */
    radon: { chart: 'rChart', host: 'rHost', title: 'rT', sub: null, stats: 'rStats', tip: 'rTip', vline: 'rVline' },
    rtemp: { chart: 'rtChart', host: 'rtHost', title: 'rtT', sub: null, stats: 'rtStats', tip: 'rtTip', vline: 'rtVline' },
    rhum: { chart: 'rhChart', host: 'rhHost', title: 'rhT', sub: null, stats: 'rhStats', tip: 'rhTip', vline: 'rhVline' }
  };
  var chartDatas = { main: null, radon: null, rtemp: null, rhum: null };
  var holding = null;   // 손가락으로 짚고 있는 그래프 키. 그동안은 그 그래프를 갈아끼우지 않음(툴팁이 사라지지 않게)

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pill(k, text) { return '<span class="pill ' + LOOK[k].cls + '"><i class="dot"></i>' + esc(text || LOOK[k].label) + '</span>'; }
  /* 같은 내용이면 다시 쓰지 않아 스크롤·터치·열린 목록이 끊기지 않게 합니다 */
  /* 주의: 캐시 키가 요소 id 라서 innerHTML 을 직접 바꾸면 안 됩니다(비울 때도 setHtml(el, '') 사용) */
  function setHtml(el, html) { var k = el.id || ''; if (cache[k] === html && k) return false; cache[k] = html; el.innerHTML = html; return true; }
  /* mock 의 상대경로 이미지(assets/…)는 이 페이지(mobile/) 기준이 아니라 상위 폴더 기준 */
  function asset(u) { return !u || /^(https?:)?\/\//.test(u) || u.charAt(0) === '/' || /^data:/.test(u) ? u : '../' + u; }

  /* ── 데이터 출처 결정 ── */
  function getJson(url, ms) {
    var ac = g.AbortController ? new AbortController() : null, t = ac && setTimeout(function () { ac.abort(); }, ms || 6000);
    return fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: ac ? ac.signal : undefined }).then(function (r) {
      if (t) clearTimeout(t);
      if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
      return r.json();
    });
  }
  function decideSource() {
    var q = new URLSearchParams(location.search);
    if (q.get('source')) { info.kind = CFG.source.type; info.note = '주소로 지정'; return Promise.resolve(); }
    if (location.protocol === 'file:') { CFG.source.type = 'mock'; info = { kind: 'mock', note: '파일로 열림' }; return Promise.resolve(); }
    var base = (CFG.source.rest.base || '/api').replace(/\/$/, '');
    return getJson(base + '/config').then(function (c) {
      if (!c || !Array.isArray(c.sensors)) throw new Error('config');
      return getJson(base + '/sensors/latest');
    }).then(function () { CFG.source.type = 'rest'; info = { kind: 'rest', note: '' }; })
      .catch(function (e) { console.warn('[fold] /api 확인 실패 → 예시 데이터', e && e.message); CFG.source.type = 'mock'; info = { kind: 'mock', note: '서버 응답 없음', fallback: true }; });
  }

  /* ── 파생 값 ── */
  function rawSensor(id) { id = String(id); return store.sensors.filter(function (x) { return String(x.id) === id; })[0] || null; }
  /* 서버 항목 이름 → 화면 키(META). 서버 필드명(water_level_m 등)은 config.metricFields 로 되돌리고, 모르는 이름은 그대로 키로 씁니다 */
  function screenKey(n) {
    if (META[n]) return n;
    var mf = CFG.metricFields || {};
    for (var k in mf) if (mf[k].fields && mf[k].fields.indexOf(n) >= 0) return k;
    return n;
  }
  var msMemo = {};
  function metricsOf(id) {
    var s = rawSensor(id), sid = String(id).replace(/^S/i, ''), out = [];
    if (s && Array.isArray(s.metrics) && s.metrics.length) {
      var sig = JSON.stringify(s.metrics);
      if (msMemo[id] && msMemo[id].sig === sig) return msMemo[id].ms;
      s.metrics.forEach(function (it) {
        var o = it && typeof it === 'object' ? it : { key: it }, k = screenKey(String(o.key || o.id || o.name || ''));
        if (!k) return;
        /* 모르는 항목이나 서버가 라벨을 준 항목은 표시 정보를 만들거나 덮어씀 */
        if (!META[k]) META[k] = { label: k, unit: '', dec: 1, minSpan: 1, max: 100 };
        ['label', 'unit', 'dec', 'minSpan', 'max'].forEach(function (p) { if (o[p] !== undefined) META[k][p] = o[p]; });
        if (out.indexOf(k) < 0) out.push(k);
      });
      out = BASE_M.filter(function (m) { return out.indexOf(m) >= 0; }).concat(out.filter(function (m) { return BASE_M.indexOf(m) < 0; }));
      msMemo[id] = { sig: sig, ms: out };
      return out;
    }
    return (SPEC.fallback[sid] || SPEC.fallbackDefault).slice();   // 대비값은 적힌 순서 그대로(대표 항목 먼저)
  }
  function hasM(id, m) { return metricsOf(id).indexOf(m) >= 0; }
  /* 항목 이름: 같은 센서에 라돈센서 온도·습도(rtemp·rhum)가 있으면 대기 온도·습도에 '(대기)'를 붙여 구분(웹 dash.js L() 과 같은 규칙) */
  function lab(m, id) {
    var b = META[m].label;
    return (m === 'temp' || m === 'hum') && hasM(id, m === 'temp' ? 'rtemp' : 'rhum') ? b + '(대기)' : b;
  }
  function kindOf(id) {
    var s = rawSensor(id), sid = String(id).replace(/^S/i, '');
    if (s && s.kind) return s.kind;
    return SPEC.kind[sid] || 'air';
  }
  /* 골라 둔 항목이 이 센서에 없으면 그 센서의 기본 항목으로(웹 firstMetric 과 같은 역할) */
  function firstMetric(id, cur) {
    var ms = metricsOf(id), s = rawSensor(id), d = s && s.defaultMetric ? screenKey(String(s.defaultMetric)) : null;
    if (ms.indexOf(cur) >= 0) return cur;
    if (d && ms.indexOf(d) >= 0) return d;
    var p = SPEC.defaultPriority.filter(function (m) { return ms.indexOf(m) >= 0; })[0];
    return p || ms[0] || 'co2';
  }
  /* 센서를 새로 고를 때는 그 센서의 기본 항목부터(S4 를 포함한 그 밖은 CO2, S6 은 라돈 — 웹과 같음) */
  function defaultMetric(id) { return firstMetric(id, null); }
  function sensors(now) {
    return store.sensors.map(function (s) {
      var st = store.statusOf(s.id, now), r = st.r, live = st.key !== 'off';
      var o = { id: s.id, name: s.name, label: s.label || ('S' + s.id), x: s.x, y: s.y, key: st.key, lv: st, ts: r ? r.ts : null };
      var ms = metricsOf(s.id);
      Object.keys(META).forEach(function (m) { o[m] = live && r && r[m] !== undefined ? r[m] : null; o['has_' + m] = ms.indexOf(m) >= 0; });
      /* 지도 종류: 서버 kind → SPEC.kind(S4 수질) → 대기. 색은 수질만 파랑, 나머지(S6 포함) 빨강(웹과 같음) */
      o.kind = kindOf(s.id);
      return o;
    });
  }
  /* 2026-12-11 피드백: CCTV 라벨을 센서 점에서 떨어뜨림. [dx, dy] px, 원래 좌표(서버 값)는 그대로 두고 표시만 옮김 */
  var CAM_OFF = { cctv0: [-14, 24], cctv1: [-44, 4], cctv2: [-42, 12], cctv3: [14, 12], cctv4: [20, 12], cctv5: [0, -12], cctv6: [-2, 18], cctv7: [-14, -44], cctv8: [-34, -8] };
  function camOff(c) { return CAM_OFF[String(c.id).toLowerCase()] || CAM_OFF[String(c.short || c.name).toLowerCase()] || [0, 0]; }
  function camOffStyle(c) { var o = camOff(c); return ';--dx:' + o[0] + 'px;--dy:' + o[1] + 'px'; }
  function camName(c) { return c.name.replace(' [위치 확인 필요]', ''); }
  function camPending(c) { return !!(c && c.pending && !c.online); }
  function entryPending() { return store.cameras.length > 0 && store.cameras.every(camPending); }

  /* ── 컨트롤(한 번만 만들고 상태만 갱신: 열린 목록·스크롤이 끊기지 않게) ── */
  function buildControls() {
    var rtabs = RANGES.map(function (r) { return '<button type="button" data-r="' + r.v + '">' + r.label + '</button>'; }).join('') +
      '<button type="button" data-r="custom" aria-haspopup="dialog">기간 설정</button>';
    $('rangeTabs').innerHTML = rtabs;
    $('rRange').innerHTML = rtabs;   // 라돈 카드도 같은 기간 버튼(웹 라돈 탭과 같음)
    var rangeClick = function (key) {
      return function (e) {
        var b = e.target.closest('[data-r]'); if (!b) return;
        if (b.getAttribute('data-r') === 'custom') { openPeriod(b, key); return; }
        if (key === 'radon') S.rr = b.getAttribute('data-r'); else S.range = b.getAttribute('data-r');
        render();
      };
    };
    $('rangeTabs').onclick = rangeClick('main');
    $('rRange').onclick = rangeClick('radon');
    /* 내보내기(../js/export.js): 조작 카드 맨 아래 줄에 버튼 */
    if (g.CaveExport) {
      $('rangeTabs').insertAdjacentHTML('afterend', '<div class="crow xrow">' + g.CaveExport.buttonHtml('fold') + '</div>');
      $('rangeTabs').parentNode.addEventListener('click', function (e) { var b = e.target.closest('[data-export]'); if (b) openExport(b, 'main'); });
      /* 라돈 카드: 웹 라돈 탭처럼 기간 버튼 옆 내보내기(항목 기본값 = 라돈) */
      $('rX').innerHTML = g.CaveExport.buttonHtml('radon');
      $('rX').addEventListener('click', function (e) { var b = e.target.closest('[data-export]'); if (b) openExport(b, 'radon'); });
    } else $('rX').hidden = true;
    $('metricTabs').onclick = function (e) { var b = e.target.closest('[data-m]'); if (b) { S.metric = b.getAttribute('data-m'); render(); } };
    $('sensorSel').onchange = function (e) { S.sel = e.target.value; S.metric = defaultMetric(S.sel); render(); };
    /* 2026-12-11: 센서(지도 마커·센서 전체 목록)를 누르면 요약 단계 없이 바로 그 센서의 추이 그래프로(웹과 같은 동작).
     * 지도 위 CCTV 는 누를 수 없는 라벨이라 data-s 가 없습니다. */
    /* 접은 화면(약 344px)에서는 S4·S5 처럼 가까운 마커의 넓힌 눌림 영역(44px)이 서로 겹칩니다.
     * 손가락·마우스로 누르면 누른 점에서 가장 가까운 센서 마커를 고릅니다(겹친 영역에서 엉뚱한 센서가 골라지지 않게).
     * 키보드(Enter·Space, e.detail 0)는 포커스된 마커 그대로. */
    /* 2026-12-14: CCTV 라벨을 누르면 카메라 카드로 이동해 그 카메라 영상을 보여줌(센서 마커와 같은 방식) */
    $('markers').onkeydown = function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('mkc')) { e.preventDefault(); e.target.click(); } };
    $('markers').onclick = function (e) {
      var cl = e.target.closest('[data-c]'); if (cl) { goCam(cl.getAttribute('data-c')); return; }
      var b = e.target.closest('[data-s]'); if (!b) return;
      if (e.detail) {
        var best = b, bd = Infinity;
        Array.prototype.forEach.call($('markers').querySelectorAll('[data-s]'), function (x) {
          var r = x.getBoundingClientRect(), d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
          if (d < bd) { bd = d; best = x; }
        });
        b = best;
      }
      goTrend(b.getAttribute('data-s'));
    };
    $('devs').onclick = function (e) { var b = e.target.closest('[data-s]'); if (b) goTrend(b.getAttribute('data-s'), S.dl === 'co2' ? 'co2' : 'temp'); };
    /* 2026-12-11: 센서 목록을 온/습도·CO2 두 목록으로 분리(웹 상단 메뉴 분리와 같음) */
    $('devTabs').onclick = function (e) { var b = e.target.closest('[data-dl]'); if (b) { S.dl = b.getAttribute('data-dl'); render(); } };
    $('camChips').onclick = function (e) { var b = e.target.closest('[data-c]'); if (b) { S.cam = b.getAttribute('data-c'); render(); } };
    $('camView').onclick = function (e) { var bg = e.target.closest('[data-big]'); if (bg) { openBig(S.cam, bg); return; } var b = e.target.closest('[data-lg]'); if (b) openLogin(b); };
    $('camOut').onclick = cctvLogout;
    $('theme').onclick = function () {
      var cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark'); cache = {}; hoursKey = ''; render();
    };
    /* 그래프 짚기(툴팁): 주 추이·라돈 카드 두 그래프에 같은 동작을 붙입니다 */
    Object.keys(CH).forEach(function (key) {
      var host = $(CH[key].chart), hide = function () { hideTip(key); };
      var move = function (e) { scrub(e, key); };
      host.addEventListener('pointermove', move); host.addEventListener('pointerdown', move);
      host.addEventListener('pointerleave', hide); host.addEventListener('pointercancel', hide);
      host.addEventListener('pointerup', function (e) { if (e.pointerType !== 'mouse') setTimeout(hide, 1500); });
      var hold = null;
      host.addEventListener('pointerdown', function () { clearTimeout(hold); holding = key; });
      var rel = function () { clearTimeout(hold); hold = setTimeout(function () { if (holding === key) holding = null; render(); }, 1600); };
      host.addEventListener('pointerup', rel); host.addEventListener('pointercancel', rel);
    });
    /* 모바일은 스크롤할 때 주소창이 접히고 펴지면서 높이만 바뀐 resize 가 계속 옵니다. 가로폭이 바뀔 때만(회전·폴드 펼침) 다시 그립니다 */
    var rt, lastW = g.innerWidth;
    g.addEventListener('resize', function () { if (g.innerWidth === lastW) return; lastW = g.innerWidth; clearTimeout(rt); rt = setTimeout(function () { cache = {}; hoursKey = ''; render(); }, 120); });
  }

  /* ── 차트 ── */
  function autoStep(ms) {   // 직접 지정한 길이에 맞춰 점이 300개 안팎이 되도록
    for (var i = 0; i < AUTO_STEPS.length; i++) if (ms / AUTO_STEPS[i] <= 300) return AUTO_STEPS[i];
    return AUTO_STEPS[AUTO_STEPS.length - 1];
  }
  function rangeOf(range, now, cu) {
    var c = cu === undefined ? S.custom : cu;   // 세 번째 인자가 없으면 주 그래프의 직접 지정 기간
    if (range === 'custom' && c) {
      var span = c.to - c.from, st = autoStep(span);
      return { v: 'custom', ms: span, step: st, from: U.alignStep(c.from, st), to: c.to, hm: span <= D && U.ymd(c.from) === U.ymd(c.to), ymd: span > 330 * D };
    }
    var R = RANGES.filter(function (r) { return r.v === range; })[0] || RANGES[2];
    var to = Math.floor(now / 30000) * 30000;
    return { v: R.v, ms: R.ms, step: R.step, from: U.alignStep(to - R.ms, R.step), to: to, hm: R.ms <= D };
  }
  function stepLabel(ms) { return ms >= D ? ms / D + '일' : ms >= H ? ms / H + '시간' : ms / MIN + '분'; }
  function panelSvg(m, vals, N, times, W, Hh, R) {
    var M = META[m], ok = vals.filter(function (v) { return v !== null; });
    if (ok.length < 2) return null;
    var T = CFG.thresholds[m];
    var lo = Math.min.apply(null, ok), hi = Math.max.apply(null, ok);
    if (T && hi > T.warn * 0.8) hi = Math.max(hi, T.alert * 1.05);
    if (hi - lo < M.minSpan) { var mid = (hi + lo) / 2; lo = mid - M.minSpan / 2; hi = mid + M.minSpan / 2; }
    var pd = (hi - lo) * 0.08; lo -= pd; hi += pd;
    var tk = U.ticks(lo, hi, Hh < 200 ? 3 : 4); lo = tk.list[0]; hi = tk.list[tk.list.length - 1];
    var pL = 44, pR = 10, pT = 8, pB = 24;
    var X = function (i) { return pL + i / (N - 1) * (W - pL - pR); };
    var Y = function (v) { return pT + (hi - v) / (hi - lo) * (Hh - pT - pB); };
    var s = '<svg width="' + W + '" height="' + Hh + '" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="' + esc(M.label + ' 추이') + '">';
    tk.list.forEach(function (v) {
      s += '<line x1="' + pL + '" x2="' + (W - pR) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '" stroke="var(--line)"/><text x="' + (pL - 6) + '" y="' + (Y(v) + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + U.fmt(v, tk.step < 1 ? 1 : 0) + '</text>';
    });
    if (T) [['warn', 'var(--warn)'], ['alert', 'var(--alert)']].forEach(function (a) {
      var v = T[a[0]]; if (v >= lo && v <= hi) s += '<line x1="' + pL + '" x2="' + (W - pR) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '" stroke="' + a[1] + '" stroke-dasharray="4 4"/><text x="' + (W - pR - 2) + '" y="' + (Y(v) - 3).toFixed(1) + '" text-anchor="end" font-size="10" fill="' + a[1] + '">' + (a[0] === 'warn' ? '주의' : '경고') + ' ' + U.fmt(v, 0) + '</text>';
    });
    var d = '', area = '', pen = false, seg = -1, last = -1;
    var close = function (e) { if (seg >= 0 && e > seg) area += 'L' + X(e).toFixed(1) + ' ' + (Hh - pB) + ' L' + X(seg).toFixed(1) + ' ' + (Hh - pB) + ' Z '; };
    vals.forEach(function (v, i) {
      if (v === null) { if (pen) close(last); pen = false; seg = -1; return; }
      var p = X(i).toFixed(1) + ' ' + Y(v).toFixed(1);
      d += (pen ? 'L' : 'M') + p + ' '; area += (pen ? 'L' : 'M') + p + ' ';
      if (!pen) seg = i; pen = true; last = i;
    });
    if (pen) close(last);
    s += '<path d="' + area + '" fill="var(--primary)" opacity=".08"/><path d="' + d + '" fill="none" stroke="var(--primary)" stroke-width="2" stroke-linejoin="round"/>';
    var xl = Math.min(W < 420 ? 3 : 5, N);
    for (var k = 0; k < xl; k++) {
      var idx = Math.round(k * (N - 1) / (xl - 1)), t = times[idx];
      s += '<text x="' + X(idx).toFixed(1) + '" y="' + (Hh - 6) + '" text-anchor="' + (k === 0 ? 'start' : k === xl - 1 ? 'end' : 'middle') + '" font-size="11" fill="var(--muted)">' + (R.hm ? U.hm(t) : R.ymd ? U.ymd(t).slice(2) : U.md(t)) + '</text>';
    }
    if (last >= 0) s += '<circle cx="' + X(last).toFixed(1) + '" cy="' + Y(vals[last]).toFixed(1) + '" r="4" fill="var(--primary)"/>';
    s += '</svg>';
    return { html: s, X: X, Y: Y, pL: pL, pR: pR };
  }
  /* key: 'main'(센서·항목 선택 그래프) | 'radon'(라돈 카드). 요소 id 는 CH 표 */
  function drawChart(sel, now, key) {
    key = key || 'main';
    var C = CH[key], isR = key !== 'main';   // 라돈 카드의 그래프는 키 = 항목(radon·rtemp·rhum)
    var m = isR ? key : S.metric, M = META[m], host = $(C.host), statsEl = $(C.stats);
    var R = isR ? rangeOf(S.rr, now, S.rcustom) : rangeOf(S.range, now), n = Math.floor((R.to - R.from) / R.step) + 1;
    $(C.title).textContent = (key === 'main' ? sel.name + ' · ' : '') + lab(m, sel.id) + ' 추이';
    if (C.sub) $(C.sub).textContent = (R.v === 'custom' ? U.kdate(R.from) + ' ' + U.hm(R.from) + ' – ' + U.kdate(R.to) + ' ' + U.hm(R.to) : U.stamp(R.from) + ' – ' + U.stamp(R.to)) + ' · ' + stepLabel(R.step) + ' 간격';
    if (!hasM(sel.id, m)) {
      chartDatas[key] = null; hideTip(key);
      setHtml(host, '<div class="empty">' + lab(m, sel.id) + '은(는) ' + sel.name + '에서 측정하지 않거나 현재 서버·DB에 없는 항목입니다.<br>데이터 없음</div>');
      setHtml(statsEl, ''); return;
    }
    var W = Math.max(240, Math.floor($(C.chart).clientWidth || 320)), Hh = W < 420 ? 220 : 260;
    var gk = [sel.id, m, R.v].concat(R.v === 'custom' ? [R.from, R.to] : []).join('|');   // 직접 지정은 구간마다 따로(이전 구간 그래프가 섞이지 않게)
    var srs = store.series(gk, { sensorId: sel.id, metric: m, from: R.from, to: R.to, stepMs: R.step }, n);
    /* 새 데이터를 받는 중이거나 한 번 실패해도 화면의 그래프는 그대로 두고, 새 데이터가 오면 그때 바꿉니다(처음 한 번만 '불러오는 중') */
    if (srs && srs.error && store.lastGood[gk]) srs = store.lastGood[gk];
    if (!srs) { chartDatas[key] = null; setHtml(host, '<div class="empty">불러오는 중…</div>'); setHtml(statsEl, ''); return; }
    if (srs.error) { chartDatas[key] = null; setHtml(host, '<div class="empty">데이터를 불러오지 못했습니다. 잠시 후 다시 시도합니다.</div>'); setHtml(statsEl, ''); return; }
    var N = srs.n, times = [];
    for (var i = 0; i < N; i++) times.push(srs.from + i * srs.stepMs);
    var ps = panelSvg(m, srs.vals, N, times, W, Hh, R);
    if (!ps) { chartDatas[key] = null; setHtml(host, '<div class="empty">이 기간에 받은 기록이 없습니다.</div>'); setHtml(statsEl, ''); return; }
    if (holding === key && host.querySelector('svg')) return;
    if (setHtml(host, ps.html)) hideTip(key);
    chartDatas[key] = { n: N, times: times, vals: srs.vals, metric: m, W: W, ps: ps, tipHm: R.hm, tipYmd: R.ymd };
    var vals = srs.vals.filter(function (v) { return v !== null; });
    var cur = srs.vals[srs.vals.length - 1];
    var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
    setHtml(statsEl, [['현재', cur === null ? '수신 없음' : U.fmt(cur, M.dec)], ['평균', U.fmt(avg, M.dec)], ['최대', U.fmt(Math.max.apply(null, vals), M.dec)], ['최소', U.fmt(Math.min.apply(null, vals), M.dec)]]
      .map(function (a) { return '<div><span>' + a[0] + '</span><b class="num">' + a[1] + '</b></div>'; }).join(''));
  }
  /* key 가 없으면 두 그래프의 툴팁을 모두 숨깁니다 */
  function hideTip(key) {
    (key ? [key] : Object.keys(CH)).forEach(function (k) { var t = $(CH[k].tip), v = $(CH[k].vline); if (t) t.style.display = 'none'; if (v) v.style.display = 'none'; });
  }
  function scrub(e, key) {
    key = key || 'main';
    var cd = chartDatas[key]; if (!cd) return;
    var r = $(CH[key].host).getBoundingClientRect(), x = e.clientX - r.left, ps = cd.ps;
    var i = Math.round((x - ps.pL) / (cd.W - ps.pL - ps.pR) * (cd.n - 1));
    i = Math.max(0, Math.min(cd.n - 1, i));
    var v = cd.vals[i], tip = $(CH[key].tip), vl = $(CH[key].vline);
    if (v === null || v === undefined) { hideTip(key); return; }
    var px = ps.X(i), M = META[cd.metric];
    vl.style.display = 'block'; vl.style.left = px + 'px';
    tip.style.display = 'block'; tip.style.left = Math.max(50, Math.min(cd.W - 50, px)) + 'px'; tip.style.top = ps.Y(v) + 'px';
    tip.textContent = (cd.tipHm ? U.hm(cd.times[i]) : cd.tipYmd ? U.ymd(cd.times[i]) : U.stamp(cd.times[i])) + ' · ' + U.fmt(v, M.dec) + ' ' + M.unit;
  }

  /* ── 시간대별 출입 ── */
  function drawHours(now) {
    var host = $('hours'), HR0 = 8, HR1 = 19, d0 = U.startOfDay(now), curH = U.hour(now);
    var blank = entryPending() || !store.cameras.length;
    var pts = [];
    for (var h = HR0; h <= HR1; h++) {
      var a = d0 + h * H, iN = 0, oN = 0;
      if (!blank) store.events.forEach(function (e) { if (e.t >= a && e.t < a + H) { if (e.dir === 'in') iN++; else oN++; } });
      pts.push({ h: h, i: (blank || h > curH) ? null : iN, o: (blank || h > curH) ? null : oN });
    }
    $('hourLegend').innerHTML = '<span><i style="background:var(--ok);width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:4px"></i>입장</span><span><i style="background:var(--alert);width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:4px"></i>퇴장</span>';
    if (blank) {
      $('hourSum').textContent = '데이터 없음';
      setHtml(host, '<div class="empty">출입 데이터가 아직 연결되지 않았습니다(CCTV 연결 전).</div>'); $('hourNote').textContent = ''; return;
    }
    var bi = null; pts.forEach(function (x) { if (x.i !== null && (!bi || x.i > bi.i)) bi = x; });
    $('hourSum').textContent = bi && bi.i > 0 ? '입장은 ' + bi.h + '시(' + bi.i + '명)에 가장 많았습니다' : '오늘 출입 기록이 아직 없습니다';
    $('hourNote').textContent = '가로축 08~19시. ' + curH + '시는 ' + U.hm(now) + '까지 집계.';
    var W = Math.max(240, Math.floor(host.clientWidth || 320)), Hh = 190, pL = 32, pR = 10, pT = 8, pB = 24;
    var mx = Math.max(4, Math.max.apply(null, pts.map(function (x) { return Math.max(x.i || 0, x.o || 0); })));
    var tk = U.ticks(0, mx, 3), top = tk.list[tk.list.length - 1] || mx;
    var X = function (k) { return pL + k / (pts.length - 1) * (W - pL - pR); }, Y = function (v) { return pT + (top - v) / top * (Hh - pT - pB); };
    var s = '<svg width="' + W + '" height="' + Hh + '" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="시간대별 입장·퇴장">';
    tk.list.forEach(function (v) { s += '<line x1="' + pL + '" x2="' + (W - pR) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '" stroke="var(--line)"/><text x="' + (pL - 6) + '" y="' + (Y(v) + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + U.fmt(v, 0) + '</text>'; });
    pts.forEach(function (x, j) { if (j % (W < 420 ? 2 : 1)) return; s += '<text x="' + X(j).toFixed(1) + '" y="' + (Hh - 6) + '" text-anchor="middle" font-size="11" fill="var(--muted)">' + x.h + '시</text>'; });
    [['i', 'var(--ok)'], ['o', 'var(--alert)']].forEach(function (a) {
      var d = '', pen = false;
      pts.forEach(function (x, j) { if (x[a[0]] === null) { pen = false; return; } d += (pen ? 'L' : 'M') + X(j).toFixed(1) + ' ' + Y(x[a[0]]).toFixed(1) + ' '; pen = true; });
      if (d) s += '<path d="' + d + '" fill="none" stroke="' + a[1] + '" stroke-width="2" stroke-linejoin="round"/>';
      pts.forEach(function (x, j) { if (x[a[0]] !== null) s += '<circle cx="' + X(j).toFixed(1) + '" cy="' + Y(x[a[0]]).toFixed(1) + '" r="3.5" fill="' + (x.h === curH ? 'var(--card)' : a[1]) + '" stroke="' + a[1] + '" stroke-width="2"/>'; });
    });
    setHtml(host, s + '</svg>');
  }

  /* ── 카메라·출입 ── */
  function drawCam(now) {
    var cams = store.cameras, cam = cams.filter(function (c) { return c.id === S.cam; })[0] || cams[0] || null;
    if (cam) S.cam = cam.id;
    var on = cams.filter(function (c) { return c.online; }).length;
    $('camSub').textContent = cams.length ? cams.length + '대 · 연결 ' + on + '대' : '등록된 카메라 없음';
    /* 2026-12-14: 영상(hls)이 있는 카메라는 칩마다 정지 화면 썸네일. 로그인한 뒤에만, 서버가 60초 캐시한 그림(/cctv/thumb)을 1분마다 새로 받음(영상 연결은 열지 않음) */
    var cards = cams.some(function (c) { return !!(c.stream && c.stream.type === 'hls' && c.stream.url); });
    setHtml($('camChips'), cams.map(function (c) {
      var pend = camPending(c), th = cards ? camThumb(c) : '';
      var tw = cards ? '<span class="cthw"><span class="cthn">' + esc(camNoThumb(c, pend)) + '</span>' + (th ? '<img src="' + esc(th) + '" alt="" onerror="this.remove()">' : '') + '</span>' : '';
      return '<button type="button" class="chip' + (cards ? ' cc' : '') + (cam && c.id === cam.id ? ' sel' : '') + (c.online || pend ? '' : ' offc') + '" data-c="' + esc(c.id) + '">' + tw + '<span class="cn">' + esc(camName(c)) + ' ' +
        (pend ? '<span class="sub small">연결 전</span>' : '<span class="small" style="color:var(--' + (c.online ? 'ok' : 'off') + '-fg)">' + (c.online ? '연결' : '끊김') + '</span>') + '</span></button>';
    }).join(''));
    var view = $('camView'), html, hlsUrl = null;
    if (cam && cam.stream && cam.stream.auth && cctvA.li === null) cctvCheck();   // 영상 요청이 아니라 로그인 상태만 조회
    $('camOut').hidden = cctvA.li !== true;
    if (!cam) html = '<div class="cam off"><b>연결된 CCTV가 없습니다</b></div>';
    else if (camPending(cam)) html = '<div class="cam wait"><b>연결 전</b><span class="small">영상이 연결되면 여기에 표시됩니다</span></div>';
    else if (cam.online && cam.stream && cam.stream.type === 'hls' && cam.stream.url) {
      var hu = streamUrl(cam.stream.url);
      if (!hu) html = '<div class="cam off"><b>영상 주소가 설정되지 않았습니다</b></div>';
      else if (cam.stream.auth && cctvA.li === null) html = '<div class="cam wait"><b>확인 중</b></div>';
      else if (cam.stream.auth && !cctvA.li) html = '<div class="cam off"><svg class="lockic" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg><b>CCTV는 로그인 후 볼 수 있습니다</b><button type="button" class="btn pri" data-lg>로그인하고 CCTV 보기</button><p class="lgcontact">문제가 발생했을 시, 관리자에게 문의해 주세요.</p></div>';
      else { html = '<div class="cam"><video autoplay muted playsinline></video><span class="live"><i></i>LIVE</span>' + bigBtn() + '</div>'; hlsUrl = hu; }
    } else if (cam.online && cam.stream && (cam.stream.thumb || cam.stream.url)) {
      var u = asset(cam.stream.type === 'image' ? cam.stream.url + (cam.stream.url.indexOf('?') < 0 ? '?' : '&') + 't=' + Math.floor(now / (CFG.stream.snapshotRefreshMs || 1000)) : (cam.stream.url || cam.stream.thumb));
      html = '<div class="cam"><img alt="' + esc(camName(cam)) + ' 카메라 화면" src="' + esc(u) + '"><span class="live"><i></i>LIVE ' + U.hm(now) + '</span></div>';
    } else if (cam.online) html = '<div class="cam off"><b>영상 주소가 설정되지 않았습니다</b><span class="small">' + esc(camName(cam)) + '</span></div>';
    else html = '<div class="cam off"><b>카메라 연결 끊김</b><span class="small">' + esc(camName(cam)) + (cam.lastSeen ? ' · 마지막 수신 ' + U.hm(cam.lastSeen) : '') + '</span></div>';
    if (cam && cam.online && html.indexOf('<img') >= 0) {   // 같은 영상이면 이미지를 새로 부르지 않음(깜빡임 방지)
      var img = view.querySelector('img');
      if (img && view.getAttribute('data-cam') === cam.id) { var live = view.querySelector('.live'); if (live) live.lastChild.textContent = 'LIVE ' + U.hm(now); view.setAttribute('data-cam', cam.id); stopVideo(); return; }
    }
    view.setAttribute('data-cam', cam ? cam.id : ''); setHtml(view, html);
    if (hlsUrl) attachVideo(view.querySelector('video'), hlsUrl); else stopVideo();
  }
  function drawEntry(now) {
    var pend = entryPending(), acc = store.access(now), evs = store.events;
    $('accNote').textContent = pend ? '출입 데이터 연결 전' : (source.isMock ? '예시 데이터' : '');
    setHtml($('camStats'), [['오늘 입장', pend ? '—' : acc.inToday + '명'], ['오늘 퇴장', pend ? '—' : acc.outToday + '명'], ['현재 인원', pend ? '—' : Math.max(0, acc.now) + '명']]
      .map(function (a) { return '<div><span>' + a[0] + '</span><b class="num">' + a[1] + '</b></div>'; }).join(''));
    var rows = pend ? [] : evs.slice(-8).reverse();
    var nm = {}; store.cameras.forEach(function (c) { nm[c.id] = camName(c); });
    setHtml($('log'), rows.length ? rows.map(function (e) {
      return '<tr><td class="num">' + U.hms(e.t) + '</td><td>' + esc(nm[e.cam] || e.cam) + '</td><td class="num">ID ' + esc(e.id) + '</td><td>' + (e.dir === 'in' ? '<span style="color:var(--primary);font-weight:600">↑ 입장</span>' : '↓ 퇴장') + '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="empty">' + (pend ? '데이터 없음 (CCTV 연결 전)' : '출입 기록이 없습니다.') + '</td></tr>');
  }

  /* ── 전체 그리기 ── */
  function render() {
    var now = Date.now();
    if (!store) return;
    $('clock').textContent = U.ymd(now) + ' ' + U.hms(now); $('clock2').textContent = U.ymd(now) + ' ' + U.hms(now);
    if (!store.ready) { $('foot').textContent = '불러오는 중…'; return; }
    var list = sensors(now);
    if (store.error) { setHtml($('svgHost'), '<div class="empty">서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.</div>'); }
    if (!list.length) { return; }
    var sel = list.filter(function (s) { return s.id === S.sel; })[0];
    if (!sel) { sel = list[0]; S.sel = sel.id; }
    var cnt = function (k) { return list.filter(function (s) { return s.key === k; }).length; };
    var online = list.filter(function (s) { return s.key !== 'off'; });

    /* 상단 */
    var b = $('srcBadge');
    b.hidden = info.kind === 'rest'; /* 웹과 같이 실제 DB 일 때는 숨김, 예시 데이터일 때만 표시 */
    if (info.kind !== 'rest') { b.className = 'pill warn'; b.innerHTML = '<i class="dot"></i>예시 데이터'; b.title = info.note ? '예시 데이터 · ' + info.note : '브라우저 안에서 만든 예시 값'; }
    var dots = [['warn', '주의'], ['alert', '경고'], ['off', '수신 없음']].map(function (a) {
      var n = cnt(a[0]); return '<span class="st ' + a[0] + (n ? '' : ' zero') + '" title="' + a[1] + ' ' + n + '개" aria-label="' + a[1] + ' ' + n + '개"><i class="dot"></i><b>' + n + '</b></span>';
    }).join('');
    setHtml($('stCounts'), dots);
    var ob = $('onlineBadge');
    ob.className = 'pill ' + (online.length === list.length ? 'ok' : 'warn');
    ob.innerHTML = '<i class="dot"></i>' + online.length + ' / ' + list.length + '<span class="long"> 센서 연결</span>';
    $('siteSub').textContent = (store.site.subtitle || CFG.siteLabel) + (info.kind === 'rest' ? ' · 실제 DB 값' : (/예시/.test(store.site.subtitle || '') ? '' : ' · 예시 데이터') + (info.note ? ' · ' + info.note : ''));

    /* KPI (데스크톱 전체보기와 같은 3장) */
    var acc = store.access(now), pend = entryPending(), cams = store.cameras;
    var kpi = function (l, v, u, s) { return '<div class="card kpi"><div class="l">' + l + '</div><div class="v num">' + v + '<small>' + u + '</small></div><div class="s">' + s + '</div></div>'; };
    setHtml($('kpis'),
      kpi('동굴 내 인원', pend ? '—' : U.fmt(Math.max(0, acc.now), 0), pend ? '' : '명', pend ? '출입 연결 전' : '1시간 전보다 ' + U.signed(acc.now - acc.ago1h, 0, '명')) +
      kpi('센서 연결', online.length + ' / ' + list.length, '', '') +
      kpi('카메라 연결', cams.filter(function (c) { return c.online; }).length + ' / ' + cams.length, '', ''));

    /* 컨트롤 상태 */
    var ms = metricsOf(sel.id);
    S.metric = firstMetric(sel.id, S.metric);   // 2026-12-11: S4·S6 에서 CO2 로 고정되던 것 수정(센서별 기본 항목)
    var tabs = $('metricTabs'), sig = ms.join(',') + '|' + ms.map(function (k) { return lab(k, sel.id); }).join(',');
    if (tabs.getAttribute('data-sig') !== sig) {
      tabs.setAttribute('data-sig', sig);
      tabs.innerHTML = ms.map(function (k) { return '<button type="button" data-m="' + k + '">' + esc(lab(k, sel.id)) + '</button>'; }).join('');
    }
    Array.prototype.forEach.call(tabs.children, function (x) { x.classList.toggle('on', x.getAttribute('data-m') === S.metric); });
    syncRange($('rangeTabs'), S.range, S.custom);
    var se = $('sensorSel');
    if (se.options.length !== list.length) se.innerHTML = list.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>'; }).join('');
    if (se.value !== sel.id) se.value = sel.id;

    /* 지도 */
    setHtml($('legend'), ['ok', 'warn', 'alert', 'off'].map(function (k) { return pill(k, LOOK[k].label + ' ' + cnt(k)); }).join(''));
    /* 2026-12-11 지도 개정(웹 dash.js 와 같음): 센서 색 = 종류(대기 빨강·수질 파랑), 상태 = 오른쪽 위 작은 점.
     * CCTV 는 센서와 연결하지 않은, 누를 수 없는 라벨(span, data 속성 없음)로 따로 그립니다. */
    setHtml($('markers'), list.map(function (s) {
      return '<button type="button" class="mk ks ' + s.kind + ' ' + s.key + (s.id === sel.id ? ' sel' : '') + '" style="left:' + s.x + '%;top:' + s.y + '%" data-s="' + esc(s.id) + '" title="' + esc(s.name) + ' · ' + LOOK[s.key].label + '" aria-label="' + esc(s.name) + ' (' + (s.kind === 'water' ? '수질 환경' : '대기 환경') + '), ' + LOOK[s.key].label + ', 추이 보기">' + esc(s.label) + '</button>';
    }).join('') + cams.map(function (c) {
      return '<span class="mk mkc mkfix ' + (camPending(c) ? '' : (c.online ? 'ok' : 'off')) + '" role="button" tabindex="0" data-c="' + esc(c.id) + '" aria-label="' + esc(c.short || c.name) + ' 카메라 영상 보기" style="left:' + c.x + '%;top:' + c.y + '%' + camOffStyle(c) + '">' + esc(c.short || c.name) + '</span>';
    }).join(''));

    drawChart(sel, now, 'main');
    drawRadon(list, now);
    /* 2026-12-11 피드백: 라돈 카드는 라돈이 있는 센서(S6)를 골랐을 때만 보입니다(다른 센서를 골랐는데 S6 라돈이 계속 떠 있던 것 수정) */
    document.querySelector('[data-card="radon"]').hidden = !hasM(sel.id, 'radon');

    /* 센서 값: 그 센서가 가진 항목만(대기 = 온도·습도·CO2, S4 = 수위·전기전도도, S6 = 라돈) */
    $('meterTitle').textContent = '주요 센서 상태 · ' + sel.name;
    $('meterSub').innerHTML = sel.key === 'off' ? '수신 없음' + (sel.ts ? ' · 마지막 수신 ' + U.hm(sel.ts) : '') : pill(sel.key) + ' <span class="sub">' + U.hms(sel.ts) + ' 수신</span>';
    setHtml($('meters'), ms.map(function (m) {
      var M = META[m], v = sel[m], has = hasM(sel.id, m), lv = (sel.lv && sel.key !== 'off' && sel.lv[m]) || 'ok';
      if (!has) return '<div class="meter"><div class="row"><span>' + lab(m, sel.id) + '</span><b class="nd">데이터 없음</b></div><div class="bar nodata"></div><div class="scale"><span>이 센서·현재 DB에 항목 없음</span><span></span></div></div>';
      var pct = v === null ? 0 : Math.max(0, Math.min(100, v / M.max * 100));
      return '<div class="meter"><div class="row"><span>' + lab(m, sel.id) + '</span><b class="num">' + U.fmt(v, M.dec) + ' <small class="sub" style="font-weight:400;font-size:11px">' + M.unit + '</small></b></div>' +
        '<div class="bar"><i class="' + (lv === 'ok' ? '' : lv) + '" style="width:' + pct.toFixed(1) + '%"></i></div>' +
        '<div class="scale"><span>0</span><span>' + U.fmt(M.max, 0) + M.unit + '</span></div></div>';
    }).join(''));

    /* 센서 목록: 온/습도 탭은 온도·습도(S6은 라돈센서 온습도 포함)만, CO2 탭은 CO2만. 그 항목을 가진 센서만 나열 */
    var DL = { th: ['temp', 'hum', 'rtemp', 'rhum'], co2: ['co2'] }[S.dl] || ['co2'];
    Array.prototype.forEach.call($('devTabs').children, function (x) { x.classList.toggle('on', x.getAttribute('data-dl') === S.dl); });
    var dRows = list.filter(function (s) { return DL.some(function (m) { return hasM(s.id, m); }); });
    if (S.dl === 'co2') dRows = dRows.slice().sort(function (a, b) { var f = function (s) { return LOOK[s.key === 'off' ? 'off' : (s.lv.co2 || 'ok')].rank; }; return f(a) - f(b); });
    setHtml($('devs'), dRows.map(function (s) {
      var ms = DL.filter(function (m) { return hasM(s.id, m); });
      var vals = s.key === 'off' ? '수신 없음' + (s.ts ? ' · ' + U.hm(s.ts) : '') :
        (ms.filter(function (m) { return s[m] !== null && s[m] !== undefined; }).map(function (m) {
          /* 같은 단위가 둘인 항목(라돈 센서 자체 온도·습도 등)은 라벨을 붙여 구분 */
          var L2 = lab(m, s.id), dup = /\(/.test(L2) ? L2 + ' ' : '';
          return '<span>' + dup + U.fmt(s[m], META[m].dec) + (/^[a-zA-Z]/.test(META[m].unit) ? ' ' : '') + META[m].unit + '</span>';
        }).join(' · ') || '—');
      var k = s.key === 'off' ? 'off' : (S.dl === 'co2' ? (s.lv.co2 || 'ok') : 'ok');   // 온/습도는 임계값이 없어 수신 여부만
      return '<button type="button" class="dev' + (s.id === sel.id ? ' sel' : '') + '" data-s="' + esc(s.id) + '"><b>' + esc(s.name) + '</b><span class="vals num">' + vals + '</span>' + pill(k) + '</button>';
    }).join(''));

    drawCam(now); drawEntry(now); drawHours(now);

    var last = store.lastRx;
    $('foot').innerHTML = (info.kind === 'rest' ? '데이터: 같은 서버 /api (실제 DB) · ' : '데이터: 예시 · ') + '마지막 수신 ' + (last ? U.hms(last) : '—') + ' · 자세 ' + postureText();
  }
  /* 지도의 CCTV 라벨을 누르면 그 카메라를 고르고 카메라 카드(영상)로 이동 */
  function goCam(id) {
    S.cam = id; render();
    var card = document.querySelector('[data-card="cam"]'); if (!card) return;
    var calm = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (matchMedia('(min-width:600px),(min-width:540px) and (min-aspect-ratio:2/3)').matches) { card.scrollIntoView({ block: 'start', behavior: calm }); return; }   // 펼친 화면: 오른쪽 단이 스크롤
    var ctrl = document.querySelector('[data-card="ctrl"]'), top = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hdr')) || 0) + 8;
    if (ctrl && getComputedStyle(ctrl).position === 'sticky') top += ctrl.offsetHeight + 8;   // 접은 화면: 고정된 조작 카드에 카메라 칩이 가려지지 않게
    window.scrollTo({ top: Math.max(0, card.getBoundingClientRect().top + window.pageYOffset - top), behavior: calm });
  }
  /* 센서를 고르고 바로 추이 그래프 카드로 이동(접은 화면은 페이지, 펼친 화면은 왼쪽 단이 스크롤) */
  function goTrend(id, metric) {
    if (metric && hasM(id, metric)) S.metric = metric;   // 센서 목록 탭(온/습도·CO2)에서 눌렀으면 그 항목으로
    else if (S.sel !== id) S.metric = defaultMetric(id);
    S.sel = id;
    render();
    var card = document.querySelector('[data-card="chart"]');
    if (!card) return;
    var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    /* 좌우 분할(펼친 화면)에서는 지도 카드가 맨 위에 보이도록 스크롤: 선택한 센서의 지도 표시와 추이 그래프가 함께 보임.
     * 접은 화면(한 단)은 기존처럼 추이 카드로 이동 */
    var split = matchMedia('(min-width:600px),(min-width:540px) and (min-aspect-ratio:2/3)').matches;
    var tgt = split ? (document.querySelector('[data-card="map"]') || card) : card;
    tgt.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });   // 화면 읽기 프로그램도 추이 카드로 따라가게
  }
  /* 기간 버튼 줄의 선택 상태와 '기간 설정' 글자(직접 지정한 기간 표시) */
  function syncRange(el, range, custom) {
    Array.prototype.forEach.call(el.children, function (x) {
      var v = x.getAttribute('data-r'), t;
      x.classList.toggle('on', v === range);
      if (v === 'custom') { t = range === 'custom' && custom ? U.stamp(custom.from) + ' – ' + U.stamp(custom.to) : '기간 설정'; if (x.textContent !== t) x.textContent = t; }
    });
  }

  /* ── 라돈 카드: 웹 라돈 탭과 같은 내용(현재값 + 수신 상태·수신 간격 + 기간 + 내보내기).
   * 그래프는 라돈·온도(라돈센서)·습도(라돈센서) 세 개를 위아래로(웹은 한 그래프에 겹침). 라돈은 S6 에만 있습니다 ── */
  var RMS = ['radon', 'rtemp', 'rhum'];
  function rangeText(R) { return (R.v === 'custom' ? U.kdate(R.from) + ' ' + U.hm(R.from) + ' – ' + U.kdate(R.to) + ' ' + U.hm(R.to) : U.stamp(R.from) + ' – ' + U.stamp(R.to)) + ' · ' + stepLabel(R.step) + ' 간격'; }
  function drawRadon(list, now) {
    var s = list.filter(function (x) { return x.has_radon; })[0];
    $('rBody').hidden = !s; $('rEmpty').hidden = !!s;
    syncRange($('rRange'), S.rr, S.rcustom);
    if (!s) { setHtml($('rKpis'), ''); RMS.forEach(function (k) { chartDatas[k] = null; }); $('rTitle').textContent = '라돈'; return; }
    var rms = RMS.filter(function (m) { return hasM(s.id, m); }), th = CFG.thresholds.radon || {};
    var rx = s.key === 'off' ? (s.ts ? U.hm(s.ts) + ' 이후 수신 없음' : '수신 기록 없음') : U.hms(s.ts) + ' 수신';
    var lv = s.key === 'off' ? null : s.lv.radon, rc = store.reception(s.id, now), iv = rxIntervalMin(s.id, 'radon', now);
    $('rTitle').textContent = '라돈 · ' + s.name;
    setHtml($('rKpis'), rms.map(function (m) {
      var M = META[m];
      return '<div class="kpi rk"><div class="l">' + esc(lab(m, s.id)) + '</div><div class="v num">' + U.fmt(s[m], M.dec) + '<small>' + M.unit + '</small></div><div class="s">' + (m === 'radon' && lv && lv !== 'ok' ? pill(lv) + ' ' : '') + rx + '</div></div>';
    }).join('') +
      '<div class="kpi rk rxkpi"><div class="rxmain"><div class="l">' + esc(s.name) + ' 수신 상태</div><div class="v">' + (rc.ok ? '수신 중' : '수신 없음') + '</div><div class="s">' + (rc.ts ? '마지막 수신 ' + U.hms(rc.ts) : '수신 기록 없음') + '</div></div>' +
      '<div class="rxside"><div class="l">수신 간격</div><div class="v num">' + (iv === null ? '—' : fmtMin(iv)) + '<small>분</small></div></div></div>');
    RMS.forEach(function (m) {
      var blk = $(CH[m].chart).parentNode, on = rms.indexOf(m) >= 0;
      blk.hidden = !on;
      if (on) drawChart(s, now, m); else chartDatas[m] = null;
    });
    var info = s.name + ' 구역 · ' + rms.map(function (m) { return lab(m, s.id) + ' ' + META[m].unit; }).join(', ') + (th.warn ? ' · 라돈 주의 ' + th.warn + ' / 경고 ' + th.alert + ' ' + META.radon.unit : '');
    $('rSub').textContent = rangeText(rangeOf(S.rr, now, S.rcustom)) + ' · ' + info;
  }
  /* 수신 간격(분): 웹 dash.js rxIntervalMin 과 같은 계산. /history 를 1분 격자로 최근 24시간 받아 값이 있는 구간 간격의 중앙값 */
  function rxIntervalMin(sensorId, metric, now) {
    var step = MIN, to = Math.floor(now / (5 * MIN)) * (5 * MIN);
    var from = U.alignStep(to - D, step);
    var n = Math.floor((to - from) / step) + 1;
    var sr = store.series('rxint|' + sensorId + '|' + metric, { sensorId: sensorId, metric: metric, from: from, to: to, stepMs: step }, n);
    if (!sr || sr.error || !sr.vals) return null;
    var idx = [];
    for (var i = 0; i < sr.n; i++) if (sr.vals[i] !== null && sr.vals[i] !== undefined) idx.push(i);
    if (idx.length < 2) return null;
    var gaps = [];
    for (var j = 1; j < idx.length; j++) gaps.push((idx[j] - idx[j - 1]) * sr.stepMs / MIN);
    gaps.sort(function (a, b) { return a - b; });
    var mid = Math.floor(gaps.length / 2);
    return gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
  }
  function fmtMin(v) { var r = Math.round(v * 10) / 10; return Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : r.toFixed(1); }

  /* ── 기간 설정 시트 ──
   * 시작일·종료일을 휴대폰 기본 날짜 선택기(date)로 고릅니다. 시각은 입력하지 않고, 시작일 00:00:00 ~ 종료일 23:59:59 를 기기 시간대가 아닌 한국 시간으로 적용합니다.
   * 길이 제한 없음, 끝이 미래면 현재까지로 자릅니다. 간격은 길이에 맞춰 자동(데스크톱 기간 설정과 같은 규칙). */
  var PS = null;
  function dtMs(v, end) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || ''); return m ? (end ? U.make(+m[1], +m[2], +m[3] + 1) - 1000 : U.make(+m[1], +m[2], +m[3])) : null; }
  /* 2026-12-17: 시작·종료 날짜는 브라우저 기본 날짜 칸 대신 연/월/일 <select> 세 개로 고름(입력 없음, 브라우저·언어와 상관없이 연/월/일 순서).
     값은 숨은 input(#psFrom/#psTo, YYYY-MM-DD)에 그대로 두어 기간 검사·적용 동작은 이전과 같음. 고를 수 있는 날: 첫 데이터(2025-02-01) ~ 오늘 */
  function psDays() {
    var first = U.parts(DATA_START), last = U.parts(Date.now()), out = [];
    for (var y = first.y; y <= last.y; y++) out.push(y);
    return { first: first, last: last, years: out };
  }
  function psDim(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function psRange(id, y, m) {
    var L = psDays(), m1 = 1, m2 = 12, d1 = 1, d2;
    if (y === L.first.y) m1 = L.first.mo;
    if (y === L.last.y) m2 = L.last.mo;
    m = Math.max(m1, Math.min(m2, m));
    d2 = psDim(y, m);
    if (y === L.first.y && m === L.first.mo) d1 = L.first.d;
    if (y === L.last.y && m === L.last.mo) d2 = Math.min(d2, L.last.d);
    return { y1: L.first.y, y2: L.last.y, years: L.years, m1: m1, m2: m2, d1: d1, d2: d2, m: m };
  }
  function psOpts(sel, a, b, cur) {
    var key = a + '-' + b, h = '';
    if (sel.getAttribute('data-opts') !== key) {
      for (var v = a; v <= b; v++) h += '<option value="' + v + '">' + v + '</option>';
      sel.innerHTML = h; sel.setAttribute('data-opts', key);
    }
    sel.value = String(cur);
  }
  function psSels(id) { var o = {}; PS.el.querySelectorAll('select.pssel[data-ps="' + id + '"]').forEach(function (x) { o[x.getAttribute('data-part')] = x; }); return o; }
  function psSelFill(inp) {
    var s = psSels(inp.id), m = /^(\d{4})-(\d{2})-(\d{2})/.exec(inp.value || ''), L = psDays();
    var y = m ? +m[1] : L.last.y, mo = m ? +m[2] : L.last.mo, d = m ? +m[3] : L.last.d;
    y = Math.max(L.first.y, Math.min(L.last.y, y));
    var r = psRange(inp.id, y, mo); mo = r.m; d = Math.max(r.d1, Math.min(r.d2, d));
    psOpts(s.y, r.y1, r.y2, y); psOpts(s.m, r.m1, r.m2, mo); psOpts(s.d, r.d1, r.d2, d);
    inp.value = y + '-' + U.pad(mo) + '-' + U.pad(d);
  }
  function psSelChange(t) {
    var id = t.getAttribute('data-ps'), inp = PS.el.querySelector('#' + id), s = psSels(id);
    var y = +s.y.value, mo = +s.m.value, d = +s.d.value, r = psRange(id, y, mo);
    mo = r.m; d = Math.max(r.d1, Math.min(r.d2, d));
    psOpts(s.m, r.m1, r.m2, mo); psOpts(s.d, r.d1, r.d2, d);
    inp.value = y + '-' + U.pad(mo) + '-' + U.pad(d);
  }
  function periodCheck() {
    var now = Date.now(), f = dtMs(PS.el.querySelector('#psFrom').value), tRaw = dtMs(PS.el.querySelector('#psTo').value, true), err = '';
    var t = tRaw === null ? null : Math.min(tRaw, now);
    if (f === null || tRaw === null) err = '시작과 종료를 모두 골라 주세요.';
    else if (f >= now) err = '시작은 현재보다 이전이어야 합니다.';
    else if (tRaw <= f) err = '종료는 시작보다 늦어야 합니다.';
    else if (t - f < MIN_SPAN) err = '최소 5분 이상 골라 주세요.';
    return { f: f, t: t, tRaw: tRaw, err: err };
  }
  function periodPaint() {
    var ck = periodCheck(), m = PS.el.querySelector('#psMsg'), txt = ck.err;
    if (!ck.err) {
      var span = ck.t - ck.f, dd = Math.floor(span / D), hh = Math.floor(span % D / H), mm = Math.round(span % H / MIN);
      txt = U.kdate(ck.f) + ' ~ ' + U.kdate(ck.t) + ' · 길이 ' + ((dd ? dd + '일 ' : '') + (hh ? hh + '시간 ' : '') + (mm ? mm + '분' : '')).trim() + ' · 간격 ' + stepLabel(autoStep(span)) + (ck.tRaw > ck.t ? ' · 종료는 현재까지 적용' : '');
    }
    m.textContent = txt; m.className = 'psmsg' + (ck.err ? ' bad' : '');
    PS.el.querySelector('[data-papply]').disabled = !!ck.err;
  }
  function openPeriod(anchor, key) {
    closePeriod();
    var isR = key === 'radon', rg = isR ? S.rr : S.range, cu = isR ? S.rcustom : S.custom;   // key: 'main' | 'radon'
    var now = Date.now(), c = rg === 'custom' && cu ? cu : { from: now - D, to: now };
    var el = document.createElement('div');
    el.className = 'psheet-mask';
    el.innerHTML = '<div class="psheet" role="dialog" aria-modal="true" aria-labelledby="psT"><div class="pshd"><h3 id="psT">기간 설정</h3><button type="button" class="btn icon" data-pclose aria-label="닫기">✕</button></div>' +
      '<p class="pshint">시작일과 종료일만 고르세요(한국 시간, 시작일 00:00 ~ 종료일 23:59). 기간 길이 제한은 없으며(2025년 2월~), 그래프 간격은 길이에 맞춰 자동입니다.</p>' +
      '<div class="tabs psq" role="group" aria-label="빠른 선택"><button type="button" data-pq="today">오늘</button><button type="button" data-pq="yday">어제</button><button type="button" data-pq="7d">최근 7일</button><button type="button" data-pq="30d">최근 30일</button><button type="button" data-pq="90d">최근 90일</button><button type="button" data-pq="all">전체</button></div>' +
      '<div class="psf"><span>시작</span><span class="psd" role="group" aria-label="시작 날짜"><input type="hidden" id="psFrom">' +
        '<select class="pssel" data-ps="psFrom" data-part="y" aria-label="시작 연도"></select><span class="psu">년</span>' +
        '<select class="pssel" data-ps="psFrom" data-part="m" aria-label="시작 월"></select><span class="psu">월</span>' +
        '<select class="pssel" data-ps="psFrom" data-part="d" aria-label="시작 일"></select><span class="psu">일</span></span></div>' +
      '<div class="psf"><span>종료</span><span class="psd" role="group" aria-label="종료 날짜"><input type="hidden" id="psTo">' +
        '<select class="pssel" data-ps="psTo" data-part="y" aria-label="종료 연도"></select><span class="psu">년</span>' +
        '<select class="pssel" data-ps="psTo" data-part="m" aria-label="종료 월"></select><span class="psu">월</span>' +
        '<select class="pssel" data-ps="psTo" data-part="d" aria-label="종료 일"></select><span class="psu">일</span></span></div>' +
      '<div class="psmsg" id="psMsg" role="status" aria-live="polite"></div>' +
      '<div class="psft"><button type="button" class="btn" data-pclose>취소</button><button type="button" class="btn pri" data-papply>적용</button></div></div>';
    document.body.appendChild(el);
    PS = { el: el, anchor: anchor, key: isR ? 'radon' : 'main' };
    var fi = el.querySelector('#psFrom'), ti = el.querySelector('#psTo');
    fi.value = U.ymd(c.from); ti.value = U.ymd(c.to);
    psSelFill(fi); psSelFill(ti);
    el.addEventListener('input', periodPaint);
    el.addEventListener('change', function (e) {
      var t = e.target;
      if (t.classList && t.classList.contains('pssel')) psSelChange(t);
      periodPaint();
    });
    el.addEventListener('click', function (e) {
      if (e.target === el || e.target.closest('[data-pclose]')) { closePeriod(true); return; }
      var q = e.target.closest('[data-pq]');
      if (q) {
        var n = Date.now(), d0 = U.startOfDay(n), k = q.getAttribute('data-pq'), f = k === 'today' ? d0 : k === 'yday' ? U.dayShift(d0, -1) : k === 'all' ? DATA_START : U.dayShift(d0, 1 - { '7d': 7, '30d': 30, '90d': 90 }[k]);
        fi.value = U.ymd(f); ti.value = U.ymd(k === 'yday' ? f : n);
        psSelFill(fi); psSelFill(ti);
        periodPaint(); return;
      }
      if (e.target.closest('[data-papply]')) {
        var ck = periodCheck(); if (ck.err) return;
        if (PS.key === 'radon') { S.rr = 'custom'; S.rcustom = { from: ck.f, to: ck.t }; }
        else { S.range = 'custom'; S.custom = { from: ck.f, to: ck.t }; }
        var isMain = PS.key === 'main';
        closePeriod(true); render();
        /* 펼친 화면(좌우 분할)은 추이 그래프가 왼쪽 단 지도 아래에 있어 적용해도 화면 밖일 수 있음 → 그래프가 보이게 왼쪽 단만 스크롤(접은 화면은 그대로) */
        if (isMain && matchMedia('(min-width:600px),(min-width:540px) and (min-aspect-ratio:2/3)').matches) {
          var showChart = function () { var cc = document.querySelector('[data-card="chart"]'); if (cc) cc.scrollIntoView({ block: 'nearest', behavior: 'auto' }); };   // 부드러운 이동은 다시 그리는 중 끊겨서 즉시 이동
          setTimeout(showChart, 60); setTimeout(showChart, 1500);   // 그래프 데이터가 도착해 카드가 커진 뒤 한 번 더
        }
      }
    });
    el.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePeriod(true); });
    periodPaint();
    fi.focus({ preventScroll: true });
  }
  function closePeriod(restore) {
    if (!PS) return;
    var a = PS.anchor;
    if (PS.el.parentNode) PS.el.parentNode.removeChild(PS.el);
    PS = null;
    if (restore && a && document.body.contains(a)) a.focus();
  }
  /* 내보내기: 지금 그래프의 기간·센서로 대화상자를 엽니다(항목 기본값은 그 센서의 모든 항목) */
  /* key 'radon': 라돈 카드의 기간·S6·라돈·라돈센서 온도·습도로 엽니다(웹 라돈 탭과 같음) */
  function openExport(anchor, key) {
    var isR = key === 'radon', cu = isR ? S.rcustom : S.custom;
    var now = Date.now(), R = rangeOf(isR ? S.rr : S.range, now, cu), list = sensors(now);
    var per = R.v === 'custom' ? { from: cu.from, to: cu.to } : { from: R.to - R.ms, to: R.to };
    var rs = list.filter(function (x) { return x.has_radon; })[0];
    g.CaveExport.open({ from: per.from, to: per.to, sel: (isR && rs ? rs.id : S.sel) || list[0].id, metrics: isR ? ['radon', 'rtemp', 'rhum'] : null, meta: META, source: source, cfg: CFG, anchor: anchor,
      sensors: list.map(function (x) { return { id: x.id, name: x.name, ms: metricsOf(x.id) }; }) });
  }

  /* ── CCTV 로그인·영상 (공용 계정, 중계 /cctv) ── */
  /* li = null(확인 전) / true / false. 중계 기본주소: CFG.cctvBase > rest base 의 끝 /api 를 /cctv 로 바꾼 값(mock 이면 null) */
  var cctvA = { li: null, busy: false }, hls = null, videoKey = null, videoEl = null, LG = null, BIG = null;
  function cctvBase() {
    if (CFG.cctvBase) return String(CFG.cctvBase).replace(/\/$/, '');
    if (!source || source.isMock) return null;
    var b = String((CFG.source.rest && CFG.source.rest.base) || '/api').replace(/\/$/, '');
    return /\/api$/.test(b) ? b.replace(/\/api$/, '/cctv') : null;
  }
  function streamUrl(u) { if (/^(https?:)?\/\//.test(u) || u.charAt(0) === '/') return u; var b = cctvBase(); return b ? b + '/' + u : null; }
  /* 2026-12-16: 탭을 닫았다 다시 들어오면 재로그인 + 로그인 2시간 뒤 자동 로그아웃.
     sessionStorage 표식은 이 탭에서 로그인했을 때만 있음(탭을 닫으면 사라짐). 서버는 세션 쿠키 + 2시간 만료 */
  var cctvTimer = null;
  function cctvMark(on) { try { if (on) sessionStorage.setItem('caveCctv', '1'); else sessionStorage.removeItem('caveCctv'); } catch (e) {} }
  function cctvArm(sec) {
    clearTimeout(cctvTimer); cctvMark(true);
    if (sec > 0) cctvTimer = setTimeout(function () { cctvLogout(); }, Math.min(sec, 2147483) * 1000);
  }
  function cctvCheck() {
    var b = cctvBase(); if (!b || cctvA.busy) return;
    cctvA.busy = true;
    fetch(b + '/status', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (d) {
        var on = !!(d && d.loggedIn), mark = false; try { mark = !!sessionStorage.getItem('caveCctv'); } catch (e) { mark = true; }
        if (on && !mark) { fetch(b + '/logout', { method: 'POST', credentials: 'same-origin' }).catch(function () {}); on = false; }   // 이전 탭에서 한 로그인은 이어받지 않음
        cctvA.li = on; if (on) cctvArm(d.expiresIn); else { clearTimeout(cctvTimer); cctvMark(false); }
      }).catch(function () { cctvA.li = false; })
      .then(function () { cctvA.busy = false; render(); });
  }
  function cctvLogout() {
    clearTimeout(cctvTimer); cctvMark(false); var b = cctvBase(); cctvA.li = false; stopVideo(); render();
    if (b) fetch(b + '/logout', { method: 'POST', credentials: 'same-origin' }).catch(function () {});
  }
  function stopVideo() {   // 카메라 접속이 끊기도록 재생을 멈춤(video 요소는 그대로 둡니다: camView 캐시와 맞추기 위해)
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    var v = videoEl; videoKey = null; videoEl = null;
    if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  }
  function loadHls(cb) {   // 같은 서버의 js/vendor 를 먼저, 실패하면 CDN
    if (g.Hls) return cb();
    var srcs = ['../js/vendor/hls.min.js', 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js'], i = 0;
    (function next() {
      if (i >= srcs.length) return;
      var sc = document.createElement('script'); sc.src = srcs[i++]; sc.onload = cb;
      sc.onerror = function () { sc.parentNode.removeChild(sc); next(); }; document.head.appendChild(sc);
    })();
  }
  /* 2026-12-14: hls.js(MSE)를 먼저 쓰고, MSE 가 없는 브라우저만 기본 HLS 재생기로. 못 틀면(H.265 미지원 등) 이유를 영상 위에 알림 */
  function camNote(el, text) {
    var box = el && el.parentNode; if (!box) return;
    var n = box.querySelector('.camnote');
    if (!text) { if (n) box.removeChild(n); return; }
    if (!n) { n = document.createElement('div'); n.className = 'camnote'; n.setAttribute('role', 'alert'); box.appendChild(n); }
    n.textContent = text;
  }
  function hlsErrText(d) {
    var t = String((d && d.details) || '');
    if (/Codec|codec|fragParsing|bufferAppend/.test(t)) return '이 브라우저는 이 카메라의 영상 형식(H.265)을 재생하지 못합니다. Safari, 또는 최신 Chrome·Edge(기기 하드웨어 디코딩)에서 열어 주세요.';
    return '영상을 불러오지 못했습니다. 카메라 전원과 네트워크를 확인한 뒤 다시 열어 주세요.';
  }
  function lockedOut() { cctvA.li = false; stopVideo(); render(); }
  function playHls(el, url, hold, onLost, setInst) {   // hold(): 이 재생이 아직 유효한가 · setInst(h): 만든 hls 인스턴스를 넘겨 나중에 destroy
    camNote(el, null);
    var nat = !!el.canPlayType('application/vnd.apple.mpegurl');
    loadHls(function () {
      if (!hold()) return;
      if (g.Hls && g.Hls.isSupported()) {
        var inst = new g.Hls({ lowLatencyMode: true }); setInst(inst);
        inst.on(g.Hls.Events.ERROR, function (ev, d) {
          if (!hold()) return;
          if (d && d.response && d.response.code === 401) { onLost(); return; }   // 로그인 만료 → 잠금 화면
          if (d && d.fatal) camNote(el, hlsErrText(d));
        });
        inst.loadSource(url); inst.attachMedia(el); el.play().catch(function () {});
      } else if (nat) { el.onerror = function () { cctvCheck(); camNote(el, '영상을 불러오지 못했습니다. 로그인 상태와 영상 형식(H.265) 지원을 확인해 주세요.'); }; el.src = url; el.play().catch(function () {}); }
      else camNote(el, '이 브라우저는 실시간 영상(HLS)을 지원하지 않습니다.');
    });
  }
  function attachVideo(el, url) {
    if (!el || BIG || (videoKey === url && videoEl === el)) return;   // 크게 보기가 열려 있는 동안은 아래 영상을 다시 붙이지 않음(연결 하나만)
    stopVideo(); videoKey = url; videoEl = el;
    playHls(el, url, function () { return videoEl === el; }, lockedOut, function (h) { hls = h; });
  }
  /* 크게 보기 버튼: 영상 오른쪽 아래, 어두운 둥근 네모 + 흰색 양방향 대각선 화살표(↗↙) */
  function bigBtn(id) {
    return '<button type="button" class="cmax" data-big="' + esc(id || '') + '" aria-label="크게 보기" title="크게 보기">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg></button>';
  }
  /* 크게 보기 팝업: 아래 카메라 영상은 멈추고 팝업이 연결 하나만 씁니다. 닫으면(✕·바깥 눌러서·Esc) 팝업 영상을 멈추고 아래 영상이 다시 붙습니다. */
  function bigKey(e) { if (e.key === 'Escape' && BIG) { e.preventDefault(); closeBig(true); } }
  function openBig(id, opener) {
    closeBig();
    var cam = store.cameras.filter(function (c) { return c.id === id; })[0];
    if (!cam || !cam.stream || !cam.stream.url || cctvA.li !== true) return;
    var url = streamUrl(cam.stream.url); if (!url) return;
    stopVideo();
    var el = document.createElement('div'); el.className = 'bigmask';
    el.innerHTML = '<div class="bigbox" role="dialog" aria-modal="true" aria-label="' + esc(camName(cam)) + ' 영상"><div class="bighd"><b>' + esc(camName(cam)) + '</b>' +
      '<button type="button" class="btn icon" data-bclose aria-label="닫기">✕</button></div><div class="cam"><video autoplay muted playsinline></video><span class="live"><i></i>LIVE</span></div></div>';
    document.body.appendChild(el);
    var v = el.querySelector('video'); BIG = { el: el, v: v, hls: null, opener: opener || null };
    v.addEventListener('loadedmetadata', function () { if (v.videoWidth) v.parentNode.style.aspectRatio = v.videoWidth + ' / ' + v.videoHeight; });
    el.addEventListener('click', function (e) { if (e.target === el || e.target.closest('[data-bclose]')) closeBig(true); });
    document.addEventListener('keydown', bigKey);
    el.querySelector('[data-bclose]').focus({ preventScroll: true });
    playHls(v, url, function () { return !!BIG && BIG.v === v; }, function () { closeBig(); lockedOut(); }, function (h) { BIG.hls = h; });
  }
  function closeBig(restore) {
    if (!BIG) return;
    var b = BIG; BIG = null;
    if (b.hls) { try { b.hls.destroy(); } catch (e) {} }
    b.v.onerror = null; b.v.pause(); b.v.removeAttribute('src'); b.v.load();
    if (b.el.parentNode) b.el.parentNode.removeChild(b.el);
    document.removeEventListener('keydown', bigKey);
    if (restore && b.opener && document.body.contains(b.opener)) b.opener.focus();
    render();   // 아래 영상이 다시 붙음
  }
  function camThumb(c) {
    if (c.online && c.stream && c.stream.thumb) return asset(c.stream.thumb);
    if (c.online && !camPending(c) && c.stream && c.stream.type === 'hls' && c.stream.url && cctvA.li === true) { var u = streamUrl('thumb/' + c.id + '.jpg'); return u ? u + '?t=' + Math.floor(Date.now() / 60000) : ''; }
    return '';
  }
  function camNoThumb(c, pending) {
    if (pending) return '연결 전';
    if (c.stream && c.stream.type === 'hls' && c.stream.auth && cctvA.li !== true) return cctvA.li === null ? '확인 중' : '로그인 필요';
    return c.online ? (c.stream && c.stream.type === 'hls' ? '화면 가져오는 중' : '영상 없음') : '영상 없음';
  }
  function openLogin(anchor) {
    closeLogin();
    var el = document.createElement('div'); el.className = 'psheet-mask';
    el.innerHTML = '<form class="psheet" role="dialog" aria-modal="true" aria-labelledby="lgT"><div class="pshd"><h3 id="lgT">CCTV 로그인</h3></div>' +
      '<label class="psf lg"><span>ID</span><input id="lgUser" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"></label>' +
      '<label class="psf lg"><span>비밀번호</span><input id="lgPass" name="password" type="password" autocomplete="current-password"></label>' +
      '<div class="psmsg" id="lgErr" role="alert"></div>' +
      '<div class="psft"><button type="button" class="btn" data-lgclose>취소</button><button type="submit" class="btn pri" id="lgBtn">로그인</button></div>' +
      '<p class="lgcontact">문제가 발생했을 시, 관리자에게 문의해 주세요.</p></form>';
    document.body.appendChild(el);
    var vv = g.visualViewport;   // 화상 키보드가 올라오면 시트를 보이는 영역 안으로(iOS 는 키보드가 화면을 덮음)
    var fit = function () { if (vv) { el.style.top = vv.offsetTop + 'px'; el.style.height = vv.height + 'px'; el.style.bottom = 'auto'; } };
    if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
    LG = { el: el, anchor: anchor, vv: vv, fit: fit };
    el.addEventListener('click', function (e) { if (e.target === el || e.target.closest('[data-lgclose]')) closeLogin(true); });
    el.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeLogin(true); });
    el.addEventListener('focusin', function (e) { if (e.target.tagName === 'INPUT') setTimeout(function () { e.target.scrollIntoView({ block: 'nearest' }); }, 300); });
    el.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var u = el.querySelector('#lgUser').value.trim(), p = el.querySelector('#lgPass').value, err = el.querySelector('#lgErr'), btn = el.querySelector('#lgBtn');
      if (!u || !p) { err.textContent = 'ID와 비밀번호를 입력하세요'; err.className = 'psmsg bad'; return; }
      btn.disabled = true; err.textContent = ''; err.className = 'psmsg';
      fetch(cctvBase() + '/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: u, pass: p }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok && d.ok, d: d }; }); })
        .then(function (x) {
          if (x.ok) { cctvA.li = true; cctvArm(x.d.expiresIn); closeLogin(); render(); return; }
          err.textContent = x.d.error || '로그인하지 못했습니다'; err.className = 'psmsg bad'; btn.disabled = false; el.querySelector('#lgPass').value = '';
        }).catch(function () { err.textContent = '서버에 연결하지 못했습니다'; err.className = 'psmsg bad'; btn.disabled = false; });
    });
    el.querySelector('#lgUser').focus({ preventScroll: true });
  }
  function closeLogin(restore) {
    if (!LG) return;
    var a = LG.anchor;
    if (LG.vv) { LG.vv.removeEventListener('resize', LG.fit); LG.vv.removeEventListener('scroll', LG.fit); }
    if (LG.el.parentNode) LG.el.parentNode.removeChild(LG.el);
    LG = null;
    if (restore && a && document.body.contains(a)) a.focus();
  }

  function postureText() {
    var t = [];
    if (matchMedia('(horizontal-viewport-segments: 2)').matches) t.push('좌우 분할(플렉스)');
    if (matchMedia('(vertical-viewport-segments: 2)').matches) t.push('상하 분할(플렉스)');
    try { if (matchMedia('(device-posture: folded)').matches) t.push('folded'); } catch (e) {}
    return t.length ? t.join(', ') : '일반(분할 없음)';
  }

  document.addEventListener('DOMContentLoaded', function () {
    decideSource().then(function () {
      var Src = g.CaveSources[CFG.source.type] || g.CaveSources.mock;
      source = new Src(CFG);
      /* 실제 서버는 config.metricFields 의 label/unit/dec/minSpan/max 로 표시를 덮어씁니다(데스크톱 dash.js 와 같은 규칙) */
      if (!source.isMock) Object.keys(CFG.metricFields || {}).forEach(function (m) {
        var f = CFG.metricFields[m];
        ['label', 'unit', 'dec', 'minSpan', 'max'].forEach(function (k) { if (META[m] && f[k] !== undefined) META[m][k] = f[k]; });
      });
      var raf = null;
      store = new g.CaveStore(source, CFG, function () { if (!raf) raf = requestAnimationFrame(function () { raf = null; render(); }); });
      buildControls();
      store.boot();
      setInterval(function () { if (!document.hidden) render(); }, 1000);
      /* 화면이 가려져 있으면(탭 전환·화면 꺼짐) 데이터 받기를 멈추고, 다시 보이면 곧바로 이어서 받습니다 */
      var emit = null;
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) stopVideo();   // 화면이 가려지면 영상(카메라 접속)을 멈춤. 다시 보이면 render 가 이어서 재생
        if (source.isMock) return;
        if (document.hidden) { if (source.timer) { emit = source.emit; source.stop(); } }
        else if (emit) { var e = emit; emit = null; source.start(e); render(); }
      });
      /* 20261214d: 조작 카드(.ctrl)를 스크롤 영역 위에 띄우므로 카드 높이를 변수로 알려 스크롤 영역 위쪽 여백에 반영 */
      (function () {
        var pr = document.getElementById('paneR'), c = pr && pr.querySelector('.ctrl');
        if (!c) return;
        var setH = function () { pr.style.setProperty('--ctrl-h', Math.ceil(c.getBoundingClientRect().height) + 'px'); };
        setH();
        if (window.ResizeObserver) new ResizeObserver(setH).observe(c); else window.addEventListener('resize', setH);
      })();
      render();
      g.caveFold = { store: store, S: S, info: info };
    });
  });
})(window);
