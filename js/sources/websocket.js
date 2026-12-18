/*
 * WebSocket 소스. 목록·이력은 REST, 실시간 값은 WebSocket 으로 받습니다.
 * 서버는 JSON 한 건씩 보냅니다 (README 의 "데이터 계약" 참고):
 *   {"type":"reading","sensorId":5,"ts":1764829800000,"temp":13.0,"hum":99.5,"co2":1500,"radon":120}   (radon 은 S6, level·ec 는 S4 만 보냄)
 *   {"type":"camera","camId":"cctv1","online":true,"lastSeen":1764829800000}
 *   {"type":"access","t":1764829800000,"id":12,"dir":"in","cam":"cctv1"}
 * 연결이 끊기면 1초 → 최대 15초 간격으로 다시 연결합니다.
 */
(function (g) {
  var R = g.CaveSources.rest, N = R.util;
  function WebSocketSource(cfg) { R.call(this, cfg); this.ws = null; this.retry = 0; this.stopped = false; this.rt = null; }
  WebSocketSource.prototype = Object.create(R.prototype);
  WebSocketSource.prototype.start = function (emit) {
    this.emit = emit; this.stopped = false; this.connect();
  };
  WebSocketSource.prototype.connect = function () {
    var self = this;
    if (this.stopped) return;
    var ws = new WebSocket(this.cfg.source.websocket.url);
    this.ws = ws;
    ws.onopen = function () { self.retry = 0; };
    ws.onmessage = function (m) {
      var o; try { o = JSON.parse(m.data); } catch (e) { return; }
      var list = Array.isArray(o) ? o : [o];
      list.forEach(function (x) {
        if (x.type === 'reading') self.emit(N.normReading(x));
        else if (x.type === 'camera') self.emit(N.normCamera(x));
        else if (x.type === 'access') self.emit(N.normAccess(x));
      });
    };
    ws.onclose = function () {
      if (self.stopped) return;
      var wait = Math.min(15000, 1000 * Math.pow(2, self.retry++));
      self.rt = setTimeout(function () { self.connect(); }, wait);
    };
    ws.onerror = function () { try { ws.close(); } catch (e) {} };
  };
  WebSocketSource.prototype.stop = function () {
    this.stopped = true; clearTimeout(this.rt);
    if (this.ws) try { this.ws.close(); } catch (e) {}
  };
  g.CaveSources.websocket = WebSocketSource;
})(window);
