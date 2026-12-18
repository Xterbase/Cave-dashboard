/*
 * MQTT 소스 (브라우저는 WebSocket 리스너로만 접속 가능). 목록·이력은 REST.
 * 토픽 (topicPrefix 기본 cave/site1):
 *   {prefix}/sensor/<센서ID>/reading   {"ts":..., "temp":..., "hum":..., "co2":..., "radon":...}   (radon 은 S6, level·ec 는 S4 만 보냄)
 *   {prefix}/camera/<카메라ID>/status  {"online":true, "lastSeen":...}
 *   {prefix}/access                    {"t":..., "id":12, "dir":"in", "cam":"cctv1"}
 * 마지막 값은 retained 로 발행하면 화면을 열자마자 현재 값이 보입니다.
 * mqtt.js 라이브러리는 필요할 때만 CDN 에서 불러옵니다 (오프라인 배포 시 js/vendor/ 로 옮기세요).
 */
(function (g) {
  var R = g.CaveSources.rest, N = R.util;
  var LIB = 'https://cdn.jsdelivr.net/npm/mqtt@5.10.1/dist/mqtt.min.js';
  function loadLib() {
    if (g.mqtt) return Promise.resolve();
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = LIB; s.onload = res; s.onerror = function () { rej(new Error('mqtt.js 로드 실패')); };
      document.head.appendChild(s);
    });
  }
  function MqttSource(cfg) { R.call(this, cfg); this.client = null; }
  MqttSource.prototype = Object.create(R.prototype);
  MqttSource.prototype.start = function (emit) {
    var self = this, c = this.cfg.source.mqtt;
    this.emit = emit;
    loadLib().then(function () {
      var opt = {}; if (c.username) { opt.username = c.username; opt.password = c.password; }
      var client = g.mqtt.connect(c.url, opt);
      self.client = client;
      client.on('connect', function () { client.subscribe([c.topicPrefix + '/sensor/+/reading', c.topicPrefix + '/camera/+/status', c.topicPrefix + '/access']); });
      client.on('message', function (topic, payload) {
        var o; try { o = JSON.parse(payload.toString()); } catch (e) { return; }
        var parts = topic.slice(c.topicPrefix.length + 1).split('/');
        if (parts[0] === 'sensor') { o.sensorId = parts[1]; self.emit(N.normReading(o)); }
        else if (parts[0] === 'camera') { o.camId = parts[1]; self.emit(N.normCamera(o)); }
        else if (parts[0] === 'access') self.emit(N.normAccess(o));
      });
    }).catch(function (e) { console.warn('[mqtt]', e.message); });
  };
  MqttSource.prototype.stop = function () { if (this.client) this.client.end(true); };
  g.CaveSources.mqtt = MqttSource;
})(window);
