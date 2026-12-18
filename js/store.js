/*
 * 화면이 보는 데이터 저장소. 소스(mock/rest/websocket/mqtt)가 보내는 이벤트를 받아
 * 최신값·출입기록을 보관하고, 이력(차트)은 필요할 때 소스에 요청해 캐시합니다.
 * 화면 코드는 소스 종류를 모릅니다.
 */
(function (g) {
  var U = g.CaveUtil;
  var MIN = 60000, HOUR = 3600000;

  function Store(source, cfg, onChange) {
    this.source = source;
    this.cfg = cfg;
    this.onChange = onChange || function () {};
    this.site = {};
    this.sensors = [];
    this.cameras = [];
    this.readings = {};   // 센서ID → {ts,temp,hum,co2,radon,rtemp,rhum,level,ec}  (radon·rtemp·rhum: S6, level·ec: S4, 온도·습도·CO2 는 S4·S6 에도 있음)
    this.events = [];     // 오늘 출입 이벤트 (시간순)
    this.eventDay = null;
    this.cache = {};      // 이력 캐시
    this.lastGood = {};
    this.pending = {};
    this.ready = false;
    this.error = null;
    this.lastRx = null;   // 가장 최근 수신 시각
  }

  Store.prototype.boot = function () {
    var self = this;
    return this.source.init().then(function (c) {
      self.site = c.site || {};
      self.sensors = c.sensors || [];
      self.cameras = (c.cameras || []).map(function (x) { return Object.assign({ online: false, lastSeen: null, stream: null }, x); });
      return Promise.all([
        self.source.latest().catch(function () { return []; }),
        self.loadToday()
      ]);
    }).then(function (r) {
      r[0].forEach(function (x) { self.apply(x, true); });
      self.ready = true;
      self.source.start(function (m) { self.apply(m); self.onChange(); });
      self.onChange();
    }).catch(function (e) {
      self.error = e; self.ready = true; self.onChange();
      console.error('[store] boot failed', e);
    });
  };

  Store.prototype.loadToday = function () {
    var self = this;
    var now = Date.now(), d0 = U.startOfDay(now);
    this.eventDay = d0;
    return this.source.accessEvents({ from: d0, to: now }).then(function (a) {
      self.events = a.slice().sort(function (x, y) { return x.t - y.t; });
    }).catch(function () { self.events = []; });
  };

  Store.prototype.apply = function (m, silent) {
    if (m.type === 'reading') {
      if (m.ts === null) return;
      var cur = this.readings[m.sensorId];
      if (cur && cur.ts > m.ts) return;
      var nz = function (v) { return v === undefined ? null : v; };
      this.readings[m.sensorId] = { ts: m.ts, temp: m.temp, hum: m.hum, co2: m.co2, radon: nz(m.radon), level: nz(m.level), ec: nz(m.ec), rtemp: nz(m.rtemp), rhum: nz(m.rhum), stale: !!m.stale };
      if (!m.stale && (this.lastRx === null || m.ts > this.lastRx)) this.lastRx = m.ts;
    } else if (m.type === 'camera') {
      var c = this.cameras.filter(function (x) { return x.id === m.camId; })[0];
      if (c) { c.online = m.online; if (m.lastSeen) c.lastSeen = m.lastSeen; if (m.online || m.lastSeen) c.pending = false; }
    } else if (m.type === 'access') {
      if (U.startOfDay(m.t) !== this.eventDay) { this.eventDay = U.startOfDay(m.t); this.events = []; }
      var last = this.events[this.events.length - 1];
      if (!last || m.t >= last.t) {
        if (!last || last.t !== m.t || last.id !== m.id || last.dir !== m.dir) this.events.push({ t: m.t, id: m.id, dir: m.dir, cam: m.cam });
      }
    }
  };

  /* ── 센서별 측정 항목 ──
   * 1순위: 서버 /config 의 sensors[].metrics 가 있으면 거기에 적힌 항목(화면 항목명 또는 config.metricFields 의 서버 필드명).
   * 2순위: config 의 metricSensors 에 적힌 센서에서만 해당 항목을 씁니다. 적혀 있지 않은 항목(온도·습도·CO2)은 모든 센서에 있습니다.
   */
  Store.prototype.has = function (sensorId, metric) {
    var id = String(sensorId);
    var s = this.sensors.filter(function (x) { return String(x.id) === id; })[0];
    if (s && Array.isArray(s.metrics)) {
      var mf = (this.cfg.metricFields || {})[metric], names = [metric].concat(mf && mf.fields ? mf.fields : []);
      return names.some(function (n) { return s.metrics.indexOf(n) >= 0; });
    }
    var list = (this.cfg.metricSensors || {})[metric];
    if (!list) return true;
    return list.indexOf(id) >= 0 || !!(s && list.indexOf(s.name) >= 0);
  };

  /* 수신 상태(값 판정과 무관): 마지막 수신이 offAfterMs 안이면 ok. 수위 탭의 상태 카드가 씁니다. */
  Store.prototype.reception = function (sensorId, now) {
    var r = this.readings[sensorId];
    var ok = !!(r && !r.stale && r.ts !== null && now - r.ts <= this.cfg.offAfterMs);
    return { ok: ok, ts: r && r.ts !== null ? r.ts : null };
  };

  /* ── 상태 판정 ── */
  Store.prototype.level = function (metric, v) {
    var t = this.cfg.thresholds[metric];
    if (!t || v === null || v === undefined) return 'ok';
    return v >= t.alert ? 'alert' : v >= t.warn ? 'warn' : 'ok';
  };
  Store.prototype.statusOf = function (sensorId, now) {
    var r = this.readings[sensorId];
    if (!r || r.stale || r.ts === null || now - r.ts > this.cfg.offAfterMs) return { key: 'off', co2: 'ok', radon: 'ok', r: r || null };
    var lc = this.level('co2', r.co2), lr = this.has(sensorId, 'radon') ? this.level('radon', r.radon) : 'ok'; // 라돈은 S6만 판정
    var rank = { alert: 2, warn: 1, ok: 0 };
    var key = rank[lc] >= rank[lr] ? lc : lr;
    return { key: key, co2: lc, radon: lr, r: r };
  };

  /* ── 이력 (차트) ──
   * group : 같은 차트 설정(센서·지표·간격·기간종류)을 가리키는 키. 새 데이터가 오기 전까지 이전 결과를 보여줘 깜빡임을 막습니다.
   */
  Store.prototype.series = function (group, q, n) {
    var self = this;
    var key = group + '|' + q.from + '|' + q.to + '|' + q.stepMs;
    var hit = this.cache[key];
    if (hit && hit.exp && hit.exp <= Date.now()) { delete this.cache[key]; hit = null; }   // 실패 기록은 약 10초 뒤 만료 → 다시 요청
    if (hit) return hit;
    if (!this.pending[key]) {
      this.pending[key] = true;
      this.source.history(q).then(function (pts) {
        /* 점은 from + k*stepMs 격자에 오는 게 계약이지만, 어긋나도 가장 가까운 구간에 넣습니다.
         * 같은 구간에 여러 점이 오면 격자에 가장 가까운 점 하나만 씁니다(버리거나 밀어내지 않음). */
        var vals = new Array(n), dist = new Array(n);
        for (var i = 0; i < n; i++) { vals[i] = null; dist[i] = Infinity; }
        pts.forEach(function (p) {
          if (p.t === null || p.t === undefined) return;
          var i = Math.round((p.t - q.from) / q.stepMs), d = Math.abs(p.t - (q.from + i * q.stepMs));
          if (i >= 0 && i < n && (d < dist[i] || (d === dist[i] && vals[i] === null))) { vals[i] = p.v; dist[i] = d; }
        });
        var entry = { vals: vals, n: n, from: q.from, stepMs: q.stepMs };
        self.cache[key] = entry;
        self.lastGood[group] = entry;
        var keys = Object.keys(self.cache);
        if (keys.length > 60) keys.slice(0, keys.length - 60).forEach(function (k) { delete self.cache[k]; });
        var gk = Object.keys(self.lastGood);
        if (gk.length > 80) gk.slice(0, gk.length - 80).forEach(function (k) { delete self.lastGood[k]; });
      }).catch(function (e) {
        console.warn('[store] history failed', e.message);
        var vals = []; for (var i = 0; i < n; i++) vals.push(null);
        self.cache[key] = { vals: vals, n: n, from: q.from, stepMs: q.stepMs, error: true, exp: Date.now() + 10000 };
      }).then(function () { delete self.pending[key]; self.onChange(); });
    }
    return this.lastGood[group] || null;
  };

  /* ── 출입 집계 ── */
  Store.prototype.access = function (nowMs) {
    var ev = this.events;
    var inN = 0, outN = 0, before = 0;
    ev.forEach(function (e) {
      var d = e.dir === 'in' ? 1 : -1;
      if (d > 0) inN++; else outN++;
      if (e.t <= nowMs - HOUR) before += d;
    });
    return { inToday: inN, outToday: outN, now: inN - outN, ago1h: before };
  };

  Store.prototype.retryCamera = function (id) { return this.source.retryCamera ? this.source.retryCamera(id) : Promise.resolve(false); };

  g.CaveStore = Store;
})(window);
