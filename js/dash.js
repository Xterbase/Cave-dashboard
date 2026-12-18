/* 심플 대시보드 화면. 데이터는 CaveStore(소스 계층)에서 받고, 여기서는 그리기만 합니다. */
(function (g) {
  var U = g.CaveUtil, CFG = g.CAVE_CONFIG;
  var MIN = 60000, H = 3600000, D = 86400000;
  var $ = function (id) { return document.getElementById(id); };
  var LOOK = {
    alert: { label: '경고', cls: 'alert', rank: 0 }, warn: { label: '주의', cls: 'warn', rank: 1 },
    off: { label: '수신 없음', cls: 'off', rank: 2 }, ok: { label: '정상', cls: 'ok', rank: 3 }
  };
  var META = {
    temp: { label: '온도', unit: '℃', dec: 1, minSpan: 1, max: 30 },
    hum: { label: '습도', unit: '%', dec: 1, minSpan: 2, max: 100 },
    co2: { label: 'CO2', unit: 'ppm', dec: 0, minSpan: 200, max: 2500 },
    radon: { label: '라돈', unit: 'Bq/m³', dec: 0, minSpan: 40, max: 400 },
    /* 라돈 센서(S6)가 자체로 재는 온도·습도(sensor_db.radon_data.temperature / humidity). S6 의 대기 온도·습도와 구분해서 표시 */
    rtemp: { label: '온도(라돈센서)', unit: '℃', dec: 1, minSpan: 1, max: 30 },
    rhum: { label: '습도(라돈센서)', unit: '%', dec: 0, minSpan: 2, max: 100 },
    /* S4 전용 임시 항목. 필드명(level, ec)·단위·막대 최대값(max)은 DB 연결 후 확정 */
    level: { label: '수위', unit: 'cm', dec: 1, minSpan: 2, max: 100 },
    ec: { label: '전기전도도', unit: 'mS/cm', dec: 3, minSpan: 0.02, max: 1 }   // DB conductivity_ms_cm (2026-12-11)
  };
  /* 표시 순서. 센서마다 store.has() 가 참인 항목만 씁니다 (라돈 S6, 수위·전기전도도 S4) */
  var METRIC_ORDER = ['temp', 'hum', 'co2', 'radon', 'rtemp', 'rhum', 'level', 'ec'];
  var RANGES = [{ v: '1h', label: '1시간', ms: H, step: MIN }, { v: '6h', label: '6시간', ms: 6 * H, step: 5 * MIN }, { v: '24h', label: '24시간', ms: D, step: 15 * MIN }, { v: '7d', label: '7일', ms: 7 * D, step: 2 * H }];
  var S = { rowSel: null, cctvAcc: false, cctvSeen: false, big: null, sel: null, cam: null, metric: 'co2', range: '24h', custom: null, dev: 'all', popup: null, mapPop: null, trend: null, tm: 'co2', tr: '24h', tcustom: null, wr: '24h', wcustom: null, rr: '24h', rcustom: null, alertOpen: false };
  var PAGES = { dashboard: '전체보기', th: '온/습도', co2: 'CO2', cctv: 'CCTV', water: '수위', radon: '라돈' };
  /* 기간 선택 대상별 상태 키: [프리셋, 직접 지정 {from,to}] */
  var RK = { main: ['range', 'custom'], trend: ['tr', 'tcustom'], water: ['wr', 'wcustom'], radon: ['rr', 'rcustom'] };
  /* 2026-12-17: 직접 지정 기간의 90일 제한 해제(서버가 5분·1시간·1일 집계 테이블로 읽음). 점 수는 간격을 키워 300개 안팎으로 맞추고, 2년을 넘기면 7일 간격까지 */
  var DATA_START = U.make(2025, 2, 1);          // DB 의 첫 데이터(2025-02). 날짜 목록은 여기까지 거슬러 올라갑니다
  var AUTO_STEPS = [MIN, 5 * MIN, 15 * MIN, 30 * MIN, H, 2 * H, 6 * H, 12 * H, D, 2 * D, 7 * D]; // 직접 지정 시 자동 간격 후보
  function curPage() { var p = (location.hash || '').replace('#/', ''); if (p === 'sensors') p = 'th'; /* 예전 주소 호환 */ return PAGES[p] ? p : 'dashboard'; }
  function go(p) { if (location.hash === '#/' + p) render(); else location.hash = '#/' + p; }
  var store, source;
  var chartDatas = { main: null, trend: null, water: null, radon: null };

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  /* 항목 이름. 같은 센서에 대기 온도·습도와 라돈센서 온도·습도가 함께 있으면 대기 쪽에 '(대기)'를 붙여 구분합니다(S6) */
  function L(m, ms) { var b = META[m].label; return (m === 'temp' || m === 'hum') && ms && ms.indexOf(m === 'temp' ? 'rtemp' : 'rhum') >= 0 ? b + '(대기)' : b; }
  function pill(k, text) { return '<span class="pill ' + LOOK[k].cls + '"><i class="dot"></i>' + esc(text || LOOK[k].label) + '</span>'; }

  function sensors(now) {
    return store.sensors.map(function (s) {
      var st = store.statusOf(s.id, now), r = st.r, live = st.key !== 'off';
      return { id: s.id, name: s.name, label: s.label || ('S' + s.id), x: s.x, y: s.y, key: st.key, lv: st, ts: r ? r.ts : null,
        temp: live ? r.temp : null, hum: live ? r.hum : null, co2: live ? r.co2 : null, radon: live ? r.radon : null,
        level: live ? r.level : null, ec: live ? r.ec : null, rtemp: live ? r.rtemp : null, rhum: live ? r.rhum : null,
        ms: METRIC_ORDER.filter(function (m) { return store.has(s.id, m); }) }; // 이 센서가 가진 측정 항목
    }).map(function (x) { var s0 = store.sensors.filter(function (y) { return y.id === x.id; })[0]; x.kind = (s0 && s0.kind) || (x.ms.indexOf('level') >= 0 || x.ms.indexOf('ec') >= 0 ? 'water' : 'air'); return x; });
  }
  /* 센서를 눌러 추이 팝업을 엽니다. 라돈이 있는 센서(S6)는 라돈 탭으로 먼저 열립니다 */
  function openTrend(id, metric) {
    S.sel = id; S.trend = id;
    if (metric && store.has(id, metric)) S.tm = metric;   // 온/습도·CO2 탭에서 눌렀으면 그 항목으로 먼저 열기
    else if (store.has(id, 'radon')) S.tm = 'radon';
    render();
  }
  /* 센서에 없는 항목이 골라져 있으면 그 센서의 첫 항목으로 (S4 는 수위, S6 은 라돈) */
  function firstMetric(s, cur) { return cur === 'combo' || s.ms.indexOf(cur) >= 0 ? cur : (s.ms.indexOf('co2') >= 0 ? 'co2' : s.ms[0] || 'co2'); }
  /* 2026-12-11 피드백: CCTV 라벨을 센서 점에서 떨어뜨림. [dx, dy] px, 원래 좌표(서버 값)는 그대로 두고 표시만 옮김 */
  var CAM_OFF = { cctv0: [-14, 24], cctv1: [-44, 4], cctv2: [-42, 12], cctv3: [14, 12], cctv4: [20, 12], cctv5: [0, -12], cctv6: [-2, 18], cctv7: [-14, -44], cctv8: [-34, -8] };
  function camOff(c) { return CAM_OFF[String(c.id).toLowerCase()] || CAM_OFF[String(c.short || c.name).toLowerCase()] || [0, 0]; }
  function camOffStyle(c) { var o = camOff(c); return ';--dx:' + o[0] + 'px;--dy:' + o[1] + 'px'; }
  function camName(c) { return c.name.replace(' [위치 확인 필요]', ''); }
  function needCheck(c) { return /위치 확인 필요/.test(c.name); }
  /* 영상·출입 원본이 아직 없는 자리(연결 전). 끊김(offline)과 달리 알림·경고색을 쓰지 않습니다 */
  function camPending(c) { return !!(c && c.pending && !c.online); }
  function waitPill(t) { return '<span class="pill">' + esc(t || '연결 전') + '</span>'; }

  /* ── 정적 컨트롤 ── */
  function buildControls() {
    $('rangeTabs').innerHTML = rangeTabsHtml('data-r');
    $('wRange').innerHTML = rangeTabsHtml('data-r');
    $('metricTabs').onclick = function (e) { var m = e.target.getAttribute('data-m'); if (m) { S.metric = m; render(); } };
    $('rangeTabs').onclick = function (e) { rangeClick(e, 'main', 'data-r'); };
    $('wRange').onclick = function (e) { rangeClick(e, 'water', 'data-r'); };
    $('rRange').innerHTML = rangeTabsHtml('data-r');
    $('rRange').onclick = function (e) { rangeClick(e, 'radon', 'data-r'); };
    /* 내보내기(js/export.js): 그래프 조작 줄 끝에 버튼을 붙이고, 누르면 그 그래프의 기간·센서로 대화상자를 엽니다 */
    if (g.CaveExport) {
      $('rangeTabs').parentNode.insertAdjacentHTML('beforeend', g.CaveExport.buttonHtml('main'));
      $('wRange').parentNode.insertAdjacentHTML('beforeend', g.CaveExport.buttonHtml('water'));
      $('rRange').parentNode.insertAdjacentHTML('beforeend', g.CaveExport.buttonHtml('radon'));
      document.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-export]'); if (b) openExport(b.getAttribute('data-export'), b); });
    }
    $('sensorSel').onchange = function (e) { S.sel = e.target.value; render(); };
    $('theme').onclick = function () {
      var cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
    };
    window.addEventListener('hashchange', function () { closeRange(); S.alertOpen = false; S.popup = null; S.mapPop = null; S.trend = null; S.rowSel = null; S.big = null; S.cctvSeen = false; window.scrollTo(0, 0); render(); });
    $('bell').onclick = function (e) { e.stopPropagation(); S.alertOpen = !S.alertOpen; render(); };
    document.addEventListener('click', function (e) { if (S.alertOpen && !e.target.closest('#alertPop')) { S.alertOpen = false; render(); } });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if (S.big) { closeBig(); return; } if (RP) { closeRange(true); return; } if (g.CaveExport && g.CaveExport.isOpen()) { g.CaveExport.close(true); return; } S.popup = null; S.mapPop = null; S.trend = null; S.alertOpen = false; render(); } });
    $('modal').onclick = function (e) {
      if (e.target === $('modal') || e.target.closest('[data-close]')) { S.popup = null; render(); }
      else if (e.target.closest('[data-trend]')) { S.sel = S.popup; S.trend = S.popup; S.popup = null; render(); }
    };
    var host = $('chart');
    host.addEventListener('mousemove', function (e) { hover(e, 'main', host); });
    host.addEventListener('mouseleave', function () { hideHover('main'); });
    host.addEventListener('touchmove', function (e) { if (e.touches[0]) hover(e.touches[0], 'main', host); }, { passive: true });
    var wc = $('wChart');   // 수위 탭: 수위·전기전도도를 한 차트로 묶어 십자선이 같이 움직임 (대시보드 '전체'와 같음)
    wc.addEventListener('mousemove', function (e) { hover(e, 'water', wc); });
    wc.addEventListener('mouseleave', function () { hideHover('water'); });
    wc.addEventListener('touchmove', function (e) { if (e.touches[0]) hover(e.touches[0], 'water', wc); }, { passive: true });
    var rch = $('rChart');   // 라돈 탭 (수위 탭과 같은 구조)
    rch.addEventListener('mousemove', function (e) { hover(e, 'radon', rch); });
    rch.addEventListener('mouseleave', function () { hideHover('radon'); });
    rch.addEventListener('touchmove', function (e) { if (e.touches[0]) hover(e.touches[0], 'radon', rch); }, { passive: true });
    var hc = $('hours');   // CCTV 출입 그래프
    hc.addEventListener('mousemove', function (e) { hoverHours(e, hc); });
    hc.addEventListener('mouseleave', function () { hideHours(); });
    hc.addEventListener('touchmove', function (e) { if (e.touches[0]) hoverHours(e.touches[0], hc); }, { passive: true });
  }

  function hover(e, key, el) {
    var cd = chartDatas[key]; if (!cd || cd.n < 2) return;
    var rc = el.getBoundingClientRect();
    var plotL = cd.padL, plotR = rc.width - cd.padR;
    var f = Math.max(0, Math.min(1, (e.clientX - rc.left - plotL) / (plotR - plotL)));
    var i = Math.round(f * (cd.n - 1));
    var x = plotL + i / (cd.n - 1) * (plotR - plotL);
    var tm = cd.times[i];
    cd.panels.forEach(function (p) {
      var v = p.vals[i];
      if (v === null || v === undefined) { p.tip.style.display = 'none'; p.vl.style.display = 'none'; return; }
      p.vl.style.display = 'block'; p.vl.style.left = x + 'px';
      p.tip.style.display = 'block'; p.tip.style.left = x + 'px'; p.tip.style.top = p.yOf(v) + 'px';
      p.tip.textContent = (cd.tipHm ? U.hm(tm) : cd.tipYmd ? U.ymd(tm) : U.stamp(tm)) + ' · ' + U.fmt(v, META[p.metric].dec) + ' ' + META[p.metric].unit;
    });
  }
  function hideHover(key) { var cd = chartDatas[key]; if (cd) cd.panels.forEach(function (p) { p.tip.style.display = 'none'; p.vl.style.display = 'none'; }); }

  /* ── 렌더 ── */
  function render() {
    if (!store.ready) return;
    var now = Date.now();
    if (store.error) { $('siteSub').textContent = '데이터 소스에 연결하지 못했습니다: ' + store.error.message; return; }
    var list = sensors(now);
    var cams = store.cameras;
    if (!list.length) return;
    if (!S.sel) { S.sel = list.slice().sort(function (a, b) { return LOOK[a.key].rank - LOOK[b.key].rank; })[0].id; }
    if (!S.cam && cams.length) S.cam = cams[0].id;
    var sel = list.filter(function (s) { return s.id === S.sel; })[0] || list[0];
    var cam = cams.filter(function (c) { return c.id === S.cam; })[0] || cams[0];
    var acc = store.access(now);
    var online = list.filter(function (s) { return s.key !== 'off'; });
    var camOff = cams.filter(function (c) { return !c.online && !camPending(c); });
    var cnt = function (k) { return list.filter(function (s) { return s.key === k; }).length; };

    var page = curPage();
    document.querySelectorAll('[data-page]').forEach(function (el) { el.hidden = el.getAttribute('data-page') !== page; });
    document.querySelectorAll('nav a').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-p') === page); });
    $('pageTitle').textContent = PAGES[page];
    document.title = PAGES[page] + ' · 동굴 환경 모니터링';
    /* fb3: '실시간 연결' 문구는 없앰(모의 데이터일 때만 표시). 주의·경고·수신없음 개수는 색 점 + 숫자로(위의 cnt 계산을 재사용) */
    $('srcBadge').textContent = source.isMock ? '모의 데이터' : ''; $('srcBadge').hidden = !source.isMock;
    [['stWarn', 'warn', '주의'], ['stAlert', 'alert', '경고'], ['stOff', 'off', '수신 없음']].forEach(function (a) {
      var el = $(a[0]), n = cnt(a[1]), tip = a[2] + ' ' + n + '개';
      el.querySelector('b').textContent = n; el.classList.toggle('zero', !n); el.title = tip; el.setAttribute('aria-label', tip);
    });
    $('onlineBadge').innerHTML = '<i class="dot"></i>' + online.length + ' / ' + list.length + ' 센서 연결';
    $('onlineBadge').className = 'pill ' + (online.length === list.length ? 'ok' : 'warn');
    $('siteSub').textContent = store.site.subtitle || CFG.siteLabel;
    $('clock').textContent = U.clock(now);

    /* KPI */
    var nAlert = cnt('alert'), nWarn = cnt('warn'), nOff = cnt('off') + camOff.length;
    var sys = nAlert ? 'alert' : (nWarn || nOff) ? 'warn' : 'ok';
    var cap = CFG.capacity;
    var kpi = function (l, v, u, s) { return '<div class="card kpi"><div class="l">' + l + '</div><div class="v">' + v + '<small>' + u + '</small></div><div class="s">' + s + '</div></div>'; };
    var alerts = buildAlerts(list, cams, now);
    $('kpis').innerHTML =
      kpi('동굴 내 인원', U.fmt(Math.max(0, acc.now), 0), '명', (cap ? '적정 ' + cap + '명 · ' : '') + '1시간 전보다 ' + U.signed(acc.now - acc.ago1h, 0, '명')) +
      kpi('센서 연결', online.length + ' / ' + list.length, '', '') +
      kpi('카메라 연결', cams.filter(function (c) { return c.online; }).length + ' / ' + cams.length, '', '');

    /* 컨트롤 상태 */
    S.metric = firstMetric(sel, S.metric);   // 이 센서에 없는 항목이면 CO2(없으면 첫 항목)로
    metricTabs($('metricTabs'), sel.ms, 'data-m');
    document.querySelectorAll('#metricTabs button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-m') === S.metric); });
    syncRange($('rangeTabs'), 'data-r', 'main');
    var selEl = $('sensorSel');
    if (selEl.options.length !== list.length) selEl.innerHTML = list.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>'; }).join('');
    selEl.value = sel.id;

    drawChart(sel, now, { key: 'main', chartEl: $('chart'), host: $('svgHost'), title: $('chartTitle'), sub: $('chartSub'), stats: $('stats'), metric: S.metric, range: S.range, custom: S.custom });

    /* 알림 (벨 버튼 팝업) */
    $('bellN').textContent = alerts.length; $('bellN').style.display = alerts.length ? '' : 'none';
    $('bell').setAttribute('aria-expanded', S.alertOpen ? 'true' : 'false');
    var ap = $('alertPop'); ap.hidden = !S.alertOpen;
    if (S.alertOpen) {
      ap.innerHTML = '<h3>알림 <span class="sub" style="font-weight:400">' + (alerts.length ? '확인이 필요한 ' + alerts.length + '건' : '') + '</span></h3>' + (alerts.length ? alerts.map(function (a, i) {
        return '<button class="alert-item" data-a="' + i + '"><div class="t"><span>' + esc(a.title) + '</span>' + pill(a.key) + '</div><div class="m">' + esc(a.text) + ' · ' + esc(a.time) + '</div></button>';
      }).join('') : '<div class="empty">확인이 필요한 알림이 없습니다.</div>');
      ap.onclick = function (e) {
        var b = e.target.closest('[data-a]'); if (!b) return;
        var a = alerts[+b.getAttribute('data-a')]; S.alertOpen = false;
        if (a.sensor) { openTrend(a.sensor); } else if (a.cam) { S.cam = a.cam; S.cctvWantAcc = true; go('cctv'); }   // 요약 팝업 없이 추이 팝업으로 바로
      };
    }

    /* 선택 센서 상태 */
    $('meterTitle').textContent = '주요 센서 상태 · ' + sel.name;
    $('meterSub').innerHTML = sel.key === 'off' ? '수신 없음' + (sel.ts ? ' · 마지막 수신 ' + U.hm(sel.ts) : '') : pill(sel.key) + ' <span class="sub">' + U.hms(sel.ts) + ' 수신</span>';
    $('meters').innerHTML = sel.ms.map(function (m) {
      var M = META[m], v = sel[m], lv = (sel.lv && sel.key !== 'off' && sel.lv[m]) || 'ok';
      var pct = v === null ? 0 : Math.max(0, Math.min(100, v / M.max * 100));
      return '<div class="meter"><div class="row"><span>' + L(m, sel.ms) + '</span><b class="num">' + U.fmt(v, M.dec) + ' <small class="sub">' + M.unit + '</small></b></div>' +
        '<div class="bar"><i class="' + (lv === 'ok' ? '' : lv) + '" style="width:' + pct.toFixed(1) + '%"></i></div>' +
        '<div class="scale"><span>0</span><span>' + U.fmt(M.max, 0) + M.unit + '</span></div></div>';
    }).join('');

    /* 지도 */
    var mkHtml = list.map(function (s) {
      return '<button class="mk ks ' + s.kind + ' ' + s.key + (s.id === sel.id ? ' sel' : '') + '" style="left:' + s.x + '%;top:' + s.y + '%" data-s="' + esc(s.id) + '" title="' + esc(s.name) + ' · ' + LOOK[s.key].label + '" aria-label="' + esc(s.name) + ' (' + (s.kind === 'water' ? '수질 환경' : '대기 환경') + '), ' + LOOK[s.key].label + '">' + esc(s.label) + '</button>';
    }).join('') + cams.map(function (c) {
      /* 2026-12-14: CCTV 라벨을 누르면 그 카메라의 영상 팝업이 열립니다(data-c). 위치·오프셋(CAM_OFF)은 그대로 */
      return '<span class="mk mkc mkfix ' + (camPending(c) ? '' : (c.online ? 'ok' : 'off')) + '" role="button" tabindex="0" data-c="' + esc(c.id) + '" title="' + esc(c.short || c.name) + ' · 영상 보기" aria-label="' + esc(c.short || c.name) + ' 카메라 영상 보기" style="left:' + c.x + '%;top:' + c.y + '%' + camOffStyle(c) + '">' + esc(c.short || c.name) + '</span>';
    }).join('');
    if ($('markers').__h !== mkHtml) { $('markers').innerHTML = mkHtml; $('markers').__h = mkHtml; }
    $('markers').onkeydown = function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('mkc')) { e.preventDefault(); e.target.click(); } };
    $('markers').onclick = function (e) {
      var s = e.target.closest('[data-s]'), c = e.target.closest('[data-c]');
      if (s) { S.sel = s.getAttribute('data-s'); S.mapPop = { kind: 's', id: S.sel }; render(); }
      else if (c) { S.cam = c.getAttribute('data-c'); S.mapPop = { kind: 'c', id: S.cam }; render(); }
    };
    $('map').onclick = function (e) { if (e.target.id === 'map' || e.target.id === 'mapImg') { S.mapPop = null; render(); } };
    $('legend').innerHTML = ['ok', 'warn', 'alert', 'off'].map(function (k) { return pill(k, LOOK[k].label + ' ' + cnt(k)); }).join('');
    drawMapPop(list, cams, now);

    if (page === 'cctv') drawCctv(cam, cams, acc, now); else { cctvA.checked = false; S.cctvSeen = false; stopVideo(); tilesStopAll(); if ($('cctvMode')) $('cctvMode').hidden = true; }   // 다른 페이지에서는 영상을 멈춰 카메라 접속을 끊음
    drawModal(list, now);
    drawTrend(list, now);
    drawBig(cams);
    drawWater(list, now);
    drawRadon(list, now);
    syncRangePop();

    /* 센서 표: '온/습도'와 'CO2' 탭이 같은 틀을 쓰되, 그 항목을 가진 센서만, 그 항목 열만 보여줍니다.
       2026-12-11: 예전 '센서' 탭(장비 상태 표, 항목 전부 + 카메라 행)을 둘로 나눔. 카메라는 CCTV 탭, 라돈·수위는 각자 탭에 있음 */
    var TABLES = [
      { page: 'th', head: 'thHead', body: 'thBody', cols: ['temp', 'hum', 'rtemp', 'rhum'], open: 'temp' },
      { page: 'co2', head: 'co2Head', body: 'co2Body', cols: ['co2'], open: 'co2' }
    ];
    TABLES.forEach(function (T) {
      if (page !== T.page) return;
      var rows = list.filter(function (s) { return T.cols.some(function (m) { return s.ms.indexOf(m) >= 0; }); });
      if (T.page === 'co2') rows = rows.slice().sort(function (a, b) { return LOOK[a.lv.co2 && a.key !== 'off' ? a.lv.co2 : a.key].rank - LOOK[b.lv.co2 && b.key !== 'off' ? b.lv.co2 : b.key].rank; });
      var cols = T.cols.filter(function (m) { return rows.some(function (s) { return s.ms.indexOf(m) >= 0; }); });
      var cell = function (s, m) {
        if (s.ms.indexOf(m) < 0) return '<td class="num" style="color:var(--off)" title="이 센서는 측정하지 않는 항목입니다">—</td>';
        if (s.key === 'off') return '<td class="num">—</td>';
        var l = s.lv[m] || 'ok'; var col = l === 'alert' ? 'var(--alert)' : l === 'warn' ? 'var(--warn)' : 'inherit';
        return '<td class="num" style="color:' + col + ';font-weight:' + (l === 'ok' ? 400 : 600) + '">' + U.fmt(s[m], META[m].dec) + ' <small class="sub">' + META[m].unit + '</small></td>';
      };
      var head = '<th>센서</th><th>상태</th><th>마지막 수신</th>' + cols.map(function (m) { return '<th>' + L(m, cols) + '</th>'; }).join('');
      if ($(T.head).innerHTML !== head) $(T.head).innerHTML = head;
      $(T.body).innerHTML = rows.length ? rows.map(function (s) {
        /* 상태: CO2 탭은 CO2 기준(주의·경고), 온/습도 탭은 임계값이 없으므로 수신 여부만 */
        var k = s.key === 'off' ? 'off' : (T.page === 'co2' ? (s.lv.co2 || 'ok') : 'ok');
        return '<tr class="rowb' + (s.id === S.rowSel ? ' sel' : '') + '" data-s="' + esc(s.id) + '"><td>' + esc(s.name) + (camsOf(s.id, cams).length ? ' <span class="sub">· ' + camsOf(s.id, cams).map(camName).join(', ') + '</span>' : '') + '</td><td>' + pill(k) + '</td><td class="num">' + (s.ts ? U.hms(s.ts) : '—') + '</td>' +
          cols.map(function (m) { return cell(s, m); }).join('') + '</tr>';
      }).join('') : '<tr><td colspan="' + (3 + cols.length) + '" class="empty">이 항목을 측정하는 센서가 없습니다.</td></tr>';
      $(T.body).onclick = function (e) {
        var s = e.target.closest('[data-s]');
        if (s) { S.rowSel = s.getAttribute('data-s'); setTimeout(function () { S.rowSel = null; }, 700); openTrend(s.getAttribute('data-s'), T.open); }   // 요약 팝업 없이 추이(그래프·기간) 팝업을 바로 엶
      };
    });
  }

  /* 센서와 같은 구역에 있는 CCTV (카메라 정의의 sensors 목록 기준). 없으면 빈 배열 */
  function camsOf(sensorId, cams) { return cams.filter(function (c) { return (c.sensors || []).indexOf(String(sensorId)) >= 0; }); }
  function drawMapPop(list, cams, now) {
    var host = $('mapPop'), mp = S.mapPop; popWant = null;
    if (!mp || curPage() !== 'dashboard') { clearPop(host); return; }
    var s = mp.kind === 's' ? list.filter(function (x) { return x.id === mp.id; })[0] : null;
    var c = mp.kind === 'c' ? cams.filter(function (x) { return x.id === mp.id; })[0] : null;
    var obj = s || c; if (!obj) { clearPop(host); return; }
    var isS = !!s, hasCam = isS && camsOf(s.id, cams).length > 0, many = isS && s.ms.length > 4, w = isS ? (hasCam ? 400 : many ? 350 : 260) : (popLive(c) ? 320 : 260), estH = isS ? (hasCam ? 280 : 200) + Math.max(0, s.ms.length - 4) * 42 : (popLive(c) ? 320 : 250), boxH = $('map').clientHeight || 416, boxW = $('map').clientWidth || 577;
    var above = (obj.y / 100 * boxH) > estH + 30 || (obj.y / 100 * boxH) > ((100 - obj.y) / 100 * boxH);
    var leftPx = obj.x / 100 * boxW, left = leftPx < w / 2 ? -leftPx + 8 : (boxW - leftPx < w / 2 ? -(w - (boxW - leftPx)) - 8 : -w / 2);
    var head = '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div><b style="font-size:15px">' + esc(isS ? s.name : camName(c)) + '</b><div style="margin-top:3px">' +
      (isS ? pill(s.key) : (camPending(c) ? waitPill('연결 전') : pill(c.online ? 'ok' : 'off', c.online ? '연결' : '연결 끊김'))) + '</div></div><button class="btn icon" data-mclose aria-label="닫기" style="width:30px;height:30px">✕</button></div>';
    var body;
    if (isS) {
      var vc = function (k) { var M = META[k], l = s.key === 'off' ? 'ok' : (s.lv[k] || 'ok'), col = l === 'alert' ? 'var(--alert)' : l === 'warn' ? 'var(--warn)' : 'inherit'; return '<div><span>' + L(k, s.ms) + '</span><b class="num" style="color:' + col + '">' + U.fmt(s[k], M.dec) + ' <small class="sub" style="font-weight:400;font-size:11px">' + M.unit + '</small></b></div>'; };
      var ncs = camsOf(s.id, cams);
      var vals = '<div class="vals' + (many ? ' two' : '') + '">' + s.ms.map(vc).join('') + '</div>';
      var side = ncs.length ? '<div style="display:flex;flex-direction:column;gap:6px"><div class="cctvbox" style="flex:1;aspect-ratio:16/9">연결 전</div>' +
        ncs.map(function (c) { return '<button class="btn sm" data-detail="' + esc(c.id) + '">' + (ncs.length > 1 ? esc(camName(c)) + ' ' : '') + '상세보기</button>'; }).join('') + '</div>' : '';
      body = (ncs.length ? '<div style="display:grid;grid-template-columns:160px minmax(0,1fr);gap:10px">' + vals + side + '</div>' : vals) +
        '<div class="sub" style="font-size:12px">' + (s.key === 'off' ? (s.ts ? U.hm(s.ts) + ' 이후 수신 없음' : '수신 기록 없음') : U.hms(s.ts) + ' 수신') + '</div>' +
        '<button class="btn sm pri" data-ptrend>추이 보기</button>';
    } else {
      var st = camStream(c), th = c.online && c.stream && c.stream.thumb;
      var inN = store.events.filter(function (e) { return e.cam === c.id && e.dir === 'in'; }).length, outN = store.events.filter(function (e) { return e.cam === c.id && e.dir === 'out'; }).length;
      body = (popLive(c) ? popVideoHtml(c) : th ? '<img class="th" src="' + esc(c.stream.thumb) + '" alt="">' : '<div class="cctvbox" style="aspect-ratio:16/9">' + (camPending(c) ? '연결 전' : '영상 없음 · 연결 끊김') + '</div>') +
        '<div class="sub" style="font-size:12px">' + (c.sensors && c.sensors.length ? c.sensors.map(function (i) { return 'S' + i; }).join(', ') + ' 구역 · ' : '') + (camPending(c) ? '데이터 없음' : (c.online ? '오늘 입장 ' + inN + '명 · 퇴장 ' + outN + '명' : '마지막 수신 ' + (c.lastSeen ? U.hm(c.lastSeen) : '—') + (needCheck(c) ? ' · 위치 확인 필요' : ''))) + '</div>' +
        '<button class="btn sm pri" data-detail="' + esc(c.id) + '">상세보기</button>';
    }
    var arrow = '<span class="arrow" style="left:-6px;' + (above ? 'top:-30px' : 'top:18px') + '"></span>';
    /* 항목이 많은 센서(S6 등)는 위·아래에 들어가지 않아 마커 옆(세로 가운데)에 띄우고, 꼬리 표시는 생략합니다 */
    var pos = many ? 'left:' + (leftPx > boxW * 0.55 ? -(w + 20) : 20) + 'px;top:-150px' : 'left:' + left + 'px;' + (above ? 'bottom:24px' : 'top:24px');
    var phtml = '<div style="position:absolute;left:' + obj.x + '%;top:' + obj.y + '%;width:0;height:0;z-index:6">' + (many ? '' : arrow) +
      '<div class="mpop" role="dialog" aria-label="' + esc(isS ? s.name : camName(c)) + ' 요약" style="width:' + w + 'px;' + pos + '">' + head + body + '</div></div>';
    /* 같은 내용이면 다시 그리지 않음(영상·입력 중인 로그인 칸이 1초마다 지워지지 않게). 내용이 바뀔 때만 영상을 새로 붙임 */
    if (host.__h !== phtml) { popStop(); host.innerHTML = phtml; host.__h = phtml; if (popWant) popAttach(host.querySelector('video'), popWant); }
    host.onsubmit = popLogin;
    host.onclick = function (e) {
      if (e.target.closest('[data-mclose]')) { S.mapPop = null; render(); }
      else if (e.target.closest('[data-ptrend]')) { S.mapPop = null; openTrend(S.sel); }
      else { var d = e.target.closest('[data-detail]'); if (d) { S.cam = d.getAttribute('data-detail'); S.mapPop = null; S.cctvWantAcc = true; go('cctv'); } }
    };
  }

  function drawTrend(list, now) {
    var m = $('trendModal'), s = S.trend && list.filter(function (x) { return x.id === S.trend; })[0];
    if (!s) { m.hidden = true; if (m.firstChild) { m.innerHTML = ''; chartDatas.trend = null; } return; }
    m.hidden = false;
    if (!m.firstChild) {
      m.innerHTML = '<div class="dlg" style="width:960px" role="dialog" aria-label="센서 추이"><div class="top2"><div><h2 id="tTitle">추이</h2><p class="sub" style="margin:2px 0 0" id="tSub"></p></div><button class="btn icon" data-tclose aria-label="닫기">✕</button></div>' +
        '<div class="ctrls" style="margin-bottom:12px"><div class="tabs" id="tMetric"></div><div class="tabs" id="tRange"></div>' + (g.CaveExport ? g.CaveExport.buttonHtml('trend') : '') + '</div>' +
        '<div class="chart" id="tChart"><div id="tHost"></div></div><div class="stats" id="tStats"></div></div>';
      $('tRange').innerHTML = rangeTabsHtml('data-tr');
      m.onclick = function (e) {
        if (e.target === m || e.target.closest('[data-tclose]')) { closeRange(); S.trend = null; render(); return; }
        var a = e.target.getAttribute('data-tm');
        if (a) { S.tm = a; render(); } else if (e.target.closest('[data-tr]')) rangeClick(e, 'trend', 'data-tr');
      };
      var tc = $('tChart');
      tc.addEventListener('mousemove', function (e) { hover(e, 'trend', tc); });
      tc.addEventListener('mouseleave', function () { hideHover('trend'); });
      tc.addEventListener('touchmove', function (e) { if (e.touches[0]) hover(e.touches[0], 'trend', tc); }, { passive: true });
    }
    S.tm = firstMetric(s, S.tm);
    metricTabs($('tMetric'), s.ms, 'data-tm');
    document.querySelectorAll('#tMetric button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-tm') === S.tm); });
    syncRange($('tRange'), 'data-tr', 'trend');
    drawChart(s, now, { key: 'trend', chartEl: $('tChart'), host: $('tHost'), title: $('tTitle'), sub: $('tSub'), stats: $('tStats'), metric: S.tm, range: S.tr, custom: S.tcustom });
  }

  function drawModal(list, now) {
    var m = $('modal');
    var s = S.popup && list.filter(function (x) { return x.id === S.popup; })[0];
    if (!s) { m.hidden = true; m.innerHTML = ''; return; }
    m.hidden = false;
    var ago = null; // 1시간 전 CO2
    var t = Math.floor((now - H) / MIN) * MIN;
    var sr = store.series('ago|' + s.id, { sensorId: s.id, metric: 'co2', from: t, to: t, stepMs: MIN }, 1);
    if (sr) ago = sr.vals[0];
    var note = s.key === 'off' ? (s.ts ? Math.max(1, Math.round((now - s.ts) / H)) + '시간째 수신 없음 · 마지막 수신 ' + U.hm(s.ts) : '수신 기록 없음')
      : U.hms(s.ts) + ' 수신' + (ago === null || ago === undefined ? '' : ' · CO2 1시간 전보다 ' + U.signed(s.co2 - ago, 0, 'ppm'));
    var cell = function (k) {
      var M = META[k], l = s.key === 'off' ? 'ok' : (s.lv[k] || 'ok');
      var col = l === 'alert' ? 'var(--alert)' : l === 'warn' ? 'var(--warn)' : 'inherit';
      return '<div' + (s.ms.length % 2 && k === s.ms[s.ms.length - 1] ? ' style="grid-column:1/-1"' : '') + '><span>' + L(k, s.ms) + '</span><b class="num" style="color:' + col + '">' + U.fmt(s[k], M.dec) + '</b> <small class="sub">' + M.unit + '</small></div>';
    };
    m.innerHTML = '<div class="dlg" role="dialog" aria-label="' + esc(s.name) + ' 정보"><div class="top2"><div><h2>' + esc(s.name) + '</h2><div style="margin-top:4px">' + pill(s.key) + '</div></div><button class="btn icon" data-close aria-label="닫기">✕</button></div>' +
      '<div class="mv">' + s.ms.map(cell).join('') + '</div>' +
      '<p class="sub" style="margin:0 0 14px">' + esc(note) + '</p>' +
      '<div style="display:flex;gap:8px"><button class="btn pri" style="flex:1" data-trend>추이 보기</button><button class="btn" data-close>닫기</button></div></div>';
  }

  function buildAlerts(list, cams, now) {
    var out = [];
    ['alert', 'warn'].forEach(function (lv) {
      list.forEach(function (s) {
        if (s.key !== lv) return;
        var ms = ['co2', 'radon'].filter(function (m) { return s.lv[m] === lv; });
        out.push({ key: lv, sensor: s.id, title: s.name, time: U.hm(s.ts || now),
          text: ms.map(function (m) { return META[m].label + ' ' + U.fmt(s[m], 0) + META[m].unit + ' (기준 ' + U.fmt(CFG.thresholds[m][lv], 0) + ')'; }).join(', ') });
      });
    });
    list.filter(function (s) { return s.key === 'off'; }).forEach(function (s) {
      var h = s.ts ? Math.max(1, Math.round((now - s.ts) / H)) : null;
      out.push({ key: 'off', sensor: s.id, title: s.name, time: s.ts ? U.hm(s.ts) : '—', text: h ? h + '시간째 수신 없음' : '수신 기록 없음' });
    });
    cams.filter(function (c) { return !c.online && !camPending(c); }).forEach(function (c) {
      out.push({ key: 'off', cam: c.id, title: camName(c), time: c.lastSeen ? U.hm(c.lastSeen) : '—', text: '카메라 연결 끊김' + (needCheck(c) ? ' · 위치 확인 필요' : '') });
    });
    return out;
  }

  /* ── 기간 ── */
  function stepLabel(step) { return step >= D ? step / D + '일' : step >= H ? step / H + '시간' : step / MIN + '분'; }
  /* 직접 지정한 구간의 길이에 맞춰 점이 300개 안팎이 되도록 간격을 고릅니다 */
  function autoStep(ms) {
    for (var i = 0; i < AUTO_STEPS.length; i++) if (ms / AUTO_STEPS[i] <= 300) return AUTO_STEPS[i];
    return AUTO_STEPS[AUTO_STEPS.length - 1];
  }
  /* 프리셋(1시간~7일)은 지금까지, 'custom' 은 고른 from~to 를 그대로 씁니다. xmode: 가로축 눈금 모양, tipHm: 툴팁에 시각만 쓸지 */
  function rangeOf(range, custom, now) {
    if (range === 'custom' && custom) {
      var ms = custom.to - custom.from, same = U.ymd(custom.from) === U.ymd(custom.to), cs = autoStep(ms);
      /* 서버에는 from 을 step 격자(한국 시간 자정 기준)에 내려 맞춰 요청합니다. 계약은 config.js '/history 데이터 계약' */
      return { v: 'custom', ms: ms, step: cs, from: U.alignStep(custom.from, cs), to: custom.to, xmode: ms <= D && same ? 'hm' : ms <= 3 * D ? 'stamp' : ms > 330 * D ? 'ymd' : 'md', tipHm: same };
    }
    var R = RANGES.filter(function (r) { return r.v === range; })[0] || RANGES[2];
    var to = Math.floor(now / 30000) * 30000;
    return { v: R.v, ms: R.ms, step: R.step, from: U.alignStep(to - R.ms, R.step), to: to, xmode: R.ms <= D ? 'hm' : 'md', tipHm: R.ms <= D };
  }
  function rangeTabsHtml(attr) {
    return RANGES.map(function (r) { return '<button ' + attr + '="' + r.v + '">' + r.label + '</button>'; }).join('') +
      '<button ' + attr + '="custom" aria-haspopup="dialog" aria-expanded="false">기간 설정 ▾</button>';
  }
  function metricTabs(el, ms, attr) {
    var sig = ms.join(',');
    if (el.getAttribute('data-sig') === sig) return;
    el.setAttribute('data-sig', sig);
    el.innerHTML = ms.map(function (k) { return '<button ' + attr + '="' + k + '">' + L(k, ms) + '</button>'; }).join('') + '<button ' + attr + '="combo">전체</button>';
  }
  function getRange(key) { return { v: S[RK[key][0]], c: S[RK[key][1]] }; }
  function syncRange(el, attr, key) {
    var cur = getRange(key);
    el.querySelectorAll('button').forEach(function (b) {
      var v = b.getAttribute(attr);
      b.classList.toggle('on', v === cur.v);
      if (v === 'custom') b.textContent = (cur.v === 'custom' && cur.c ? U.stamp(cur.c.from) + ' – ' + U.stamp(cur.c.to) : '기간 설정') + ' ▾';
    });
  }
  function rangeClick(e, key, attr) {
    var b = e.target.closest('[' + attr + ']'); if (!b) return;
    var v = b.getAttribute(attr);
    if (v === 'custom') { openRange(b, key); return; }
    closeRange(); S[RK[key][0]] = v; render();
  }
  /* 내보내기 대화상자 열기. 기간은 그 그래프가 보여 주는 기간(프리셋은 지금까지, 직접 지정은 고른 시작~종료) 그대로입니다 */
  function openExport(key, anchor) {
    closeRange();
    var now = Date.now(), list = sensors(now), cur = getRange(key), R = rangeOf(cur.v, cur.c, now);
    var per = cur.v === 'custom' && cur.c ? { from: cur.c.from, to: cur.c.to } : { from: R.to - R.ms, to: R.to };
    var ws = list.filter(function (x) { return x.ms.indexOf('level') >= 0 || x.ms.indexOf('ec') >= 0; })[0];
    var rs = list.filter(function (x) { return x.ms.indexOf('radon') >= 0; })[0];
    var sid = key === 'trend' ? S.trend : key === 'water' && ws ? ws.id : key === 'radon' && rs ? rs.id : S.sel;
    g.CaveExport.open({ from: per.from, to: per.to, sel: sid || list[0].id, metrics: key === 'water' ? ['level', 'ec'] : key === 'radon' ? ['radon', 'rtemp', 'rhum'] : null, meta: META, source: source, cfg: CFG, anchor: anchor,
      sensors: list.map(function (x) { return { id: x.id, name: x.name, ms: x.ms }; }) });
  }
  /* 직접 지정한 구간이 지금보다 한참 전이면 마지막 값은 '현재'가 아니라 '구간 끝' 값입니다 */
  function endLabel(R, now) { return R.v === 'custom' && now - R.to > R.step ? '구간 끝' : '현재'; }

  /* ── 기간 설정 팝오버 ──
   * 시작일·종료일을 날짜(최근 2년) 스크롤 목록으로 고릅니다(시각 없음: 시작일 00:00:00 ~ 종료일 23:59:59 KST). 날짜 칸(달력 입력)으로 먼 날짜에 바로 갈 수 있습니다. 가운데 띠에 걸린 값이 선택값이고,
   * 값을 눌러도 그 자리로 스크롤됩니다. render() 가 1초마다 화면을 다시 그려도 body 에 따로 붙어 있어 유지됩니다.
   * 키보드: 목록에 Tab 으로 들어가 ↑↓(한 칸) PageUp/PageDown(5칸) Home/End, Esc 로 닫기. 닫으면 열었던 버튼으로 돌아갑니다.
   */
  var RP = null, ROWH = 32, MIN_SPAN = 5 * MIN, DOW = ['일', '월', '화', '수', '목', '금', '토'];
  /* DB 첫 데이터(2025-02-01)부터 오늘까지 모든 날짜(길이 제한 없음). 이미 고른 시작(need)이 더 오래됐으면 그 날까지 목록을 늘려 조용히 맨 위로 밀리지 않게 합니다 */
  function pickDays(need) {
    var now = Date.now(), first = Math.min(DATA_START, U.startOfDay(now)), last = U.startOfDay(now), out = [];
    if (need < first) first = U.startOfDay(need);
    for (var d = first; d <= last; d = U.dayShift(d, 1)) out.push(d);
    return out;
  }
  /* 날짜만 고릅니다: 시작은 그날 00:00:00, 종료는 그날 23:59:59(한국 시간) */
  /* '날짜로 이동': 연·월·일 <select> 세 개(브라우저·언어와 상관없이 연/월/일 순서, 입력 없이 고르기만). 고를 수 있는 날은 RP.days(첫 데이터 ~ 오늘) 안뿐입니다 */
  function jumpParts(side) { return U.parts(RP.days[RP[side].d]); }
  function jumpDaysIn(y, m) {
    return RP.days.filter(function (d) { var p = U.parts(d); return p.y === y && p.mo === m; });
  }
  function jumpOpts(sel, vals, cur) {
    var key = vals.join(',');
    if (sel.getAttribute('data-opts') !== key) {
      sel.innerHTML = vals.map(function (v) { return '<option value="' + v + '">' + v + '</option>'; }).join('');
      sel.setAttribute('data-opts', key);
    }
    if (sel.value !== String(cur)) sel.value = String(cur);
  }
  function jumpSync(side) {
    var sels = RP.el.querySelectorAll('select.rjump[data-jump="' + side + '"]'); if (!sels.length) return;
    var cur = jumpParts(side), ys = [], ms = [], ds = [];
    RP.days.forEach(function (d) { var p = U.parts(d); if (ys.indexOf(p.y) < 0) ys.push(p.y); if (p.y === cur.y && ms.indexOf(p.mo) < 0) ms.push(p.mo); });
    jumpDaysIn(cur.y, cur.mo).forEach(function (d) { ds.push(U.parts(d).d); });
    Array.prototype.forEach.call(sels, function (sel) {
      var part = sel.getAttribute('data-part');
      if (part === 'y') jumpOpts(sel, ys, cur.y);
      else if (part === 'm') jumpOpts(sel, ms, cur.mo);
      else jumpOpts(sel, ds, cur.d);
    });
  }
  function jumpChange(side, part, v) {
    var cur = jumpParts(side), y = cur.y, m = cur.mo, d = cur.d;
    if (part === 'y') y = v; else if (part === 'm') m = v; else d = v;
    /* 연·월을 바꾸면 그 달에서 고를 수 있는 날로 맞춤(그 달이 범위 밖이면 가장 가까운 달, 일은 가장 가까운 날) */
    var months = [];
    RP.days.forEach(function (x) { var p = U.parts(x); if (p.y === y && months.indexOf(p.mo) < 0) months.push(p.mo); });
    if (!months.length) { jumpSync(side); return; }
    if (months.indexOf(m) < 0) m = m < months[0] ? months[0] : months[months.length - 1];
    var ds = jumpDaysIn(y, m), best = ds[0];
    ds.forEach(function (x) { if (Math.abs(U.parts(x).d - d) < Math.abs(U.parts(best).d - d)) best = x; });
    var ix = RP.days.indexOf(best);
    if (ix < 0) { jumpSync(side); return; }
    RP.note = '';
    pickSet(side, 'd', ix);
    jumpSync(side);
    var l = RP.el.querySelector('.rlist[data-side="' + side + '"][data-col="d"]'); if (l) l.scrollTop = ix * ROWH;
  }
  function pickMs(side) {
    var d0 = RP.days[RP[side].d];
    return side === 'to' ? U.dayShift(d0, 1) - 1000 : d0;
  }
  function pickState(ms) {
    var i = RP.days.indexOf(U.startOfDay(ms));
    return { d: i < 0 ? RP.days.length - 1 : i };
  }
  /* 선택값 검사. 끝은 현재로 잘라서 적용되므로 자르기 전·후 모두 최소 5분이어야 합니다(미래 끝이 1점짜리 구간이 되는 것 방지) */
  function pickCheck() {
    var now = Date.now(), f = pickMs('from'), tRaw = pickMs('to'), t = Math.min(tRaw, now), err = '';
    if (f >= now) err = '시작은 현재보다 이전이어야 합니다.';
    else if (tRaw <= f) err = '종료는 시작보다 늦어야 합니다.';
    else if (tRaw - f < MIN_SPAN || t - f < MIN_SPAN) err = '최소 5분 이상 선택해 주세요.';
    return { f: f, t: t, tRaw: tRaw, err: err };
  }
  function openRange(anchor, key) {
    if (RP && RP.anchor === anchor) { closeRange(true); return; }
    closeRange();
    var now = Date.now(), cur = getRange(key), c = cur.v === 'custom' && cur.c ? cur.c : null;
    var f0 = c ? c.from : now - D, t0 = c ? c.to : now;
    RP = { key: key, anchor: anchor, days: pickDays(f0), el: document.createElement('div'), note: '' };
    RP.from = pickState(f0);
    RP.to = pickState(t0);
    anchor.setAttribute('aria-expanded', 'true');
    RP.el.className = 'rpop'; RP.el.setAttribute('role', 'dialog'); RP.el.setAttribute('aria-label', '기간 설정');
    var thisYear = U.parts(now).y;
    var day = function (ms) {
      var p = U.parts(ms);
      return p.y + '년 ' + p.mo + '월 ' + p.d + '일 (' + DOW[p.dow] + ')' + (ms === U.startOfDay(now) ? ' 오늘' : '');
    };
    var list = function (side, col, labels, name) {
      return '<div class="rcol"><div class="rlist" role="listbox" tabindex="0" aria-label="' + name + '" data-side="' + side + '" data-col="' + col + '">' +
        labels.map(function (t, i) { return '<div class="ro" role="option" aria-selected="false" id="rp-' + side + '-' + col + '-' + i + '" data-i="' + i + '">' + t + '</div>'; }).join('') + '</div></div>';
    };
    var dl = RP.days.map(day);
    var grp = function (side, name) {
      return '<div><div class="lb">' + name + '<b data-sum="' + side + '"></b></div>' +
        '<div class="rjrow"><span>날짜로 이동</span><span class="rjsel" role="group" aria-label="' + name + ' 날짜로 이동">' +
        '<select class="rjump" data-jump="' + side + '" data-part="y" aria-label="' + name + ' 연도"></select><span class="rju">년</span>' +
        '<select class="rjump" data-jump="' + side + '" data-part="m" aria-label="' + name + ' 월"></select><span class="rju">월</span>' +
        '<select class="rjump" data-jump="' + side + '" data-part="d" aria-label="' + name + ' 일"></select><span class="rju">일</span></span></div><div class="rcols">' + list(side, 'd', dl, name + ' 날짜') + '</div></div>';
    };
    RP.el.innerHTML = '<div class="rh"><h3>기간 설정</h3><div class="rq"><div class="tabs" role="group" aria-label="빠른 선택"><button data-q="today">오늘</button><button data-q="yday">어제</button><button data-q="30d">최근 30일</button><button data-q="all">전체</button></div>' +
      '<button class="btn icon" data-rclose aria-label="닫기" style="width:30px;height:30px">✕</button></div></div>' +
      '<div class="rhint">시작일과 종료일만 고르세요(한국 시간, 시작일 00:00 ~ 종료일 23:59). 기간 길이 제한은 없으며(2025년 2월~), 그래프 간격은 길이에 맞춰 자동으로 정해집니다.</div>' +
      '<div class="rgrp">' + grp('from', '시작') + grp('to', '종료') + '</div>' +
      '<div class="rmsg" id="rmsg" role="status" aria-live="polite"></div>' +
      '<div class="rf"><button class="btn" data-rclose>취소</button><button class="btn pri" data-rapply>적용</button></div>';
    document.body.appendChild(RP.el);
    RP.el.addEventListener('click', function (e) {
      if (e.target.closest('[data-rclose]')) { closeRange(true); return; }
      if (e.target.closest('[data-rapply]')) { applyRange(); return; }
      var q = e.target.closest('[data-q]');
      if (q) { quickRange(q.getAttribute('data-q')); return; }
      var o = e.target.closest('.ro');
      if (o) { var l = o.parentNode, ix = +o.getAttribute('data-i'); pickSet(l.getAttribute('data-side'), l.getAttribute('data-col'), ix); l.scrollTo({ top: ix * ROWH, behavior: 'smooth' }); }
    });
    RP.el.addEventListener('change', function (e) {   // 날짜로 이동(연/월/일 선택): 고른 날짜로 날짜 목록을 옮김
      var t = e.target; if (!t.classList || !t.classList.contains('rjump')) return;
      jumpChange(t.getAttribute('data-jump'), t.getAttribute('data-part'), +t.value);
    });
    RP.el.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') {   // 팝오버 안에서만 Tab 이동
        var fs = RP.el.querySelectorAll('button:not([disabled]), .rlist, select.rjump'), first = fs[0], last = fs[fs.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        return;
      }
      var l = e.target.classList && e.target.classList.contains('rlist') ? e.target : null; if (!l) return;
      var side = l.getAttribute('data-side'), col = l.getAttribute('data-col'), ix = RP[side][col], lastIx = l.children.length - 1;
      var nx = e.key === 'ArrowDown' ? ix + 1 : e.key === 'ArrowUp' ? ix - 1 : e.key === 'PageDown' ? ix + 5 : e.key === 'PageUp' ? ix - 5 : e.key === 'Home' ? 0 : e.key === 'End' ? lastIx : null;
      if (nx === null) return;
      e.preventDefault();
      nx = Math.max(0, Math.min(lastIx, nx));
      pickSet(side, col, nx); l.scrollTop = nx * ROWH;
    });
    RP.el.addEventListener('scroll', function (e) {   // 스크롤이 멈춘 자리의 값을 선택값으로
      var l = e.target; if (!l.classList || !l.classList.contains('rlist')) return;
      var ix = Math.max(0, Math.min(l.children.length - 1, Math.round(l.scrollTop / ROWH)));
      pickSet(l.getAttribute('data-side'), l.getAttribute('data-col'), ix);
    }, true);
    pickPaint(true);
    positionRangePop(true);
    var f1 = RP.el.querySelector('.rlist'); if (f1) f1.focus({ preventScroll: true });
  }
  function pickSet(side, col, ix) { var st = RP[side]; if (st[col] === ix) return; st[col] = ix; RP.note = ''; pickPaint(false); }
  function pickPaint(scroll) {
    ['from', 'to'].forEach(function (side) {
      var st = RP[side];
      RP.el.querySelectorAll('.rlist[data-side="' + side + '"]').forEach(function (l) {
        var col = l.getAttribute('data-col'), ix = st[col];
        Array.prototype.forEach.call(l.children, function (c, i) { c.classList.toggle('on', i === ix); c.setAttribute('aria-selected', i === ix ? 'true' : 'false'); });
        l.setAttribute('aria-activedescendant', 'rp-' + side + '-' + col + '-' + ix);
        if (scroll) l.scrollTop = ix * ROWH;
      });
      var ms = pickMs(side), jp = RP.el.querySelector('[data-jump="' + side + '"]');
      RP.el.querySelector('[data-sum="' + side + '"]').textContent = U.kdate(ms) + ' ' + U.hm(ms);
      jumpSync(side);
    });
    var ck = pickCheck(), msg = ck.err, bad = !!ck.err;
    if (!bad) {
      var span = ck.t - ck.f, dd = Math.floor(span / D), hh = Math.floor(span % D / H), mm = Math.round(span % H / MIN);
      msg = '선택 길이 ' + (dd ? dd + '일 ' : '') + (hh ? hh + '시간 ' : '') + (mm ? mm + '분 ' : '') + '· 간격 ' + stepLabel(autoStep(span)) + (ck.tRaw > ck.t ? ' · 종료는 현재 시각까지 적용됩니다' : '') + (RP.note ? ' · ' + RP.note : '');
    }
    var m = RP.el.querySelector('#rmsg'); m.textContent = msg; m.className = 'rmsg' + (bad ? ' bad' : '');
    RP.el.querySelector('[data-rapply]').disabled = bad;
  }
  /* 빠른 선택도 날짜로 넣습니다(오늘·어제·최근 30일). 끝이 오늘이면 적용 때 현재 시각까지로 잘립니다 */
  function quickRange(k) {
    var now = Date.now(), d0 = U.startOfDay(now), f, t = now;
    RP.note = '';
    if (k === 'today') f = d0;
    else if (k === 'yday') { f = U.dayShift(d0, -1); t = f; }
    else if (k === 'all') f = DATA_START;
    else f = U.dayShift(d0, -29);
    RP.from = pickState(f); RP.to = pickState(t);
    pickPaint(true);
  }
  function applyRange() {
    var ck = pickCheck(); if (ck.err) return;
    var key = RP.key;
    S[RK[key][0]] = 'custom'; S[RK[key][1]] = { from: ck.f, to: ck.t };
    closeRange(true); render();
  }
  /* restore: 열었던 버튼으로 포커스를 돌려줍니다(Esc·취소·적용). 바깥 클릭·화면 전환으로 닫힐 때는 돌려주지 않습니다 */
  function closeRange(restore) {
    if (!RP) return;
    var a = RP.anchor;
    if (RP.el.parentNode) RP.el.parentNode.removeChild(RP.el);
    a.setAttribute('aria-expanded', 'false');
    RP = null;
    if (restore && document.body.contains(a)) a.focus();
  }
  /* 버튼 바로 아래에 붙이고, 아래 공간이 모자라면 위로, 둘 다 모자라면(열 때만) 페이지를 스크롤해 버튼 아래 공간을 만든 뒤 붙임. 그래도 안 되면 화면 안으로 끼워 넣음 */
  function positionRangePop(fresh) {
    if (!RP) return;
    var a = RP.anchor.getBoundingClientRect(), w = RP.el.offsetWidth, h = RP.el.offsetHeight, gap = 6, mg = 12;
    if (fresh === true && a.bottom + gap + h + mg > innerHeight && a.top - gap - h < mg) {
      var dy = Math.min(a.bottom + gap + h + mg - innerHeight, Math.max(0, a.top - mg));
      if (dy > 0) { window.scrollBy({ top: dy, left: 0, behavior: 'instant' }); a = RP.anchor.getBoundingClientRect(); }
    }
    var left = Math.max(mg, Math.min(a.right - w, innerWidth - w - mg));
    var top = a.bottom + gap + h + mg <= innerHeight ? a.bottom + gap
      : a.top - gap - h >= mg ? a.top - gap - h
      : Math.max(mg, Math.min(a.bottom + gap, innerHeight - h - mg));
    var el = RP.el;
    el.style.position = 'fixed'; el.style.right = 'auto'; el.style.bottom = 'auto';
    el.style.left = left + 'px'; el.style.top = top + 'px';
    /* position:fixed 의 기준이 화면이 아닌 조상(transform·filter·backdrop-filter·contain 등)이 되면 계산한 좌표만큼 밀려 엉뚱한 곳(예: 아래 구석)에 뜸.
       실제로 그려진 위치와 목표 위치의 차이만큼 다시 보정해 어느 브라우저에서도 버튼에 붙여 띄움 */
    var r = el.getBoundingClientRect();
    if (Math.abs(r.width - el.offsetWidth) <= 1) {   // 확대/축소(zoom)로 크기가 달라 보이면 좌표계가 달라 보정하지 않음
      var dx = left - r.left, dy = top - r.top;
      if (Math.abs(dx) > 0.5) el.style.left = (left + dx) + 'px';
      if (Math.abs(dy) > 0.5) el.style.top = (top + dy) + 'px';
    }
  }
  function syncRangePop() { if (RP && !document.body.contains(RP.anchor)) closeRange(); }
  document.addEventListener('mousedown', function (e) { if (RP && !RP.el.contains(e.target) && !RP.anchor.contains(e.target)) closeRange(); });
  window.addEventListener('resize', positionRangePop);
  window.addEventListener('scroll', function (e) { if (RP && e.target && e.target.nodeType === 1 && RP.el.contains(e.target)) return; positionRangePop(); }, true);   // 팝오버 안 목록 스크롤은 위치를 다시 잡지 않음

  /* ── 차트 ── */
  function panelSvg(m, vals, N, times, W, Hh, showX, R) {
    var M = META[m], ok = vals.filter(function (v) { return v !== null; });
    if (ok.length < 2) return null;
    var T = CFG.thresholds[m];
    var lo = Math.min.apply(null, ok), hi = Math.max.apply(null, ok);
    if (T && hi > T.warn * 0.8) hi = Math.max(hi, T.alert * 1.05);
    if (hi - lo < M.minSpan) { var mid = (hi + lo) / 2; lo = mid - M.minSpan / 2; hi = mid + M.minSpan / 2; }
    var pd = (hi - lo) * 0.08; lo -= pd; hi += pd;
    var tk = U.ticks(lo, hi, Hh < 160 ? 2 : 4); lo = tk.list[0]; hi = tk.list[tk.list.length - 1];
    var pL = 48, pR = 12, pT = 8, pB = showX ? 24 : 6;
    var X = function (i) { return pL + i / (N - 1) * (W - pL - pR); };
    var Y = function (v) { return pT + (hi - v) / (hi - lo) * (Hh - pT - pB); };
    var tdec = tk.step < 1 ? 1 : 0;
    var s = '<svg width="' + W + '" height="' + Hh + '" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="' + esc(M.label + ' 추이') + '" style="display:block">';
    tk.list.forEach(function (v) {
      s += '<line x1="' + pL + '" x2="' + (W - pR) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '" stroke="var(--line)"/><text x="' + (pL - 6) + '" y="' + (Y(v) + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + U.fmt(v, tdec) + '</text>';
    });
    if (T) [['warn', 'var(--warn)'], ['alert', 'var(--alert)']].forEach(function (a) {
      var v = T[a[0]]; if (v >= lo && v <= hi) s += '<line x1="' + pL + '" x2="' + (W - pR) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '" stroke="' + a[1] + '" stroke-dasharray="4 4"/><text x="' + (W - pR - 2) + '" y="' + (Y(v) - 4).toFixed(1) + '" text-anchor="end" font-size="10" fill="' + a[1] + '">' + LOOK[a[0]].label + ' ' + U.fmt(v, 0) + '</text>';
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
    if (showX) {
      var xl = Math.min(W < 500 ? 3 : 6, N);
      for (var k = 0; k < xl; k++) {
        var idx = Math.round(k * (N - 1) / (xl - 1)), t = times[idx];
        s += '<text x="' + X(idx).toFixed(1) + '" y="' + (Hh - 6) + '" text-anchor="' + (k === 0 ? 'start' : k === xl - 1 ? 'end' : 'middle') + '" font-size="11" fill="var(--muted)">' + (R.xmode === 'hm' ? U.hm(t) : R.xmode === 'stamp' ? U.stamp(t) : R.xmode === 'ymd' ? U.ymd(t).slice(2) : U.md(t)) + '</text>';
      }
    }
    if (last >= 0) s += '<circle cx="' + X(last).toFixed(1) + '" cy="' + Y(vals[last]).toFixed(1) + '" r="4" fill="var(--primary)"/>';
    s += '</svg>';
    return { html: s, yOf: function (v) { return Y(v); }, pL: pL, pR: pR };
  }

  function drawChart(sel, now, X) {
    var ms = X.metrics || (X.metric === 'combo' ? sel.ms : [X.metric]);   // metrics 가 있으면 그 목록, 전체 보기는 이 센서가 가진 항목
    var combo = ms.length > 1;
    var R = rangeOf(X.range, X.custom, now);
    var to = R.to, from = R.from;
    var n = Math.floor((to - from) / R.step) + 1;
    X.title.textContent = sel.name + ' · ' + (combo ? (X.comboLabel || '전체 추이') : L(ms[0], sel.ms) + ' 추이');
    X.sub.textContent = (R.v === 'custom' ? U.kdate(from) + ' ' + U.hm(from) + ' – ' + U.kdate(to) + ' ' + U.hm(to) : U.stamp(from) + ' – ' + U.stamp(to)) + ' · ' + stepLabel(R.step) + ' 간격' + (combo ? ' · 마우스를 올리면 ' + ms.length + '개 그래프가 함께 움직입니다' : '');
    var host = X.host, W = Math.max(280, Math.floor(X.chartEl.clientWidth || 800));
    /* 직접 지정 구간은 그룹 키에 from·to 를 넣어, 새 구간을 부르는 동안 이전 구간의 데이터가 새 제목 아래 그려지지 않게 합니다 */
    var gk = R.v === 'custom' ? [R.v, from, to] : [R.v];
    var srs = ms.map(function (m) { return store.series([sel.id, m].concat(gk).join('|'), { sensorId: sel.id, metric: m, from: from, to: to, stepMs: R.step }, n); });
    chartDatas[X.key] = null;
    if (srs.some(function (x) { return !x; })) { host.innerHTML = '<div class="empty" style="padding:120px 0">불러오는 중…</div>'; X.stats.innerHTML = ''; return; }
    if (srs.some(function (x) { return x.error; })) { host.innerHTML = '<div class="empty" style="padding:120px 0">데이터를 불러오지 못했습니다. 잠시 후 다시 시도합니다.</div>'; X.stats.innerHTML = ''; return; }
    var endL = endLabel(R, now);
    var N = srs[0].n, times = [];
    for (var i = 0; i < N; i++) times.push(srs[0].from + i * srs[0].stepMs);
    var Hp = combo ? 118 : (X.h || 340), html = '', built = [];
    ms.forEach(function (m, k) {
      var vals = srs[k].vals, M = META[m], showX = k === ms.length - 1;
      var ps = panelSvg(m, vals, N, times, W, combo && !showX ? Hp : (combo ? Hp + 18 : Hp), showX, R);
      var cur = vals[vals.length - 1];
      var head = combo ? '<div class="ph"><span>' + L(m, sel.ms) + ' <small>' + M.unit + '</small></span><b class="num">' + (cur === null ? (endL === '현재' ? '수신 없음' : '기록 없음') : endL + ' ' + U.fmt(cur, M.dec) + M.unit) + '</b></div>' : '';
      html += '<div class="cpanel" data-k="' + k + '" style="margin-bottom:' + (combo ? 8 : 0) + 'px">' + head + (ps ? ps.html : '<div class="empty" style="padding:' + (combo ? 30 : 120) + 'px 0">이 기간에 받은 기록이 없습니다.</div>') +
        '<div class="vline" style="top:' + (combo ? 22 : 8) + 'px;bottom:' + (showX ? 24 : 6) + 'px"></div><div class="tip"></div></div>';
      built.push({ ps: ps, vals: vals, metric: m, headOff: combo ? 22 : 0 });
    });
    host.innerHTML = html;
    var els = host.querySelectorAll('.cpanel'), pan = [];
    built.forEach(function (b, k) {
      if (!b.ps) return;
      pan.push({ vals: b.vals, metric: b.metric, vl: els[k].querySelector('.vline'), tip: els[k].querySelector('.tip'), yOf: (function (b) { return function (v) { return b.ps.yOf(v) + b.headOff; }; })(b) });
    });
    if (!pan.length) { X.stats.innerHTML = ''; return; }
    chartDatas[X.key] = { n: N, times: times, span: R.ms, tipHm: R.tipHm, tipYmd: R.xmode === 'ymd', padL: 48, padR: 12, panels: pan };
    if (combo) { X.stats.innerHTML = ''; return; }
    var xm = X.metric && META[X.metric] ? X.metric : ms[0];   // 단일 항목(metrics:[하나])이면 그 항목
    var vals = srs[0].vals, M0 = META[xm], T = CFG.thresholds[xm];
    var ok = vals.filter(function (v) { return v !== null; });
    var cur0 = vals[vals.length - 1];
    var over = T ? vals.filter(function (v) { return v !== null && v >= T.alert; }).length : null;
    X.stats.innerHTML = '<div><span>' + endL + '</span><b class="num">' + (cur0 === null ? (endL === '현재' ? '수신 없음' : '기록 없음') : U.fmt(cur0, M0.dec) + ' ' + M0.unit) + '</b></div><div><span>평균</span><b class="num">' + U.fmt(ok.reduce(function (a, b) { return a + b; }, 0) / ok.length, M0.dec) + ' ' + M0.unit + '</b></div><div><span>최고</span><b class="num">' + U.fmt(Math.max.apply(null, ok), M0.dec) + ' ' + M0.unit + '</b></div>' + (over === null ? '' : '<div><span>경고 구간</span><b class="num">' + over + '개</b></div>');
  }

  /* ── CCTV ── */
  function camStream(c) {
    var s = c && c.stream;
    if (!s || !s.url) return { kind: 'none' };
    if (s.type === 'hls') return { kind: 'video', url: streamUrl(s.url), auth: !!s.auth };
    if (s.type === 'image') return { kind: 'img', url: s.url + (s.url.indexOf('?') < 0 ? '?' : '&') + 't=' + Math.floor(Date.now() / CFG.stream.snapshotRefreshMs) };
    return { kind: 'img', url: s.url };
  }
  var videoKey = null, videoEl = null, hls = null;
  /* CCTV 로그인 상태: li = null(확인 전) / true / false. checked = 이번에 CCTV 탭에 들어와 status 를 조회했는지 */
  var cctvA = { li: null, busy: false, checked: false };
  /* 영상·로그인 중계 기본주소: CFG.cctvBase > rest base 의 끝 /api 를 /cctv 로 바꾼 값. mock 이거나 /api 로 끝나지 않으면 null */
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
  function cctvLost() { cctvA.li = false; stopVideo(); tilesStopAll(); render(); }
  function cctvLogin(e) {
    e.preventDefault();
    var u = $('lgUser').value.trim(), p = $('lgPass').value, err = $('lgErr'), btn = $('lgBtn');
    if (!u || !p) { err.textContent = 'ID와 비밀번호를 입력하세요'; return; }
    btn.disabled = true; err.textContent = '';
    fetch(cctvBase() + '/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: u, pass: p }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok && d.ok, d: d }; }); })
      .then(function (x) {
        if (x.ok) { cctvA.li = true; cctvArm(x.d.expiresIn); render(); return; }
        err.textContent = x.d.error || '로그인하지 못했습니다'; btn.disabled = false; $('lgPass').value = '';
      }).catch(function () { err.textContent = '서버에 연결하지 못했습니다'; btn.disabled = false; });
  }
  function cctvLogout() {
    clearTimeout(cctvTimer); cctvMark(false); var b = cctvBase(); cctvA.li = false; stopVideo(); tilesStopAll(); render();
    if (b) fetch(b + '/logout', { method: 'POST', credentials: 'same-origin' }).catch(function () {});
  }
  function loginHtml() {
    var f = 'height:32px;width:160px;border:1px solid var(--line);border-radius:var(--radius-control);background:var(--card);color:var(--fg);padding:0 10px;font:inherit';
    return '<div class="cam off" style="overflow:auto"><form id="lgForm" style="display:flex;flex-direction:column;align-items:center;gap:6px">' +
      '<b>CCTV 로그인</b><input id="lgUser" name="username" autocomplete="username" placeholder="ID" aria-label="ID" style="' + f + '">' +
      '<input id="lgPass" name="password" type="password" autocomplete="current-password" placeholder="비밀번호" aria-label="비밀번호" style="' + f + '">' +
      '<button type="submit" class="btn pri" id="lgBtn">로그인</button><span id="lgErr" role="alert" style="font-size:12px;color:var(--alert)"></span></form><p class="lgcontact" style="position:absolute;left:0;right:0;bottom:16px;margin:0;font-size:12px;line-height:1.6;color:var(--muted);text-align:center">문제가 발생했을 시, 관리자에게 문의해 주세요.</p></div>';
  }
  function stopVideo() {   // 카메라 접속이 끊기도록 재생을 멈추고 video 를 치웁니다
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    videoKey = null; videoEl = null;
    var v = $('camView').querySelector('video');
    if (v) { v.pause(); v.removeAttribute('src'); v.load(); $('camView').innerHTML = ''; }
  }
  /* 2026-12-16: CCTV 탭 = 9분할(기본) / 출입 현황 두 보기.
   * 2026-12-16 저녁: 9분할·미니맵 칸은 로그인한 뒤 실시간 영상(HLS)을 재생합니다. 로그인 전에는 지금처럼 '로그인 필요' 안내만 보입니다.
   * 칸 HTML 은 내용이 바뀔 때만 다시 만들어지므로(setWall) 1초마다 다시 그려도 영상이 끊기지 않습니다. 선택 표시(sel)는 HTML 밖에서 붙입니다. */
  function wallHtml(cams, mini, cam) {
    var out = [], i;
    for (i = 0; i < Math.max(9, cams.length); i++) {
      var c = cams[i];
      if (!c) { out.push('<span class="wc empty" aria-hidden="true"></span>'); continue; }
      var th = camThumb(c), pending = camPending(c), live = popLive(c) && cctvA.li === true;
      var frost = !live && !th && popLive(c) && c.stream.auth && cctvA.li === false;   // 로그인 전: 칸은 비워 두고 격자 전체를 유리 막으로 덮음
      out.push('<button type="button" class="wc" ' + (mini ? 'data-mini="' : 'data-wall="') + esc(c.id) + '" aria-label="' + esc(c.id) + (mini ? ' 영상 보기' : ' 크게 보기') + '">' +
        '<span class="wl">' + esc(c.id) + '</span>' +
        (live ? '<video muted autoplay playsinline disablepictureinpicture></video>' : (th ? '<img src="' + esc(th) + '" alt="" onerror="this.remove()">' : '')) +
        '<span class="wn">' + (live || th || frost ? '' : esc(camNoThumb(c, pending))) + '</span></button>');
    }
    return out.join('');
  }
  /* 칸 실시간 영상 관리: 칸마다 hls 인스턴스 하나. 화면에서 빠진 칸, 다른 보기, 다른 탭, 숨겨진 페이지, 크게 보기 팝업이 열렸을 때 모두 정리합니다. */
  var tiles = [], tilesPaused = false;
  function tileStop(t) {
    t.dead = true;
    if (t.hls) { try { t.hls.destroy(); } catch (e) {} t.hls = null; }
    var v = t.v; if (v) { v.onerror = null; try { v.pause(); } catch (e) {} v.removeAttribute('src'); try { v.load(); } catch (e) {} }
  }
  function tilesStopAll() { tiles.forEach(tileStop); tiles = []; }
  function tileThumbFallback(t, c) {   // 재생하지 못하는 칸은 1분 정지 화면으로 대신 보여 줌
    var cell = t.v && t.v.parentNode; if (!cell || !c) return;
    var src = camThumb(c); if (!src || cell.querySelector('img.tfb')) return;
    var im = document.createElement('img'); im.className = 'tfb'; im.alt = ''; im.onerror = function () { im.remove(); }; im.src = src;
    cell.insertBefore(im, t.v); t.v.style.visibility = 'hidden';
  }
  function tileStart(t, cams) {
    var c = cams.filter(function (x) { return x.id === t.id; })[0]; if (!c) return;
    var url = streamUrl(c.stream.url), v = t.v;
    t.dead = false;
    loadHls(function () {
      if (t.dead || tiles.indexOf(t) < 0) return;
      if (g.Hls && g.Hls.isSupported()) {
        var h = new g.Hls({ lowLatencyMode: true, backBufferLength: 0, maxBufferLength: 6, liveSyncDurationCount: 3 });
        t.hls = h;
        h.on(g.Hls.Events.ERROR, function (ev, d) {
          if (t.dead) return;
          if (d && d.response && d.response.code === 401) { tilesStopAll(); cctvLost(); return; }
          if (d && d.fatal) {
            var codec = /Codec|codec|fragParsing|bufferAppend/.test(String(d.details || ''));
            camNote(v, codec ? '이 브라우저는 이 영상 형식(H.265)을 재생하지 못합니다' : '영상을 불러오지 못했습니다');
            tileThumbFallback(t, c);
            if (!codec && (t.retry = (t.retry || 0) + 1) <= 3) { setTimeout(function () { if (!t.dead && tiles.indexOf(t) >= 0 && !document.hidden) { try { h.destroy(); } catch (e) {} t.hls = null; camNote(v, null); tileStart(t, cams); } }, 5000 * t.retry); }
            else { try { h.stopLoad(); } catch (e) {} }
          }
        });
        h.on(g.Hls.Events.FRAG_BUFFERED, function () { if (!t.dead) { t.retry = 0; camNote(v, null); } });
        h.loadSource(url); h.attachMedia(v); v.play().catch(function () {});
      } else if (v.canPlayType('application/vnd.apple.mpegurl')) { v.src = url; v.play().catch(function () {}); }
      else { camNote(v, '이 브라우저는 실시간 영상(HLS)을 지원하지 않습니다.'); tileThumbFallback(t, c); }
    });
  }
  function tilesSync(container, cams) {   // container 안의 video 칸에 맞춰 시작·정리. 다른 컨테이너의 칸은 모두 정리
    var keep = [], want = [], i;
    var vids = (container && !tilesPaused && !document.hidden && !S.big) ? container.querySelectorAll('video') : [];
    for (i = 0; i < vids.length; i++) want.push(vids[i]);
    tiles.forEach(function (t) { if (want.indexOf(t.v) >= 0 && t.v.isConnected) keep.push(t); else tileStop(t); });
    tiles = keep;
    want.forEach(function (v) {
      if (tiles.some(function (t) { return t.v === v; })) return;
      var cell = v.closest('[data-wall],[data-mini]'), id = cell && (cell.getAttribute('data-wall') || cell.getAttribute('data-mini'));
      var t = { v: v, id: id, hls: null, dead: false }; tiles.push(t); tileStart(t, cams);
    });
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) tilesStopAll(); else if (window.caveDash) render(); });
  window.addEventListener('pagehide', function () { tilesStopAll(); });
  function setWall(el, html) { if (el.__h !== html) { el.innerHTML = html; el.__h = html; } }
  function drawCctv(cam, cams, acc, now) {
    if (!S.cctvSeen) { S.cctvSeen = true; S.cctvAcc = !!S.cctvWantAcc; }   // 탭에 새로 들어오면 9분할부터(상세 링크로 온 경우만 출입 현황)
    S.cctvWantAcc = false;   // 탭에 새로 들어오면 9분할부터
    var accMode = !!S.cctvAcc && !!cam;
    $('cctvWallView').hidden = accMode; $('cctvAccView').hidden = !accMode;
    $('cctvMode').hidden = false;
    $('cctvToAcc').hidden = accMode; $('cctvToGrid').hidden = !accMode;
    $('cctvToAcc').onclick = function () { S.cctvAcc = true; if (cams.length) S.cam = cams[0].id; render(); };   // 출입 현황 보기는 CCTV0부터
    $('cctvToGrid').onclick = function () { S.cctvAcc = false; render(); };
    if (!accMode) {   // 9분할: 칸마다 실시간 영상(로그인 뒤)
      stopVideo();
      $('camTitle').hidden = true; $('cctvCardHd').classList.add('nohd');   // 카드 안 'CCTV' 제목은 지우고 안내 문구만 남김
      if (!cctvA.checked) { cctvA.checked = true; cctvCheck(); }
      $('camTitle').textContent = 'CCTV';
      $('accNote').textContent = '칸을 누르면 영상이 크게 보입니다' + (source.isMock ? ' · 수치는 예시' : '');
      setWall($('camWall'), wallHtml(cams, false, cam));
      tilesSync($('camWall'), cams);
      $('camWall').onclick = function (e) {
        var b = e.target.closest('[data-wall]'); if (!b) return;
        var id = b.getAttribute('data-wall'), c = cams.filter(function (x) { return x.id === id; })[0];
        if (c && popLive(c) && cctvA.li === true) { S.cam = id; openBig(id, b); }
        else { var f = $('wallLogin').querySelector('input'); if (f) f.focus(); }
      };
      var wl = $('wallLogin'), needLogin = cams.some(function (c) { return c.stream && c.stream.type === 'hls' && c.stream.auth; }) && cctvA.li === false;
      wl.hidden = !needLogin;
      $('camWall').parentNode.classList.toggle('locked', needLogin);
      if (needLogin) { if (!wl.querySelector('#lgForm')) { wl.innerHTML = loginHtml(); $('lgForm').onsubmit = cctvLogin; } }
      else if (wl.innerHTML) wl.innerHTML = '';
      return;
    }
    $('camTitle').hidden = false; $('cctvCardHd').classList.remove('nohd');
    if (!cctvA.checked) { cctvA.checked = true; cctvCheck(); }   // CCTV 탭에 들어올 때마다 로그인 상태를 한 번 조회
    $('accNote').textContent = '출입 판정: base 방식' + (source.isMock ? ' · 수치는 예시' : '');
    setWall($('camMini'), wallHtml(cams, true, cam));
    $('camMini').classList.toggle('frost', cams.some(function (c) { return c.stream && c.stream.type === 'hls' && c.stream.auth; }) && cctvA.li === false);
    Array.prototype.forEach.call($('camMini').querySelectorAll('[data-mini]'), function (b) {   // 선택 표시는 HTML 밖에서(다시 그릴 때 영상이 끊기지 않게)
      var on = !!cam && b.getAttribute('data-mini') === cam.id; b.classList.toggle('sel', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    tilesSync($('camMini'), cams);
    $('camMini').onclick = function (e) { var b = e.target.closest('[data-mini]'); if (b) { S.cam = b.getAttribute('data-mini'); render(); } };
    $('camTitle').textContent = cam ? camName(cam) + ' · 출입 현황' : 'CCTV · 출입 현황';
    if (!cam) {   // 등록된 카메라가 없을 때(예: CCTV 연동 전 REST 서버)의 빈 상태
      stopVideo();
      $('camView').innerHTML = '<div class="cam off"><b>연결된 CCTV가 없습니다</b><span>카메라가 서버 설정에 등록되면 영상과 출입 기록이 여기에 표시됩니다.</span></div>';
      $('camStats').innerHTML = ''; $('hourSum').textContent = ''; $('hourLegend').innerHTML = ''; $('hourNote').textContent = '';
      $('hours').innerHTML = '<div class="empty">출입 기록이 없습니다.</div>'; $('log').innerHTML = '<tr><td colspan="4" class="empty">출입 기록이 없습니다.</td></tr>';
      return;
    }
    var st = camStream(cam), view = $('camView'), pending = camPending(cam);
    if (pending) {   // 16:9 영상 자리만 비워 둡니다. 나중에 stream URL 이 오면 아래 img/video 분기가 그대로 재생합니다
      stopVideo();
      view.innerHTML = '<div class="cam wait"><b>연결 전</b><span>영상이 연결되면 여기에 표시됩니다</span></div>';
    } else if (cam.online && st.kind === 'img') {
      var img = view.querySelector('img');
      if (!img) view.innerHTML = '<div class="cam"><img alt="' + esc(camName(cam)) + ' 카메라 화면"><span class="live"><i></i>LIVE <span id="liveT"></span></span></div>';
      img = view.querySelector('img'); if (img.getAttribute('src') !== st.url) img.setAttribute('src', st.url);
      $('liveT').textContent = U.hm(now);
    } else if (cam.online && st.kind === 'video' && st.url && st.auth && !cctvA.li) {   // 로그인 전: 영상은 요청하지 않고 로그인 폼만
      stopVideo();
      if (cctvA.li === null) view.innerHTML = '<div class="cam wait"><b>확인 중</b></div>';
      else if (!view.querySelector('#lgForm')) { view.innerHTML = loginHtml(); $('lgForm').onsubmit = cctvLogin; }
    } else if (cam.online && st.kind === 'video' && st.url) {
      if (!view.querySelector('video')) {
        view.innerHTML = '<div class="cam"><video autoplay muted playsinline></video><span class="live"><i></i>LIVE</span>' + bigBtn('') +
          (st.auth ? '<button type="button" class="btn sm" id="cctvOut" style="position:absolute;top:8px;left:8px;background:rgba(15,23,42,.8);color:#fff">로그아웃</button>' : '') + '</div>';
        if (st.auth) $('cctvOut').onclick = cctvLogout;
      }
      attachVideo(view.querySelector('video'), st.url);
    } else {
      stopVideo(); var retried = view.getAttribute('data-r') === '1';
      view.innerHTML = '<div class="cam off"><b>' + (cam.online ? '영상 주소가 설정되지 않았습니다' : '카메라 연결 끊김') + '</b><span>' + esc(camName(cam)) + (cam.lastSeen && !cam.online ? ' · 마지막 수신 ' + U.hm(cam.lastSeen) : '') + (needCheck(cam) ? ' · 위치 확인 필요' : '') + '</span>' +
        (cam.online ? '' : '<button class="btn" id="retry">다시 연결</button>') + (retried ? '<span style="font-size:12px">응답이 없습니다. 카메라 전원과 네트워크를 확인하세요.</span>' : '') + '</div>';
      var rb = $('retry'); if (rb) rb.onclick = function () { store.retryCamera(cam.id).then(function () { $('camView').setAttribute('data-r', '1'); render(); }); };
    }
    var evs = (!pending && cam.online) ? store.events.filter(function (e) { return e.cam === cam.id; }) : [];
    var lastE = evs[evs.length - 1];
    var inN = evs.filter(function (e) { return e.dir === 'in'; }).length, outN = evs.length - inN;
    $('camStats').innerHTML = [['오늘 입장', pending ? '데이터 없음' : (cam.online ? inN + '명' : '—')], ['오늘 퇴장', pending ? '데이터 없음' : (cam.online ? outN + '명' : '—')], ['마지막 출입', pending ? '데이터 없음' : (lastE ? U.hm(lastE.t) + ' ' + (lastE.dir === 'in' ? '입장' : '퇴장') : '—')]]
      .map(function (a) { return '<div><span>' + a[0] + '</span><b class="num">' + a[1] + '</b></div>'; }).join('');
    drawHours(cam, evs, now);
    var rows = evs.slice(-10).reverse();
    $('log').innerHTML = rows.length ? rows.map(function (e) {
      return '<tr><td class="num">' + U.hms(e.t) + '</td><td>' + esc(camName(cam)) + '</td><td class="num">ID ' + esc(e.id) + '</td><td>' + (e.dir === 'in' ? '<span style="color:var(--primary);font-weight:600">↑ 입장</span>' : '↓ 퇴장') + '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="empty">' + (pending ? '데이터 없음' : (cam.online ? '출입 기록이 없습니다.' : '연결이 끊긴 ' + (cam.lastSeen ? U.hm(cam.lastSeen) : '') + ' 이후 기록이 없습니다.')) + '</td></tr>';
  }
  /* 시간대별 출입 꺾은선 그래프: 가로축은 08~19시(1시간 단위) 고정, 입장(초록)은 왼쪽 축, 퇴장(빨강)은 오른쪽 축.
   * 각 시간대의 '시 정각 ~ 59분' 출입 이벤트를 모아 센 값입니다. 아직 오지 않은 시간대는 점을 찍지 않습니다. */
  var HR0 = 8, HR1 = 19, hoursData = null;
  function nice4(mx) {   // 눈금 4칸으로 나뉘는 보기 좋은 최대값 (두 축의 가로선을 맞추기 위해 칸 수를 같게)
    var raw = Math.max(1, mx / 4), exp = Math.floor(Math.log10(raw)), f = raw / Math.pow(10, exp);
    var step = ([1, 2, 3, 4, 5, 6, 8, 10].filter(function (c) { return c >= f - 1e-9; })[0]) * Math.pow(10, exp);
    return { step: step, top: step * 4 };
  }
  function drawHours(cam, evs, now) {
    var host = $('hours'), d0 = U.startOfDay(now), curH = U.hour(now), pts = [], outside = 0;
    var blank = camPending(cam) || !cam.online;   // 연결 전·끊김은 8–19시 축 틀만 두고, 0명처럼 보이는 선은 그리지 않습니다
    for (var h = HR0; h <= HR1; h++) {
      var a = d0 + h * H, iN = 0, oN = 0;
      if (!blank) evs.forEach(function (e) { if (e.t >= a && e.t < a + H) { if (e.dir === 'in') iN++; else oN++; } });
      pts.push({ h: h, i: (blank || h > curH) ? null : iN, o: (blank || h > curH) ? null : oN });
    }
    evs.forEach(function (e) { var hh = U.hour(e.t); if (hh < HR0 || hh > HR1) outside++; });
    var bi = null, bo = null;
    pts.forEach(function (x) { if (x.i !== null) { if (!bi || x.i > bi.i) bi = x; if (!bo || x.o > bo.o) bo = x; } });
    var sums = [];   // 최대가 0명인 쪽은 문장에서 뺍니다
    if (bi && bi.i > 0) sums.push('입장은 ' + bi.h + '시(' + bi.i + '명)');
    if (bo && bo.o > 0) sums.push('퇴장은 ' + bo.h + '시(' + bo.o + '명)');
    $('hourSum').textContent = '시간대별 출입 · ' + (blank ? '데이터 없음' : (sums.length ? sums.join(', ') + '에 가장 많았습니다.' : '오늘 출입 기록이 아직 없습니다.'));
    $('hourLegend').innerHTML = '<span><i class="lg" style="background:var(--ok)"></i>입장 (왼쪽 축)</span><span><i class="lg" style="background:var(--alert)"></i>퇴장 (오른쪽 축)</span>';
    $('hourNote').textContent = blank ? '' : ((curH >= HR0 && curH <= HR1 ? curH + '시는 ' + U.hm(now) + '까지 집계 (속이 빈 점). ' : '') + (outside ? HR0 + '시 이전·' + HR1 + '시 이후 출입 ' + outside + '건은 그래프에 표시하지 않습니다.' : ''));
    var W = Math.max(280, Math.floor(host.clientWidth || 440)), Hh = 240, pL = 40, pR = 40, pT = 8, pB = 24;
    var li = nice4(Math.max.apply(null, pts.map(function (x) { return x.i || 0; }))), lo = nice4(Math.max.apply(null, pts.map(function (x) { return x.o || 0; })));
    var X = function (k) { return pL + k / (pts.length - 1) * (W - pL - pR); };
    var YI = function (v) { return pT + (li.top - v) / li.top * (Hh - pT - pB); }, YO = function (v) { return pT + (lo.top - v) / lo.top * (Hh - pT - pB); };
    var s = '<svg width="' + W + '" height="' + Hh + '" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="시간대별 입장·퇴장 추이" style="display:block">';
    for (var k = 0; k <= 4; k++) {
      var y = (pT + k / 4 * (Hh - pT - pB)).toFixed(1);
      s += '<line x1="' + pL + '" x2="' + (W - pR) + '" y1="' + y + '" y2="' + y + '" stroke="var(--line)"/>' +
        '<text x="' + (pL - 6) + '" y="' + (+y + 4) + '" text-anchor="end" font-size="11" fill="var(--ok)">' + U.fmt(li.step * (4 - k), 0) + '</text>' +
        '<text x="' + (W - pR + 6) + '" y="' + (+y + 4) + '" text-anchor="start" font-size="11" fill="var(--alert)">' + U.fmt(lo.step * (4 - k), 0) + '</text>';
    }
    pts.forEach(function (x, j) { if (W < 400 && j % 2) return; s += '<text x="' + X(j).toFixed(1) + '" y="' + (Hh - 6) + '" text-anchor="middle" font-size="11" fill="var(--muted)">' + x.h + '시</text>'; });
    [['i', YI, 'var(--ok)'], ['o', YO, 'var(--alert)']].forEach(function (a) {
      var d = '', pen = false;
      pts.forEach(function (x, j) { if (x[a[0]] === null) { pen = false; return; } d += (pen ? 'L' : 'M') + X(j).toFixed(1) + ' ' + a[1](x[a[0]]).toFixed(1) + ' '; pen = true; });
      if (d) s += '<path d="' + d + '" fill="none" stroke="' + a[2] + '" stroke-width="2" stroke-linejoin="round"/>';
      pts.forEach(function (x, j) {
        if (x[a[0]] === null) return;
        s += '<circle cx="' + X(j).toFixed(1) + '" cy="' + a[1](x[a[0]]).toFixed(1) + '" r="4" fill="' + (x.h === curH ? 'var(--card)' : a[2]) + '" stroke="' + a[2] + '" stroke-width="2"/>';
      });
    });
    s += '</svg><div class="vline"></div><div class="tip"></div>';
    hoursData = { W: W, pL: pL, pR: pR, pts: pts, yi: YI, yo: YO };
    if (host.getAttribute('data-sig') !== s) { host.innerHTML = s; host.setAttribute('data-sig', s); }   // 값이 그대로면 다시 그리지 않아 마우스 안내가 깜빡이지 않습니다
  }
  function hoverHours(e, host) {
    var d = hoursData; if (!d) return;
    var rc = host.getBoundingClientRect(), plotL = d.pL, plotR = rc.width - d.pR;
    var f = Math.max(0, Math.min(1, (e.clientX - rc.left - plotL) / (plotR - plotL)));
    var j = Math.round(f * (d.pts.length - 1)), x = plotL + j / (d.pts.length - 1) * (plotR - plotL), p = d.pts[j];
    var vl = host.querySelector('.vline'), tip = host.querySelector('.tip');
    if (!vl || p.i === null) { hideHours(); return; }
    vl.style.display = 'block'; vl.style.left = x + 'px';
    tip.style.display = 'block'; tip.style.left = x + 'px'; tip.style.top = Math.min(d.yi(p.i), d.yo(p.o)) + 'px';
    tip.textContent = p.h + '시 · 입장 ' + p.i + '명 · 퇴장 ' + p.o + '명';
  }
  function hideHours() { var h = $('hours'), vl = h.querySelector('.vline'), tip = h.querySelector('.tip'); if (vl) vl.style.display = 'none'; if (tip) tip.style.display = 'none'; }

  /* ── 수신 간격(분): 서버 /history 를 1분 격자(서버 최소 step)로 최근 24시간 조회해,
   * 값이 있는 구간들의 시각 차이(연속한 두 구간 사이)의 중앙값을 씁니다. 기록이 2개 미만이면 null.
   * 1분 격자보다 촘촘한 간격(예: 15초)은 구분할 수 없어 1분으로 나옵니다. ── */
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

  /* ── 수위 탭 (S4: 수위·전기전도도). 센서 설정은 config.metricSensors ── */
  function drawWater(list, now) {
    if (curPage() !== 'water') return;
    var s = list.filter(function (x) { return x.ms.indexOf('level') >= 0 || x.ms.indexOf('ec') >= 0; })[0];
    $('wBody').hidden = !s; $('wEmpty').hidden = !!s;
    syncRange($('wRange'), 'data-r', 'water');
    if (!s) { $('wKpis').innerHTML = ''; return; }
    var kpi = function (l, v, u, t) { return '<div class="card kpi"><div class="l">' + l + '</div><div class="v">' + v + '<small>' + u + '</small></div><div class="s">' + t + '</div></div>'; };
    var rx = s.key === 'off' ? (s.ts ? U.hm(s.ts) + ' 이후 수신 없음' : '수신 기록 없음') : U.hms(s.ts) + ' 수신';
    var wms = ['level', 'ec'].filter(function (m) { return s.ms.indexOf(m) >= 0; });   // 센서가 실제로 가진 항목만 (D5)
    var rc = store.reception(s.id, now);
    $('wKpis').innerHTML = wms.map(function (m) { return kpi(META[m].label + ' · ' + s.name, U.fmt(s[m], META[m].dec), META[m].unit, rx); }).join('') +
      /* 상태 카드는 값 판정(co2·라돈 기준)이 아니라 수신 여부만 보여 줍니다 */
      '<div class="card kpi rxkpi"><div class="rxmain"><div class="l">' + s.name + ' 수신 상태</div><div class="v">' + (rc.ok ? '수신 중' : '수신 없음') + '</div><div class="s">' + (rc.ts ? '마지막 수신 ' + U.hms(rc.ts) : '수신 기록 없음') + '</div></div>' +
      /* 오른쪽: 실제 데이터 시각으로 계산한 수신 간격(분) */
      (function () { var iv = rxIntervalMin(s.id, wms[0], now); return '<div class="rxside"><div class="l">수신 간격</div><div class="v num">' + (iv === null ? '—' : fmtMin(iv)) + '<small>분</small></div></div>'; })() + '</div>';
    var cm = wms.length > 1 ? META.level.label + ' · ' + META.ec.label + ' 추이' : META[wms[0]].label + ' 추이';
    drawChart(s, now, { key: 'water', chartEl: $('wChart'), host: $('wHost'), title: $('wTitle'), sub: $('wSub'), stats: $('wStats'), metrics: wms, range: S.wr, custom: S.wcustom, comboLabel: cm });
    /* 센서 이름·항목·단위는 config 와 META 에서 가져옵니다. 필드·단위가 임시값(metricFields.provisional)이면 그 사실도 알립니다 */
    var mf = CFG.metricFields || {}, prov = wms.some(function (m) { return mf[m] && mf[m].provisional; });
    var info = s.name + ' 구역 · ' + wms.map(function (m) { return META[m].label + ' ' + META[m].unit; }).join(', ') + (prov ? ' · 서버 필드·단위는 임시값이며 DB 연결 후 확정합니다' : '');
    var cur = $('wSub').textContent;
    if (cur.indexOf(info) < 0) $('wSub').textContent = cur ? cur + ' · ' + info : info;   // drawChart 가 매 렌더에 문구를 새로 쓰므로 중복해서 붙지 않음
  }

  /* 라돈 탭: 수위 탭과 같은 구조(현재값 카드 + 수신 상태 + 기간 선택 그래프 + 내보내기). 라돈은 S6 에만 있습니다 */
  function drawRadon(list, now) {
    if (curPage() !== 'radon') return;
    var s = list.filter(function (x) { return x.ms.indexOf('radon') >= 0; })[0];
    $('rBody').hidden = !s; $('rEmpty').hidden = !!s;
    syncRange($('rRange'), 'data-r', 'radon');
    if (!s) { $('rKpis').innerHTML = ''; return; }
    var kpi = function (l, v, u, t) { return '<div class="card kpi"><div class="l">' + l + '</div><div class="v">' + v + '<small>' + u + '</small></div><div class="s">' + t + '</div></div>'; };
    var rx = s.key === 'off' ? (s.ts ? U.hm(s.ts) + ' 이후 수신 없음' : '수신 기록 없음') : U.hms(s.ts) + ' 수신';
    var lv = s.key === 'off' ? null : s.lv.radon, th = CFG.thresholds.radon || {};
    var rc = store.reception(s.id, now);
    var rms = ['radon', 'rtemp', 'rhum'].filter(function (m) { return s.ms.indexOf(m) >= 0; });
    $('rKpis').innerHTML = kpi(META.radon.label + ' · ' + s.name, U.fmt(s.radon, META.radon.dec), META.radon.unit, (lv && lv !== 'ok' ? pill(lv) + ' ' : '') + rx) +
      rms.filter(function (m) { return m !== 'radon'; }).map(function (m) { return kpi(META[m].label + ' · ' + s.name, U.fmt(s[m], META[m].dec), META[m].unit, rx); }).join('') +
      '<div class="card kpi rxkpi"><div class="rxmain"><div class="l">' + s.name + ' 수신 상태</div><div class="v">' + (rc.ok ? '수신 중' : '수신 없음') + '</div><div class="s">' + (rc.ts ? '마지막 수신 ' + U.hms(rc.ts) : '수신 기록 없음') + '</div></div>' +
      (function () { var iv = rxIntervalMin(s.id, 'radon', now); return '<div class="rxside"><div class="l">수신 간격</div><div class="v num">' + (iv === null ? '—' : fmtMin(iv)) + '<small>분</small></div></div>'; })() + '</div>';
    drawChart(s, now, { key: 'radon', chartEl: $('rChart'), host: $('rHost'), title: $('rTitle'), sub: $('rSub'), stats: $('rStats'), metrics: rms, range: S.rr, custom: S.rcustom, comboLabel: rms.map(function (m) { return META[m].label; }).join(' · ') + ' 추이' });
    var info = s.name + ' 구역 · ' + rms.map(function (m) { return META[m].label + ' ' + META[m].unit; }).join(', ') + (th.warn ? ' · 주의 ' + th.warn + ' / 경고 ' + th.alert + ' ' + META.radon.unit : '');
    var cur = $('rSub').textContent;
    if (cur.indexOf(info) < 0) $('rSub').textContent = cur ? cur + ' · ' + info : info;
  }

  /* hls.js: 같은 서버의 js/vendor 를 먼저, 실패하면 CDN */
  function loadHls(cb) {
    if (g.Hls) return cb();
    var srcs = ['js/vendor/hls.min.js', 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js'], i = 0;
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
  function playHls(el, url, hold, onLost, setInst) {   // hold(): 이 재생이 아직 유효한가. setInst(h): 만든 hls 인스턴스를 호출한 쪽에 넘김(나중에 destroy)
    camNote(el, null);
    var inst = null, nat = !!el.canPlayType('application/vnd.apple.mpegurl');
    loadHls(function () {
      if (!hold()) return;
      if (g.Hls && g.Hls.isSupported()) {
        inst = new g.Hls({ lowLatencyMode: true });
        setInst(inst);
        inst.on(g.Hls.Events.ERROR, function (ev, d) {
          if (!hold()) return;
          if (d && d.response && d.response.code === 401) { onLost(); return; }   // 로그인 만료
          if (d && d.fatal) camNote(el, hlsErrText(d));
        });
        inst.loadSource(url); inst.attachMedia(el); el.play().catch(function () {});
      } else if (nat) { el.onerror = function () { cctvCheck(); camNote(el, '영상을 불러오지 못했습니다. 로그인 상태와 영상 형식(H.265) 지원을 확인해 주세요.'); }; el.src = url; el.play().catch(function () {}); }
      else camNote(el, '이 브라우저는 실시간 영상(HLS)을 지원하지 않습니다.');
    });
  }
  function attachVideo(el, url) {
    if (S.big || (videoKey === url && videoEl === el)) return; videoKey = url; videoEl = el;   // 크게 보기가 열려 있으면 붙이지 않음(연결 하나만)
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    playHls(el, url, function () { return videoEl === el && videoKey === url; }, cctvLost, function (h) { hls = h; });
  }

  /* ── 지도 CCTV 라벨 팝업의 영상 ── */
  var pop = { hls: null, el: null }, popWant = null;
  function popLive(c) { return !!(c && !camPending(c) && c.online && c.stream && c.stream.type === 'hls' && c.stream.url && streamUrl(c.stream.url)); }
  function popStop() {
    if (pop.hls) { try { pop.hls.destroy(); } catch (e) {} pop.hls = null; }
    var v = pop.el; pop.el = null;
    if (v) { v.onerror = null; v.pause(); v.removeAttribute('src'); v.load(); }
  }
  function clearPop(host) { popStop(); popWant = null; host.__h = null; host.innerHTML = ''; }
  function popAttach(el, url) {
    if (!el || S.big) return; popStop(); pop.el = el;
    playHls(el, url, function () { return pop.el === el; }, cctvLost, function (h) { pop.hls = h; });
  }
  function popVideoHtml(c) {   // 로그인 확인 → 로그인 폼 또는 영상. popWant 에 붙일 주소를 담음
    if (c.stream.auth && cctvA.li === null) { cctvCheck(); return '<div class="cam wait"><b>확인 중</b></div>'; }
    if (c.stream.auth && !cctvA.li) {
      return '<form id="pgForm" class="pglogin"><b>CCTV 로그인</b><input id="pgUser" name="username" autocomplete="username" placeholder="ID" aria-label="ID"><input id="pgPass" name="password" type="password" autocomplete="current-password" placeholder="비밀번호" aria-label="비밀번호">' +
        '<button type="submit" class="btn pri" id="pgBtn">로그인</button><span class="err" id="pgErr" role="alert"></span>' +
        '<p class="lgcontact">문제가 발생했을 시, 관리자에게 문의해 주세요.</p></form>';
    }
    popWant = streamUrl(c.stream.url);
    return '<div class="cam"><video autoplay muted playsinline></video><span class="live"><i></i>LIVE</span>' + bigBtn(c.id) + '</div>';
  }
  function popLogin(e) {
    var f = e.target.closest && e.target.closest('#pgForm'); if (!f) return;
    e.preventDefault();
    var u = $('pgUser').value.trim(), p = $('pgPass').value, err = $('pgErr'), btn = $('pgBtn');
    if (!u || !p) { err.textContent = 'ID와 비밀번호를 입력하세요'; return; }
    btn.disabled = true; err.textContent = '';
    fetch(cctvBase() + '/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: u, pass: p }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok && d.ok, d: d }; }); })
      .then(function (x) {
        if (x.ok) { cctvA.li = true; cctvArm(x.d.expiresIn); render(); return; }
        err.textContent = x.d.error || '로그인하지 못했습니다'; btn.disabled = false; $('pgPass').value = '';
      }).catch(function () { err.textContent = '서버에 연결하지 못했습니다'; btn.disabled = false; });
  }
  /* 크게 보기 버튼: 영상 오른쪽 아래, 어두운 둥근 네모 + 흰색 양방향 대각선 화살표(↗↙) */
  function bigBtn(id) {
    return '<button type="button" class="cmax" data-big="' + esc(id || '') + '" aria-label="크게 보기" title="크게 보기">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg></button>';
  }
  /* 크게 보기 팝업: 아래 작은 영상(CCTV 탭·지도 팝업)은 멈추고 팝업이 연결 하나만 씁니다. 닫으면 팝업 영상을 멈추고 아래 영상이 다시 붙습니다. */
  var big = { hls: null, el: null, opener: null };
  function bigStop() {
    if (big.hls) { try { big.hls.destroy(); } catch (e) {} big.hls = null; }
    var v = big.el; big.el = null;
    if (v) { v.onerror = null; v.pause(); v.removeAttribute('src'); v.load(); }
  }
  function openBig(id, opener) { if (!id) return; S.big = id; big.opener = opener || null; stopVideo(); popStop(); render(); }
  function closeBig() { S.big = null; $('mapPop').__h = null; render(); }   // mapPop.__h 를 비워 지도 팝업 영상도 다시 붙게 함
  function drawBig(cams) {
    var m = $('camBig'), cam = S.big && cams.filter(function (c) { return c.id === S.big; })[0];
    if (S.big && (!cam || !popLive(cam) || cctvA.li !== true)) { S.big = null; cam = null; $('mapPop').__h = null; }   // 로그아웃·연결 끊김이면 닫음
    if (!cam) {
      if (m.__k) { bigStop(); m.__k = null; m.hidden = true; m.innerHTML = ''; var o = big.opener; big.opener = null; if (o && document.body.contains(o)) o.focus(); }
      return;
    }
    if (m.__k === cam.id) return;
    bigStop(); m.__k = cam.id; m.hidden = false;
    m.innerHTML = '<div class="dlg bigdlg" role="dialog" aria-modal="true" aria-label="' + esc(camName(cam)) + ' 영상"><div class="top2"><div><h2>' + esc(camName(cam)) + '</h2></div>' +
      '<button type="button" class="btn icon" data-bclose aria-label="닫기">✕</button></div><div class="cam"><video autoplay muted playsinline></video><span class="live"><i></i>LIVE</span></div></div>';
    m.onclick = function (e) { if (e.target === m || e.target.closest('[data-bclose]')) closeBig(); };
    var v = m.querySelector('video');
    v.addEventListener('loadedmetadata', function () { if (v.videoWidth) v.parentNode.style.aspectRatio = v.videoWidth + ' / ' + v.videoHeight; });
    m.querySelector('[data-bclose]').focus({ preventScroll: true });
    big.el = v;
    playHls(v, streamUrl(cam.stream.url), function () { return big.el === v; }, cctvLost, function (h) { big.hls = h; });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-big]');
    if (b) { e.preventDefault(); openBig(b.getAttribute('data-big') || S.cam, b); }
  });
  /* CCTV 탭 카메라 목록 썸네일: 로그인한 뒤에만, 서버가 60초 캐시한 정지 화면(/cctv/thumb/<id>.jpg, 영상 연결을 열지 않음)을 1분마다 새로 받음 */
  function camThumb(c) {
    if (c.online && c.stream && c.stream.thumb) return c.stream.thumb;
    if (popLive(c) && cctvA.li === true) return streamUrl('thumb/' + c.id + '.jpg') + '?t=' + Math.floor(Date.now() / 60000);
    return '';
  }
  function camNoThumb(c, pending) {
    if (pending) return '연결 전';
    if (c.stream && c.stream.type === 'hls' && c.stream.auth && cctvA.li !== true) return cctvA.li === null ? '확인 중' : '로그인 필요';
    return c.online ? (c.stream && c.stream.type === 'hls' ? '화면 가져오는 중' : '영상 없음') : '영상 없음';
  }

  document.addEventListener('DOMContentLoaded', function () {
    var Src = g.CaveSources[CFG.source.type];
    source = new Src(CFG);
    /* 실제 서버(mock 이 아닐 때)는 config.metricFields 의 label/unit/dec/minSpan/max 로 항목 표시를 덮어씁니다 (예: 전기전도도 자리에 공급전압 V) */
    if (!source.isMock) Object.keys(CFG.metricFields || {}).forEach(function (m) {
      var f = CFG.metricFields[m];
      ['label', 'unit', 'dec', 'minSpan', 'max'].forEach(function (k) { if (META[m] && f[k] !== undefined) META[m][k] = f[k]; });
    });
    var raf = null;
    store = new g.CaveStore(source, CFG, function () { if (!raf) raf = requestAnimationFrame(function () { raf = null; render(); }); });
    buildControls();
    store.boot();
    setInterval(function () { render(); }, 1000);
    g.caveDash = { store: store, S: S };
  });
})(window);
