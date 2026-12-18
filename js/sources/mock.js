/*
 * 모의 데이터 소스. 시안의 예시 데이터 생성 로직을 실시간 시계에 맞춰 옮긴 것입니다.
 * 실제 센서 연동 전 화면 동작 확인용이며, 같은 인터페이스(README 참고)를 가진
 * rest / websocket / mqtt 소스로 바꿔 끼우면 화면 코드는 그대로 동작합니다.
 */
(function (g) {
  var MIN = 60000, HOUR = 3600000, DAY = 86400000;

  /* 센서 10개(S1~S10). 위치는 구축 현황 도면 기준. 라돈(r)은 S6 에만, 수위(w, cm)·전기전도도(e, µS/cm)는 S4 에만 있습니다(임시 단위). CCTV 는 센서와 같은 구역에만 있습니다(cameras[].sensors). */
  var SENSORS = [
    { id: '1', x: 91.4, y: 7.9, t: 11.7, h: 97.1, c: 600, a: 130 },
    { id: '2', x: 86.7, y: 12.7, t: 11.9, h: 97.4, c: 620, a: 150 },
    { id: '3', x: 80.2, y: 40.6, t: 12.3, h: 98.1, c: 700, a: 220 },
    { id: '4', x: 72.5, y: 56.9, t: 12.6, h: 98.5, c: 720, a: 240, w: 38, e: 0.32, kind: 'water' },
    { id: '5', x: 66.1, y: 56.6, t: 13.2, h: 99.4, c: 1280, a: 330, episode: true },
    { id: '6', x: 49.6, y: 55.1, t: 13.0, h: 99.6, c: 1500, a: 420, r: 215, rt: 17.5, rh: 69, episode: true },
    { id: '7', x: 47.8, y: 66.1, t: 13.1, h: 99.3, c: 950, a: 380 },
    { id: '8', x: 49.3, y: 74.3, t: 12.9, h: 98.9, c: 860, a: 300, silentHours: 3 },
    { id: '9', x: 36.7, y: 56.4, t: 13.0, h: 99.0, c: 900, a: 350 },
    { id: '10', x: 31.1, y: 65.2, t: 12.8, h: 98.6, c: 820, a: 300 }
  ];
  var SAMPLE = { type: 'sample', url: 'assets/cctv-sample.jpg', thumb: 'assets/cctv-sample.jpg' };
  /* 2026-12-11 지도 개정: CCTV0~8 을 센서와 묶지 않고 따로 둡니다(sensors 없음). 좌표는 backend/main.py CAMERAS 와 같습니다. */
  var CAMERAS = [
    { id: 'cctv0', name: 'CCTV0', short: 'CCTV0', x: 96.6, y: 12.4, sensors: [], online: true, stream: SAMPLE },
    { id: 'cctv1', name: 'CCTV1', short: 'CCTV1', x: 91.4, y: 3.6, sensors: [], online: true, stream: SAMPLE },
    { id: 'cctv2', name: 'CCTV2', short: 'CCTV2', x: 89.6, y: 15.8, sensors: [], online: true, stream: SAMPLE },
    { id: 'cctv3', name: 'CCTV3', short: 'CCTV3', x: 80.2, y: 46.0, sensors: [], online: true, stream: SAMPLE },
    { id: 'cctv4', name: 'CCTV4', short: 'CCTV4', x: 71.0, y: 62.0, sensors: [], online: true, stream: SAMPLE },
    { id: 'cctv5', name: 'CCTV5', short: 'CCTV5', x: 66.1, y: 50.8, sensors: [], online: true, stream: SAMPLE },
    { id: 'cctv6', name: 'CCTV6', short: 'CCTV6', x: 62.0, y: 59.6, sensors: [], online: true, stream: SAMPLE },
    { id: 'cctv7', name: 'CCTV7', short: 'CCTV7', x: 57.0, y: 55.1, sensors: [], online: false, offlineMin: 168 },
    { id: 'cctv8', name: 'CCTV8', short: 'CCTV8', x: 49.6, y: 48.8, sensors: [], online: true, stream: SAMPLE }
  ];

  function noise(k) {
    var x = Math.sin(k * 12.9898) * 43758.5453;
    return (x - Math.floor(x)) * 2 - 1;
  }

  function MockSource(cfg) {
    this.isMock = true;
    this.cfg = cfg;
    this.boot = Date.now();
    this.timer = null;
    this.emit = function () {};
    this._ev = { day: null, cur: 0, inside: [], list: [], cursor: 0, nextId: 1 };
  }

  MockSource.prototype.vis = function (ms) {
    var d = g.CaveUtil.parts(ms);   // 한국 시간(config.timeZone) 기준 시각
    var hr = d.h + d.mi / 60;
    var v = hr >= 9 && hr <= 18 ? Math.sin(Math.PI * (hr - 9) / 9) : 0;
    var dow = d.dow;
    if (dow === 0 || dow === 6) v = v * 1.3;
    return v;
  };

  MockSource.prototype.valueAt = function (s, m, ms, live) {
    if (s.silentHours && ms > this.boot - s.silentHours * HOUR) return null;
    var v = this.vis(ms);
    var drift = Math.sin(2 * Math.PI * ms / (7 * DAY) + (+s.id));
    var n = noise(+s.id * 131 + Math.floor(ms / MIN) % 100000);
    var j = live ? noise(+s.id * 977 + Math.floor(ms / 1000) % 100000) : 0; // 초 단위 흔들림(실시간만)
    var ep = s.episode ? Math.max(0, Math.sin(2 * Math.PI * ms / (25 * MIN) + (+s.id))) : 0; // 모의 경고 상황
    if (m === 'temp') return s.t + 0.35 * v + 0.1 * drift + 0.04 * n + 0.02 * j;
    if (m === 'hum') return Math.min(100, s.h + 0.4 * v + 0.15 * drift + 0.05 * n + 0.03 * j);
    if (m === 'co2') return s.c + s.a * v + 40 * drift + 25 * n + 6 * j + 350 * ep;
    if (m === 'rtemp') return s.rt === undefined ? null : s.rt + 0.2 * drift + 0.03 * n;
    if (m === 'rhum') return s.rh === undefined ? null : Math.min(100, s.rh + 0.8 * drift + 0.2 * n);
    if (m === 'radon') return s.r === undefined ? null : Math.max(0, s.r * (1 + 0.25 * (1 - v)) + 8 * drift + 3 * n + 1.5 * j + 40 * ep);
    /* S4 전용: 약 3.3일 주기로 물이 불어나는 모의 상황(비). 수위는 오르고 전기전도도는 희석되어 내려갑니다. */
    var rain = Math.pow(Math.max(0, Math.sin(2 * Math.PI * ms / (3.3 * DAY) + 1.2)), 4);
    if (m === 'level') return s.w === undefined ? null : s.w + 1.5 * drift + 4 * rain + 0.15 * n + 0.05 * j;
    if (m === 'ec') return s.e === undefined ? null : s.e + 0.008 * drift - 0.022 * rain + 0.002 * n + 0.0006 * j;   // mS/cm
    return null;
  };

  MockSource.prototype.reading = function (s, ms, live) {
    if (s.silentHours && ms > this.boot - s.silentHours * HOUR) return null;
    return {
      type: 'reading', sensorId: s.id, ts: ms,
      temp: this.valueAt(s, 'temp', ms, live), hum: this.valueAt(s, 'hum', ms, live),
      co2: this.valueAt(s, 'co2', ms, live), radon: this.valueAt(s, 'radon', ms, live),
      level: this.valueAt(s, 'level', ms, live), ec: this.valueAt(s, 'ec', ms, live),
      rtemp: this.valueAt(s, 'rtemp', ms, live), rhum: this.valueAt(s, 'rhum', ms, live)
    };
  };

  MockSource.prototype.init = function () {
    var self = this;
    return Promise.resolve({
      site: { subtitle: self.cfg.siteLabel + ' · 예시 데이터' },
      sensors: SENSORS.map(function (s) { return { id: s.id, name: 'S' + s.id, label: 'S' + s.id, x: s.x, y: s.y, kind: s.kind || 'air' }; }),
      cameras: CAMERAS.map(function (c) {
        return { id: c.id, name: c.name, short: c.short, x: c.x, y: c.y, sensors: c.sensors, online: c.online,
          lastSeen: c.online ? Date.now() : self.boot - c.offlineMin * MIN, stream: c.stream || null };
      })
    });
  };

  MockSource.prototype.latest = function () {
    var now = Date.now(), self = this;
    var out = [];
    SENSORS.forEach(function (s) {
      var r = self.reading(s, now, true);
      if (r) out.push(r);
      else out.push({ type: 'reading', sensorId: s.id, ts: self.boot - s.silentHours * HOUR, temp: null, hum: null, co2: null, radon: null, level: null, ec: null, stale: true });
    });
    return Promise.resolve(out);
  };

  /* 간격(step)이 1시간 이하면 그 시각의 값, 더 길면 구간 안 12개 표본의 평균(다운샘플링).
   * 기간·간격은 화면이 정하므로 임의 구간(수 분 ~ 90일)도 같은 방식으로 만들어집니다. */
  MockSource.prototype._bucket = function (s, m, t0, step) {
    var self = this;
    if (step <= HOUR) return this.valueAt(s, m, t0);
    var sum = 0, cnt = 0;
    for (var i = 0; i < 12; i++) {
      var v = self.valueAt(s, m, t0 + step * i / 12);
      if (v !== null) { sum += v; cnt++; }
    }
    return cnt ? sum / cnt : null;
  };

  MockSource.prototype.history = function (q) {
    var s = SENSORS.filter(function (x) { return x.id === String(q.sensorId); })[0];
    var out = [];
    if (!s) return Promise.resolve(out);
    var n = Math.floor((q.to - q.from) / q.stepMs) + 1;
    for (var i = 0; i < n; i++) {
      var t = q.from + i * q.stepMs;
      out.push({ t: t, v: this._bucket(s, q.metric, t, q.stepMs) });
    }
    return Promise.resolve(out);
  };

  /* 출입 이벤트: 오늘 09:00 부터 1분 단위로 결정적으로 생성 (완료된 분만) */
  MockSource.prototype._advance = function (nowMs) {
    var E = this._ev;
    var day = g.CaveUtil.ymd(nowMs);
    var STEP = MIN;
    if (E.day !== day) {
      E.day = day; E.cur = 0; E.inside = []; E.list = []; E.nextId = 1;
      E.cursor = g.CaveUtil.startOfDay(nowMs) + 9 * HOUR;
    }
    var fresh = [];
    while (E.cursor + STEP <= nowMs) {
      var t = E.cursor, end = t + STEP;
      E.cursor = end;
      var peopleAt = Math.max(0, Math.round(45 * this.vis(end) + (this.vis(end) > 0 ? 3 * noise(7 + Math.floor(end / 600000) % 100000) : 0)));
      var diff = peopleAt - E.cur;
      var k = (noise(t / STEP % 100000 + 0.5) + 1) / 2 < 0.15 * this.vis(t) ? 1 : 0;
      var ins = Math.max(0, diff) + k;
      var outs = Math.min(E.cur + ins, Math.max(0, -diff) + k);
      var i;
      for (i = 0; i < ins; i++) {
        var id = E.nextId++;
        E.inside.push(id);
        fresh.push({ t: t + Math.floor((i + 0.3) / ins * STEP), id: id, dir: 'in', cam: 'cctv1' });
      }
      for (i = 0; i < outs; i++) {
        fresh.push({ t: t + Math.floor((i + 0.75) / outs * STEP), id: E.inside.shift(), dir: 'out', cam: 'cctv1' });
      }
      E.cur = E.cur + ins - outs;
    }
    fresh.sort(function (a, b) { return a.t - b.t; });
    E.list = E.list.concat(fresh);
    return fresh;
  };

  MockSource.prototype.accessEvents = function (q) {
    this._advance(Date.now());
    return Promise.resolve(this._ev.list.filter(function (e) { return e.t >= q.from && e.t <= q.to; }));
  };

  MockSource.prototype.retryCamera = function () { return Promise.resolve(false); };

  MockSource.prototype.start = function (emit) {
    var self = this;
    this.emit = emit;
    this._advance(Date.now()); // 지금까지 분량은 accessEvents 로 읽으므로 발행하지 않음
    this.timer = setInterval(function () {
      var now = Date.now();
      SENSORS.forEach(function (s) {
        var r = self.reading(s, now, true);
        if (r) emit(r);
      });
      self._advance(now).forEach(function (e) { emit({ type: 'access', t: e.t, id: e.id, dir: e.dir, cam: e.cam }); });
      CAMERAS.forEach(function (c) { if (c.online) emit({ type: 'camera', camId: c.id, online: true, lastSeen: now }); });
    }, this.cfg.source.refreshMs);
  };
  MockSource.prototype.stop = function () { if (this.timer) clearInterval(this.timer); this.timer = null; };

  g.CaveSources = g.CaveSources || {};
  g.CaveSources.mock = MockSource;
})(window);
