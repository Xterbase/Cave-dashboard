/*
 * 센서 데이터 내보내기(CSV / XLSX). 데스크톱(index.html)과 폴드(mobile/) 화면이 같이 씁니다.
 *  - 화면은 CaveExport.open(ctx) 만 부르면 됩니다. ctx = { from, to, sensors:[{id,name,ms:[항목]}], sel, metrics, meta, source, cfg, anchor }
 *    from·to 는 지금 그래프가 보여 주는 기간(ms)입니다. 기간을 바꾸려면 그래프의 '기간 설정'을 씁니다.
 *  - REST(실제 DB): 서버 GET {base}/export 가 파일을 만들어 주고(CSV 는 UTF-8 BOM, XLSX 는 openpyxl), 여기서는 받아서 저장만 합니다.
 *    다운로드 전에 dry=1 로 예상 행 수를 받아 상한을 넘는지 먼저 알려 줍니다.
 *  - 예시 데이터(mock): 서버가 없으므로 브라우저에서 같은 모양의 CSV·XLSX 를 만듭니다(외부 라이브러리·CDN 없이).
 *  - 라돈은 DB 에 없어 내보내기 항목에서 뺍니다. 시각은 모두 한국 시간(config.timeZone)입니다.
 */
(function (g) {
  var U = g.CaveUtil;
  var MIN = 60000, H = 3600000, D = 86400000;
  var ITEMS = ['temp', 'hum', 'co2', 'radon', 'rtemp', 'rhum', 'level', 'ec'];   // 라돈(S6 전용) 2026-12-11 추가           // 내보낼 수 있는 화면 항목(표시 순서)
  var WATER = { level: 1, ec: 1 };                             // 수위 시트(수위 센서 표)로 가는 항목
  var STEPS = [{ v: 5 * MIN, label: '5분 평균' }, { v: 10 * MIN, label: '10분 평균' }, { v: H, label: '1시간 평균' }, { v: D, label: '1일 평균' }, { v: 30 * D, label: '1개월 평균' }];   // 1개월 = 한국 시간 달력 월 단위(서버가 cave_agg_1mo 로 읽음)   // 2026-12-11: 원자료·1분 평균 등 제거, 이 4가지만
  var DEF_STEP = 10 * MIN;                                     // 기본 간격 10분 평균
  var LIMIT = { csv: 300000, xlsx: 100000 };                    // 예시 데이터용 상한(서버 상한은 서버가 알려 줌)
  var X = null;                                                // 열려 있는 대화상자 상태

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmtN(n) { return Number(n).toLocaleString('ko-KR'); }
  function stamp(ms) { return U.ymd(ms) + ' ' + U.hm(ms); }
  function full(ms) { return U.ymd(ms) + ' ' + U.hms(ms); }
  function fileStamp(ms) { var p = U.parts(ms); return p.y + U.pad(p.mo) + U.pad(p.d) + '-' + U.pad(p.h) + U.pad(p.mi); }

  /* ── 스타일: 두 화면에 공통인 색 변수(--card, --line, --fg, --muted, --primary, --alert)만 씁니다 ── */
  function css() {
    if (document.getElementById('xp-css')) return;
    var st = document.createElement('style');
    st.id = 'xp-css';
    st.textContent =
      '.xp-btn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:1000px;border:0;background:var(--ios-fill,var(--fill,var(--off-bg)));color:var(--fg);font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap}' +
      '.xp-btn:hover{filter:brightness(.97)}.xp-btn svg{flex:0 0 auto}' +
      '.xp-btn:focus-visible{outline:2px solid var(--primary);outline-offset:2px}' +
      '.xp-mask{position:fixed;inset:0;z-index:70;background:var(--ios-dim,rgba(15,23,42,.45));display:flex;align-items:center;justify-content:center;padding:16px}' +
      '.xp-dlg{width:480px;max-width:100%;max-height:calc(100vh - 32px);overflow:auto;background:var(--card);color:var(--fg);border-radius:var(--radius-pop,var(--radius-panel,14px));box-shadow:0 18px 48px rgba(0,0,0,.25);padding:18px}' +
      '.xp-dlg h3{margin:0;font-size:17px;font-weight:600;letter-spacing:-.02em}' +
      '.xp-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}' +
      '.xp-x{width:32px;height:32px;border-radius:50%;border:0;background:var(--ios-fill,var(--fill,var(--off-bg)));color:var(--fg);cursor:pointer;font-size:14px}' +
      '.xp-sec{margin-top:14px}.xp-sec>.xp-l{font-size:12px;color:var(--muted);font-weight:600;margin-bottom:6px;display:flex;justify-content:space-between;gap:8px}' +
      '.xp-sec>.xp-l button{border:0;background:none;color:var(--primary);font:inherit;font-size:12px;font-weight:600;cursor:pointer;padding:0}' +
      '.xp-per{font-size:14px;font-weight:600}.xp-per small{display:block;font-size:12px;font-weight:400;color:var(--muted);margin-top:2px}' +
      '.xp-chips{display:flex;flex-wrap:wrap;gap:6px}' +
      '.xp-chips label{position:relative;display:inline-flex;align-items:center;min-height:32px;padding:0 12px;border-radius:1000px;background:var(--ios-fill,var(--fill,var(--off-bg)));font-size:13px;cursor:pointer;user-select:none}' +
      '.xp-chips input{position:absolute;opacity:0;pointer-events:none}' +
      '.xp-chips label.on{background:var(--primary);color:#fff;font-weight:600}' +
      ':root[data-theme="dark"] .xp-chips label.on{color:#0b1120}' +
      '@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .xp-chips label.on{color:#0b1120}}' +
      '.xp-chips label:focus-within{outline:2px solid var(--primary);outline-offset:2px}' +
      '.xp-chips label.dis{opacity:.4;cursor:not-allowed}' +
      '.xp-msg{margin-top:14px;min-height:20px;font-size:12px;color:var(--muted);line-height:1.5}.xp-msg.bad{color:var(--alert);font-weight:600}' +
      '.xp-ft{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}' +
      '.xp-ft button{height:36px;min-width:84px;padding:0 16px;border-radius:1000px;border:0;font:inherit;font-size:15px;font-weight:500;cursor:pointer;background:var(--ios-fill,var(--fill,var(--off-bg)));color:var(--fg)}' +
      '.xp-ft .pri{background:var(--primary);color:#fff;font-weight:600}' +
      ':root[data-theme="dark"] .xp-ft .pri{color:#0b1120}' +
      '@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .xp-ft .pri{color:#0b1120}}' +
      '.xp-ft button[disabled]{opacity:.45;cursor:not-allowed}' +
      /* 폴드 접은 화면(좁은 폭)은 아래에서 올라오는 시트 모양, 손가락 크기 44px */
      '@media (max-width:599px){.xp-mask{align-items:flex-end;padding:8px}.xp-dlg{width:100%;border-radius:22px;padding:16px 16px calc(16px + env(safe-area-inset-bottom))}' +
      '.xp-chips label{min-height:40px;padding:0 14px}.xp-ft button{height:44px;flex:1}}' +
      /* 데스크톱 기간 설정 팝오버의 '날짜로 이동' 칸(dash.js) */
      '.rpop .rjrow{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px;padding:0 6px 0 8px;font-size:12px;color:var(--muted)}' +
      '.rpop .rjump{height:30px;padding:0 10px;border:0;border-radius:100px;background:var(--ios-fill,var(--off-bg));color:var(--fg);font:inherit;font-size:13px;font-weight:400;letter-spacing:normal;color-scheme:light dark;cursor:pointer}' +
      '.rpop .rjump:focus-visible{outline:2px solid var(--primary);outline-offset:2px}' +
      '.rpop .rhint{font-size:12px;line-height:1.5;color:var(--muted);margin:0 0 4px}';
    document.head.appendChild(st);
  }

  /* 다운로드 버튼 HTML (두 화면 공통 모양) */
  function buttonHtml(key) {
    css();
    return '<button type="button" class="xp-btn" data-export="' + key + '" aria-haspopup="dialog" title="이 기간의 센서 데이터를 CSV·XLSX 로 저장">' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>내보내기</button>';
  }

  /* 항목 이름 → 서버 필드명(config.metricFields.fields[0]). 수위 → water_level_m, 전기전도도 자리 → power_vin_v */
  function field(m) {
    var c = (g.CAVE_CONFIG.metricFields || {})[m];
    return c && c.fields && c.fields.length ? c.fields[0] : m;
  }
  /* 라돈센서 온도·습도(rtemp·rhum)가 같이 있는 화면에서는 대기 온도·습도에 '(대기)'를 붙여 구분 */
  function lab(m) {
    var M = X.meta[m], r = m === 'temp' ? 'rtemp' : m === 'hum' ? 'rhum' : null;
    return r && X.ctx.sensors.some(function (s) { return s.ms.indexOf(r) >= 0; }) ? M.label + '(대기)' : M.label;
  }
  function head(m) { var M = X.meta[m]; return lab(m) + '(' + M.unit + ')'; }

  /* ── 대화상자 ── */
  function open(ctx) {
    css();
    close();
    var avail = {};
    ctx.sensors.forEach(function (s) { s.ms.forEach(function (m) { if (ITEMS.indexOf(m) >= 0) avail[m] = 1; }); });
    X = { ctx: ctx, meta: ctx.meta, sids: [String(ctx.sel)], ms: {}, step: DEF_STEP, fmt: 'csv', est: null, estKey: '', busy: false, err: '', t: null, seq: 0 };
    (ctx.metrics && ctx.metrics.length ? ctx.metrics : ITEMS).forEach(function (m) { if (avail[m]) X.ms[m] = 1; });
    if (!Object.keys(X.ms).length) ITEMS.forEach(function (m) { if (avail[m]) X.ms[m] = 1; });
    X.step = autoStep();
    var el = document.createElement('div');
    el.className = 'xp-mask';
    el.innerHTML = '<div class="xp-dlg" role="dialog" aria-modal="true" aria-labelledby="xp-t">' +
      '<div class="xp-hd"><h3 id="xp-t">데이터 내보내기</h3><button type="button" class="xp-x" data-xclose aria-label="닫기">✕</button></div>' +
      '<div class="xp-sec"><div class="xp-l">기간</div><div class="xp-per" id="xp-per"></div></div>' +
      '<div class="xp-sec"><div class="xp-l"><span>센서</span><button type="button" data-xall>전체 선택</button></div><div class="xp-chips" id="xp-s" role="group" aria-label="센서"></div></div>' +
      '<div class="xp-sec"><div class="xp-l">항목</div><div class="xp-chips" id="xp-m" role="group" aria-label="항목"></div></div>' +
      '<div class="xp-sec"><div class="xp-l">자료 간격</div><div class="xp-chips" id="xp-step" role="radiogroup" aria-label="자료 간격"></div></div>' +
      '<div class="xp-sec"><div class="xp-l">파일 형식</div><div class="xp-chips" id="xp-f" role="radiogroup" aria-label="파일 형식"></div></div>' +
      '<div class="xp-msg" id="xp-msg" role="status" aria-live="polite"></div>' +
      '<div class="xp-ft"><button type="button" data-xclose>취소</button><button type="button" class="pri" data-xgo>다운로드</button></div></div>';
    document.body.appendChild(el);
    X.el = el;
    var span = ctx.to - ctx.from;
    el.querySelector('#xp-per').innerHTML = esc(stamp(ctx.from) + ' – ' + stamp(ctx.to)) +
      '<small>지금 그래프의 기간입니다(' + spanText(span) + '). 바꾸려면 그래프의 기간 설정을 쓰세요. 기간이 길면 간격을 넓혀야 행 수 상한 안에 들어갑니다.</small>';
    el.addEventListener('click', function (e) {
      if (e.target === el || e.target.closest('[data-xclose]')) { close(true); return; }
      if (e.target.closest('[data-xall]')) { var all = X.sids.length === ctx.sensors.length; X.sids = all ? [String(ctx.sel)] : ctx.sensors.map(function (s) { return String(s.id); }); paint(); return; }
      if (e.target.closest('[data-xgo]')) { go(); }
    });
    el.addEventListener('change', function (e) {
      var i = e.target, k = i.getAttribute('data-k'), v = i.value;
      if (k === 's') { if (i.checked) X.sids.push(v); else X.sids = X.sids.filter(function (x) { return x !== v; }); }
      else if (k === 'm') { if (i.checked) X.ms[v] = 1; else delete X.ms[v]; }
      else if (k === 'step') X.step = +v;
      else if (k === 'f') X.fmt = v;
      paint();
    });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); return; }
      if (e.key !== 'Tab') return;
      var fs = el.querySelectorAll('button:not([disabled]), input:not([disabled])'), a = fs[0], b = fs[fs.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
      else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
    });
    paint();
    var f = el.querySelector('input'); if (f) f.focus({ preventScroll: true });
  }
  function close(restore) {
    if (!X) return;
    var a = X.ctx.anchor;
    clearTimeout(X.t);
    if (X.el && X.el.parentNode) X.el.parentNode.removeChild(X.el);
    X = null;
    if (restore && a && document.body.contains(a)) a.focus();
  }
  function spanText(ms) {
    var d = Math.floor(ms / D), h = Math.floor(ms % D / H), m = Math.round(ms % H / MIN);
    return ((d ? d + '일 ' : '') + (h ? h + '시간 ' : '') + (m ? m + '분' : '')).trim() || '0분';
  }

  /* 고른 센서에 실제로 있는 항목만 */
  function usable() {
    var out = {};
    X.ctx.sensors.forEach(function (s) { if (X.sids.indexOf(String(s.id)) >= 0) s.ms.forEach(function (m) { out[m] = 1; }); });
    return ITEMS.filter(function (m) { return out[m] && X.ms[m]; });
  }
  /* 예상 행 수(예시 데이터 기준 계산, 서버는 dry=1 로 정확히 셈). 구간 수 × (센서 수 + 수위·라돈 시트) */
  function guess(step) {
    var span = X.ctx.to - X.ctx.from, ms = usable(), n = Math.ceil(span / step);
    var env = ms.some(function (m) { return !WATER[m]; }), wat = ms.some(function (m) { return WATER[m]; }), rad = !env && ms.some(function (m) { return m === 'radon' || m === 'rtemp' || m === 'rhum'; });
    return (env ? n * X.sids.length : 0) + (wat ? n : 0) + (rad ? n : 0);
  }
  /* 처음 간격: 기본 10분 평균. 10분이 상한을 넘으면 상한 안에 드는 다음으로 넓은 평균(1시간 → 1일) */
  function autoStep() {
    for (var i = 0; i < STEPS.length; i++) if (STEPS[i].v >= DEF_STEP && guess(STEPS[i].v) <= LIMIT.csv) return STEPS[i].v;
    return STEPS[STEPS.length - 1].v;
  }

  function chip(k, v, label, on, type, dis) {
    return '<label class="' + (on ? 'on' : '') + (dis ? ' dis' : '') + '"><input type="' + type + '" name="xp-' + k + '" data-k="' + k + '" value="' + esc(v) + '"' + (on ? ' checked' : '') + (dis ? ' disabled' : '') + '>' + esc(label) + '</label>';
  }
  function paint() {
    var c = X.ctx, el = X.el, avail = {};
    c.sensors.forEach(function (s) { if (X.sids.indexOf(String(s.id)) >= 0) s.ms.forEach(function (m) { avail[m] = 1; }); });
    el.querySelector('#xp-s').innerHTML = c.sensors.map(function (s) { return chip('s', String(s.id), s.name, X.sids.indexOf(String(s.id)) >= 0, 'checkbox'); }).join('');
    el.querySelector('[data-xall]').textContent = X.sids.length === c.sensors.length ? '선택한 센서만' : '전체 선택';
    var anyItem = {};
    c.sensors.forEach(function (s) { s.ms.forEach(function (m) { anyItem[m] = 1; }); });
    el.querySelector('#xp-m').innerHTML = ITEMS.filter(function (m) { return anyItem[m]; }).map(function (m) {
      var M = X.meta[m];
      return chip('m', m, lab(m) + (WATER[m] ? ' (' + M.unit + ')' : ''), !!X.ms[m] && !!avail[m], 'checkbox', !avail[m]);
    }).join('');
    el.querySelector('#xp-step').innerHTML = STEPS.map(function (s) { return chip('step', s.v, s.label, X.step === s.v, 'radio'); }).join('');
    el.querySelector('#xp-f').innerHTML = chip('f', 'csv', 'CSV', X.fmt === 'csv', 'radio') + chip('f', 'xlsx', 'XLSX (엑셀)', X.fmt === 'xlsx', 'radio');
    var foc = document.activeElement;
    estimate();
    if (foc && !document.body.contains(foc)) { var nf = el.querySelector('input[data-k="' + (foc.getAttribute && foc.getAttribute('data-k')) + '"][value="' + (foc.value || '') + '"]'); if (nf) nf.focus({ preventScroll: true }); }
  }
  function msg(text, bad) {
    if (!X) return;
    var m = X.el.querySelector('#xp-msg'); m.textContent = text; m.className = 'xp-msg' + (bad ? ' bad' : '');
    X.el.querySelector('[data-xgo]').disabled = !!bad || X.busy;
  }
  function params(dry) {
    var ms = usable();
    return { from: X.ctx.from, to: X.ctx.to, sensors: X.sids.join(','), metrics: ms.map(field).join(','), format: X.fmt, step: X.step, dry: dry ? 1 : 0 };
  }
  function qs(p) { return Object.keys(p).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(p[k]); }).join('&'); }
  function base() { return (X.ctx.cfg.source.rest.base || '/api').replace(/\/$/, ''); }

  /* 예상 행 수와 상한 안내. 서버는 0.3초 쉬었다가 dry=1 로 물어봅니다(고를 때마다 DB 에 묻지 않게) */
  function estimate() {
    if (!X.sids.length || !usable().length) { msg('센서와 항목을 하나 이상 골라 주세요.', true); return; }
    var stepTxt = STEPS.filter(function (s) { return s.v === X.step; })[0].label + '(구간 시작 시각 기준)';
    if (X.ctx.source.isMock) {
      var n = guess(X.step), lim = LIMIT[X.fmt];
      msg(n > lim ? '약 ' + fmtN(n) + '행으로 ' + X.fmt.toUpperCase() + ' 상한(' + fmtN(lim) + '행)을 넘습니다. 간격을 넓히거나 센서를 줄여 주세요.'
        : '예시 데이터 · 약 ' + fmtN(n) + '행 · ' + stepTxt + ' · 시각은 한국 시간(KST)', n > lim);
      return;
    }
    var key = qs(params(true));
    if (X.estKey === key && X.est) { showEst(X.est, stepTxt); return; }
    X.estKey = key; X.est = null;
    msg('예상 행 수를 확인하는 중…', false);
    clearTimeout(X.t);
    var seq = ++X.seq;
    X.t = setTimeout(function () {
      fetch(base() + '/export?' + key, { headers: { Accept: 'application/json' }, cache: 'no-store' }).then(function (r) {
        return r.json().then(function (j) { if (!r.ok) throw new Error(j && (j.detail || j.error) || 'HTTP ' + r.status); return j; });
      }).then(function (j) {
        if (!X || seq !== X.seq) return;
        X.est = j; showEst(j, stepTxt);
      }).catch(function (e) {
        if (!X || seq !== X.seq) return;
        X.estKey = '';
        msg('예상 행 수를 확인하지 못했습니다: ' + e.message, false);   // 확인만 실패한 것이라 다운로드는 시도할 수 있게 둡니다
      });
    }, 300);
  }
  function showEst(j, stepTxt) {
    if (!j.rows) { msg('이 기간에 받은 기록이 없습니다.', true); return; }
    if (!j.ok) { msg((j.estimate ? '최대 ' : '') + fmtN(j.rows) + '행으로 ' + X.fmt.toUpperCase() + ' 상한(' + fmtN(j.limit) + '행)을 넘습니다. 간격을 넓히거나 기간·센서를 줄여 주세요.', true); return; }
    msg((j.estimate ? '최대 ' : '') + fmtN(j.rows) + '행 · ' + stepTxt + ' · 시각은 한국 시간(KST)' + (j.rows > 50000 ? ' · 만드는 데 몇 초 걸릴 수 있습니다' : ''), false);
  }

  function go() {
    if (!X || X.busy) return;
    X.busy = true;
    var btn = X.el.querySelector('[data-xgo]'); btn.disabled = true; btn.textContent = '만드는 중…';
    var done = function (err) {
      if (!X) return;
      X.busy = false; btn.textContent = '다운로드';
      if (err) msg(err, false); else close(true);
    };
    if (X.ctx.source.isMock) { mockExport().then(function () { done(); }, function (e) { done('파일을 만들지 못했습니다: ' + e.message); }); return; }
    var p = params(false);
    fetch(base() + '/export?' + qs(p), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.detail || j.error || ('HTTP ' + r.status)); });
      var name = fromDisposition(r.headers.get('Content-Disposition')) || fileName(p.step, p.format);
      return r.blob().then(function (b) { save(b, name); });
    }).then(function () { done(); }, function (e) { done('내려받지 못했습니다: ' + e.message); });
  }
  function fromDisposition(h) {
    var m = /filename\*=UTF-8''([^;]+)/i.exec(h || '');
    try { return m ? decodeURIComponent(m[1]) : null; } catch (e) { return null; }
  }
  function fileName(step, ext) {
    var lab = STEPS.filter(function (s) { return s.v === step; })[0].label.replace(' ', '');
    return '동굴센서_' + fileStamp(X.ctx.from) + '_' + fileStamp(X.ctx.to) + '_' + lab + (X.ctx.source.isMock ? '_예시' : '') + '.' + ext;
  }
  function save(blob, name) {
    var a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
  }

  /* ── 예시 데이터 내보내기: 소스의 history() 로 항목별 값을 받아 서버와 같은 표 모양으로 만듭니다 ── */
  function mockExport() {
    var c = X.ctx, ms = usable(), step = X.step, fmt = X.fmt;
    if (guess(X.step) > LIMIT[fmt]) return Promise.reject(new Error('행 수가 상한을 넘습니다'));
    var from = U.alignStep(c.from, step), n = Math.ceil((c.to - from) / step);
    var envM = ms.filter(function (m) { return !WATER[m]; }), watM = ms.filter(function (m) { return WATER[m]; });
    var waterSid = c.sensors.filter(function (s) { return X.sids.indexOf(String(s.id)) >= 0 && (s.ms.indexOf('level') >= 0 || s.ms.indexOf('ec') >= 0); })[0];
    var jobs = [], envRows = [], watRows = [];
    var get = function (sid, list, push) {
      if (!list.length) return;
      jobs.push(Promise.all(list.map(function (m) { return c.source.history({ sensorId: sid, metric: m, from: from, to: from + (n - 1) * step, stepMs: step }); })).then(function (rs) {
        for (var i = 0; i < n; i++) {
          var t = from + i * step, vals = rs.map(function (r, k) { var v = r[i] ? r[i].v : null; return v === null || v === undefined ? null : +v.toFixed(X.meta[list[k]].dec + 2); });
          if (t >= c.to || vals.every(function (v) { return v === null; })) continue;
          push([t, 'S' + sid].concat(vals));
        }
      }));
    };
    /* 센서마다 가진 항목만(2026-12-11: S4 는 수질, S6 은 라돈만). 열 순서는 envM 그대로 두고 없는 항목 칸은 비웁니다 */
    if (envM.length) X.sids.forEach(function (sid) {
      var so = c.sensors.filter(function (s) { return String(s.id) === String(sid); })[0], own = envM.filter(function (m) { return !so || so.ms.indexOf(m) >= 0; });
      if (!own.length) return;
      get(sid, own, function (r) { envRows.push(r.slice(0, 2).concat(envM.map(function (m) { var k = own.indexOf(m); return k < 0 ? null : r[2 + k]; }))); });
    });
    if (waterSid && watM.length) get(String(waterSid.id), watM, function (r) { watRows.push(r); });
    return Promise.all(jobs).then(function () {
      var byT = function (a, b) { return a[0] - b[0]; };
      envRows.sort(byT); watRows.sort(byT);
      var eh = ['시각(KST)', '센서'].concat(envM.map(head)), wh = ['시각(KST)', '센서'].concat(watM.map(head));
      var name = fileName(X.step, fmt);
      if (!envRows.length && !watRows.length) throw new Error('이 기간에 받은 기록이 없습니다');
      if (fmt === 'csv') {
        var all = envRows.map(function (r) { return r.concat(watM.map(function () { return null; })); })
          .concat(watRows.map(function (r) { return r.slice(0, 2).concat(envM.map(function () { return null; }), r.slice(2)); }));
        all.sort(byT);
        var lines = [csvLine(['시각(KST)', '센서'].concat(envM.map(head), watM.map(head)))];
        all.forEach(function (r) { lines.push(csvLine([full(r[0])].concat(r.slice(1)))); });
        save(new Blob(['\ufeff' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }), name);
      } else {
        var sheets = [];
        if (envM.length) sheets.push({ name: '센서', head: eh, rows: envRows });
        if (watM.length && watRows.length) sheets.push({ name: '수위', head: wh, rows: watRows });
        sheets.push({ name: '정보', head: ['항목', '값'], rows: [['기간 시작(KST)', full(c.from)], ['기간 끝(KST, 미포함)', full(c.to)],
          ['간격', STEPS.filter(function (s) { return s.v === X.step; })[0].label + ' (구간 시작 시각 기준)'],
          ['센서', X.sids.map(function (s) { return 'S' + s; }).join(', ')], ['항목', envM.concat(watM).map(head).join(', ')],
          ['데이터', '예시 데이터(실제 측정값 아님)'], ['만든 시각(KST)', full(Date.now())]], text: true });
        save(xlsx(sheets), name);
      }
    });
  }
  function csvLine(a) {
    return a.map(function (v) {
      if (v === null || v === undefined) return '';
      var s = String(v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',');
  }

  /* ── 아주 작은 XLSX 작성기(압축 없는 ZIP + SpreadsheetML). 첫 칸은 엑셀 날짜(한국 시간 벽시계)로 넣습니다 ── */
  var CRC = (function () { var t = [], c; for (var n = 0; n < 256; n++) { c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { var c = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function xmlEsc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function col(i) { var s = ''; i++; while (i) { var r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; }
  function serial(ms) { var p = U.parts(ms); return (Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) / D) + 25569; }   // 엑셀 날짜 일련번호(한국 시간)
  function sheetXml(sh) {
    var out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols><col min="1" max="1" width="' + (sh.text ? 22 : 20) + '" customWidth="1"/><col min="2" max="' + Math.max(2, sh.head.length) + '" width="' + (sh.text ? 60 : 16) + '" customWidth="1"/></cols><sheetData>'];
    var cell = function (r, i, v) {
      var ref = col(i) + r;
      if (v === null || v === undefined) return '';
      if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"' + (i === 0 && !sh.text && r > 1 ? ' s="1"' : '') + '><v>' + v + '</v></c>';
      return '<c r="' + ref + '" t="inlineStr"><is><t>' + xmlEsc(v) + '</t></is></c>';
    };
    out.push('<row r="1">' + sh.head.map(function (v, i) { return cell(1, i, v); }).join('') + '</row>');
    sh.rows.forEach(function (row, k) {
      var r = k + 2, vals = sh.text ? row : [serial(row[0])].concat(row.slice(1));
      out.push('<row r="' + r + '">' + vals.map(function (v, i) { return cell(r, i, v); }).join('') + '</row>');
    });
    out.push('</sheetData></worksheet>');
    return out.join('');
  }
  function xlsx(sheets) {
    var enc = new TextEncoder(), files = [];
    var add = function (name, text) { files.push({ name: enc.encode(name), data: enc.encode(text) }); };
    add('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>');
    add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
    add('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map(function (s, i) { return '<sheet name="' + xmlEsc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>');
    add('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
    add('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
    sheets.forEach(function (s, i) { add('xl/worksheets/sheet' + (i + 1) + '.xml', sheetXml(s)); });
    /* 압축 없는(STORED) ZIP */
    var parts = [], central = [], off = 0;
    var u16 = function (v) { return [v & 255, (v >>> 8) & 255]; }, u32 = function (v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; };
    files.forEach(function (f) {
      var crc = crc32(f.data), sz = f.data.length;
      var common = [].concat(u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(sz), u32(sz), u16(f.name.length), u16(0));
      var lh = new Uint8Array([0x50, 0x4b, 0x03, 0x04].concat(common));
      parts.push(lh, f.name, f.data);
      central.push(new Uint8Array([0x50, 0x4b, 0x01, 0x02].concat(u16(20), common, u16(0), u16(0), u16(0), u32(0), u32(off))), f.name);
      off += lh.length + f.name.length + sz;
    });
    var cdSize = central.reduce(function (a, b) { return a + b.length; }, 0);
    var end = new Uint8Array([0x50, 0x4b, 0x05, 0x06].concat(u16(0), u16(0), u16(files.length), u16(files.length), u32(cdSize), u32(off), u16(0)));
    return new Blob(parts.concat(central, [end]), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  if (document.head) css();   // 버튼·기간 설정 칸 스타일이 처음부터 적용되도록 불러오자마자 넣습니다
  g.CaveExport = { open: open, close: close, buttonHtml: buttonHtml, css: css, isOpen: function () { return !!X; } };
})(window);
