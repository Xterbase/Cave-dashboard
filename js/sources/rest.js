/*
 * REST 소스 (폴링). 센서/카메라 목록·이력·출입기록은 REST 로 받고,
 * 최신값은 refreshMs 마다 /sensors/latest, /cameras/status 를 불러옵니다.
 * websocket.js / mqtt.js 는 이 클래스를 상속해 '최신값' 경로만 푸시로 바꿉니다.
 * 응답 형식은 README.md 의 "데이터 계약" 참고.
 */
(function (g) {
  /* 시각 해석. 숫자는 초(<1e11) 또는 ms. 문자열은 'Z'·'+09:00' 같은 오프셋이 있으면 그대로,
   * 오프셋이 없는 'YYYY-MM-DD HH:mm:ss' / 'YYYY-MM-DDTHH:mm' / 'YYYY-MM-DD' 는 config.timeZone(기본 Asia/Seoul)의 시각으로 봅니다
   * (브라우저 시간대에 따라 달라지지 않게). */
  var NOTZ = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/;
  function toMs(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return v < 1e11 ? v * 1000 : v; // 초 단위면 ms 로
    var m = NOTZ.exec(String(v).trim());
    if (m) return g.CaveUtil.make(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) + (m[7] ? Math.round(+('0.' + m[7]) * 1000) : 0);
    var t = Date.parse(v);
    return isNaN(t) ? null : t;
  }
  function num(v) { return v === null || v === undefined || v === '' || isNaN(+v) ? null : +v; }

  /* 항목별 서버 필드명·단위 환산(config.metricFields). 설정이 없으면 항목명 그대로, 환산 1 */
  function fieldMap(m) {
    var c = (g.CAVE_CONFIG && g.CAVE_CONFIG.metricFields || {})[m];
    return c && c.fields && c.fields.length ? { fields: c.fields, scale: c.scale === undefined ? 1 : c.scale } : { fields: [m], scale: 1 };
  }
  function scaled(v, scale) { return v === null || scale === 1 ? v : +(v * scale).toFixed(6); }
  function pick(o, m) {   // 후보 필드 중 값이 있는 첫 필드를 화면 단위로
    var f = fieldMap(m);
    for (var i = 0; i < f.fields.length; i++) if (o[f.fields[i]] !== undefined && o[f.fields[i]] !== null) return scaled(num(o[f.fields[i]]), f.scale);
    return null;
  }

  function normReading(o) {
    var id = o.sensorId !== undefined ? o.sensorId : (o.sensor_id !== undefined ? o.sensor_id : o.id);
    return { type: 'reading', sensorId: String(id), ts: toMs(o.ts !== undefined ? o.ts : o.time),
      temp: pick(o, 'temp'), hum: pick(o, 'hum'), co2: pick(o, 'co2'), radon: pick(o, 'radon'), rtemp: pick(o, 'rtemp'), rhum: pick(o, 'rhum'),
      /* S4 전용 임시 항목(수위·전기전도도): 서버 필드명·단위 환산은 config.metricFields 에서 맞춥니다. */
      level: pick(o, 'level'), ec: pick(o, 'ec') };
  }
  function normCamera(o) {
    var id = o.camId !== undefined ? o.camId : o.id;
    return { type: 'camera', camId: String(id), online: !!o.online, lastSeen: toMs(o.lastSeen !== undefined ? o.lastSeen : o.last_seen) };
  }
  function normAccess(o) {
    return { type: 'access', t: toMs(o.t !== undefined ? o.t : o.ts), id: o.id, dir: o.dir === 'out' ? 'out' : 'in', cam: String(o.cam !== undefined ? o.cam : o.camId) };
  }

  function RestSource(cfg) {
    this.isMock = false;
    this.cfg = cfg;
    this.base = (cfg.source.rest.base || '/api').replace(/\/$/, '');
    this.timer = null;
    this.emit = function () {};
    this.lastAccessT = 0;
  }
  RestSource.prototype.get = function (path, params) {
    var qs = params ? '?' + Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&') : '';
    return fetch(this.base + path + qs, { headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error(path + ' → HTTP ' + r.status);
      return r.json();
    });
  };
  RestSource.prototype.init = function () {
    return this.get('/config').then(function (c) {
      c.sensors = (c.sensors || []).map(function (s) { s.id = String(s.id); return s; });
      c.cameras = (c.cameras || []).map(function (x) { x.id = String(x.id); x.lastSeen = toMs(x.lastSeen); return x; });
      return c;
    });
  };
  RestSource.prototype.latest = function () {
    return this.get('/sensors/latest').then(function (a) { return a.map(normReading); });
  };
  RestSource.prototype.cameraStatus = function () {
    return this.get('/cameras/status').then(function (a) { return a.map(normCamera); });
  };
  RestSource.prototype.history = function (q) {
    /* 계약은 config.js 의 '/history 데이터 계약' 참고: from 은 step 격자(한국 시간 자정 기준)에 맞춰 보내고, 응답 v 는 구간 평균 */
    var f = fieldMap(q.metric);
    return this.get('/history', { sensor: q.sensorId, metric: f.fields[0], from: q.from, to: q.to, step: q.stepMs }).then(function (r) {
      return (r.points || r).map(function (p) { return { t: toMs(p.t), v: scaled(num(p.v), f.scale) }; });
    });
  };
  RestSource.prototype.accessEvents = function (q) {
    var self = this;
    return this.get('/access-events', { from: q.from, to: q.to }).then(function (a) {
      var list = a.map(normAccess);
      list.forEach(function (e) { if (e.t > self.lastAccessT) self.lastAccessT = e.t; });
      return list;
    });
  };
  RestSource.prototype.retryCamera = function (id) {
    return fetch(this.base + '/cameras/' + encodeURIComponent(id) + '/reconnect', { method: 'POST' })
      .then(function (r) { return r.ok; }).catch(function () { return false; });
  };

  RestSource.prototype.poll = function () {
    var self = this;
    this.latest().then(function (a) { a.forEach(self.emit); }).catch(function (e) { console.warn('[rest] latest', e.message); });
    this.cameraStatus().then(function (a) { a.forEach(self.emit); }).catch(function () {});
    this.get('/access-events', { from: this.lastAccessT + 1, to: Date.now() }).then(function (a) {
      a.map(normAccess).forEach(function (e) { if (e.t > self.lastAccessT) { self.lastAccessT = e.t; self.emit(e); } });
    }).catch(function () {});
  };
  RestSource.prototype.start = function (emit) {
    var self = this;
    this.emit = emit;
    this.poll();
    this.timer = setInterval(function () { self.poll(); }, this.cfg.source.refreshMs);
  };
  RestSource.prototype.stop = function () { if (this.timer) clearInterval(this.timer); this.timer = null; };

  RestSource.util = { toMs: toMs, num: num, fieldMap: fieldMap, normReading: normReading, normCamera: normCamera, normAccess: normAccess };
  g.CaveSources = g.CaveSources || {};
  g.CaveSources.rest = RestSource;
})(window);
