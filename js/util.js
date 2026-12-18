/* 공용 포맷/수치 도우미 */
(function (g) {
  var U = {};
  var MIN = 60000, DAY = 86400000;

  /* ── 시간대 ──
   * 모든 날짜·시각 표시와 '하루 경계'는 브라우저 시간대가 아니라 config.timeZone (기본 Asia/Seoul) 기준입니다.
   * 한국은 일광절약시간이 없지만, 아래 계산은 오프셋을 시각마다 구해 쓰므로 다른 시간대로 바꿔도 맞습니다.
   */
  var fmtCache = {};
  U.tz = function () { return (g.CAVE_CONFIG && g.CAVE_CONFIG.timeZone) || 'Asia/Seoul'; };
  function fmt() {
    var tz = U.tz();
    return fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }));
  }
  var WK = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  /* 해당 시각의 시간대 기준 {y, mo(1~12), d, h, mi, s, dow(0=일)} */
  U.parts = function (ms) {
    var o = {};
    fmt().formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
    return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second, dow: WK[o.weekday] };
  };
  function offset(ms) {   // 해당 시각의 (시간대 시각 - UTC) 를 ms 로
    var p = U.parts(ms);
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
  }
  /* 시간대 기준 달력 시각 → epoch ms (일·월 넘침은 알아서 이월) */
  U.make = function (y, mo, d, h, mi, s) {
    var utc = Date.UTC(y, mo - 1, d, h || 0, mi || 0, s || 0);
    var t = utc - offset(utc);
    return utc - offset(t);
  };

  U.pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  U.ymd = function (ms) { var p = U.parts(ms); return p.y + '-' + U.pad(p.mo) + '-' + U.pad(p.d); };
  U.hm = function (ms) { var p = U.parts(ms); return U.pad(p.h) + ':' + U.pad(p.mi); };
  U.hms = function (ms) { var p = U.parts(ms); return U.hm(ms) + ':' + U.pad(p.s); };
  U.stamp = function (ms) { var p = U.parts(ms); return U.pad(p.mo) + '.' + U.pad(p.d) + ' ' + U.hm(ms); };
  U.kdate = function (ms) { var p = U.parts(ms); return p.y + '년 ' + p.mo + '월 ' + p.d + '일'; };   // 기간 설정 화면용: 연 월 일 순
  U.md = function (ms) { var p = U.parts(ms); return U.pad(p.mo) + '.' + U.pad(p.d); };
  U.hour = function (ms) { return U.parts(ms).h; };
  U.parseYmd = function (s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? new Date(U.make(+m[1], +m[2], +m[3])) : null;
  };
  U.startOfDay = function (ms) { var p = U.parts(ms); return U.make(p.y, p.mo, p.d); };
  /* n일 뒤(음수는 앞) 자정 */
  U.dayShift = function (ms, n) { var p = U.parts(ms); return U.make(p.y, p.mo, p.d + n); };
  /* 그 날 자정에서 시작하는 step 간격 격자로 내림. step 이 하루 이상이면 그 날 자정 */
  U.alignStep = function (ms, step) {
    var d0 = U.startOfDay(ms);
    return step >= DAY ? d0 : d0 + Math.floor((ms - d0) / step) * step;
  };
  /* 화면 상단 시계 */
  U.clock = function (ms) { return new Date(ms).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'medium', timeZone: U.tz() }); };

  U.fmt = function (v, dec) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return Number(v).toLocaleString('ko-KR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  };
  U.signed = function (v, dec, unit) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    var r = Number(v.toFixed(dec));
    return (r > 0 ? '+' : r < 0 ? '−' : '±') + U.fmt(Math.abs(r), dec) + unit;
  };
  U.ticks = function (lo, hi, count) {
    var raw = (hi - lo) / (count || 3);
    var exp = Math.floor(Math.log10(raw));
    var f = raw / Math.pow(10, exp);
    var nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
    var step = nf * Math.pow(10, exp);
    var a = Math.floor(lo / step) * step;
    var b = Math.ceil(hi / step) * step;
    var out = [];
    for (var v = a; v <= b + step / 2; v += step) out.push(+v.toFixed(6));
    return { list: out, step: step };
  };
  g.CaveUtil = U;
})(window);
