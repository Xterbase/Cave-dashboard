/*
 * 동굴 대시보드 설정.
 * 센서/카메라 연동 방식이 정해지면 source.type 과 해당 옵션만 바꾸면 됩니다.
 * URL 쿼리로도 덮어쓸 수 있습니다. 예) ?source=rest&base=/api  /  ?refresh=2000
 */
window.CAVE_CONFIG = {
  siteName: '동굴 환경 모니터링',
  siteLabel: '1지점',

  /* 화면의 모든 날짜·시각 표시와 '하루 경계(자정)'는 브라우저가 아니라 이 시간대 기준입니다.
   * 서버가 시간대 표시 없이(예: '2026-12-07 10:00:00') 보내는 시각도 이 시간대로 해석합니다(rest.js toMs). */
  timeZone: 'Asia/Seoul',

  /* ── 데이터 소스 ──────────────────────────────────────────────
   * type: 'mock' | 'rest' | 'websocket' | 'mqtt'
   *  - mock      : 브라우저 안에서 만든 모의 데이터 (기본값)
   *  - rest      : REST 폴링.   GET {base}/sensors, /sensors/latest, /history, /access-events ...
   *  - websocket : 실시간 푸시 + REST (이력/목록)
   *  - mqtt      : MQTT over WebSocket(브로커의 ws 리스너 필요) + REST (이력/목록)
   * 메시지/응답 형식은 README.md 의 "데이터 계약" 참고.
   */
  source: {
    type: 'mock',
    refreshMs: 3000,                 // 값 갱신 주기 (mock 발행 간격 / rest 폴링 간격)
    rest: { base: '/api' },
    websocket: { url: (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/stream' }, // 기본: 같은 서버의 /stream
    mqtt: {
      url: 'ws://localhost:9001',    // 브로커 WebSocket 주소
      topicPrefix: 'cave/site1',     // cave/site1/sensor/<id>/reading, cave/site1/camera/<id>/status, cave/site1/access
      username: '', password: ''
    }
  },

  /* ── 상태 판정 기준 ───────────────────────────────────────────
   * co2   : 시안 값(1,500 주의 / 1,800 경고)
   * radon : 실내공기질 관리법 권고기준 148 Bq/m³ 를 주의로 둔 임시값.
   *         경고 300 Bq/m³ 는 임의 설정이므로 운영 기준 확정 필요.
   */
  thresholds: {
    co2: { warn: 1500, alert: 1800 },
    radon: { warn: 148, alert: 300 }
    /* level(수위)·ec(전기전도도) 는 판정 기준이 없어 임계값을 두지 않습니다. */
  },

  /* ── 센서별 측정 항목 ─────────────────────────────────────────
   * 온도·습도·CO2 는 모든 센서에 있습니다. 아래 항목은 값이 있는 센서만 적습니다(센서 ID 또는 이름).
   * 여기에 없는 센서에서는 그 항목을 화면 어디에도 표시하지 않습니다.
   *  - radon : S6 에만 있음
   *  - level : 수위, S4 에만 있음.        필드명·단위는 임시값 (level, cm)
   *  - ec    : 전기전도도, S4 에만 있음.  필드명·단위는 임시값 (ec, µS/cm)
   * 수위·전기전도도의 실제 컬럼명과 단위는 DB 연결 후 확정해야 합니다.
   */
  /* 2026-12-11(b): S4 = 수위·전기전도도 + 온도·습도·CO2, S6 = 라돈 + 라돈센서 온도·습도 + 온도·습도·CO2 (온도·습도 2쌍) */
  metricSensors: {
    radon: ['6', 'S6'],
    rtemp: ['6', 'S6'],
    rhum: ['6', 'S6'],
    level: ['4', 'S4'],
    ec: ['4', 'S4']
  },
  /* 서버 /config 의 sensors[].metrics (예: ['temp','hum','co2','level','ec']) 가 있으면 그것을 먼저 따르고,
   * 없을 때만 위 metricSensors 를 씁니다(store.js has()). metrics 에는 화면 항목명 또는 아래 서버 필드명을 적을 수 있습니다. */

  /* ── 항목별 서버 필드·단위 환산 ──────────────────────────────
   * fields    : 서버 JSON(최신값·실시간)의 필드명 후보. 앞에서부터 값이 있는 첫 필드를 쓰고,
   *             /history 요청의 metric 값으로는 첫 항목을 보냅니다.
   * scale     : 서버 값 × scale = 화면 단위 값. 응답(최신값·이력)에 모두 곱합니다.
   * provisional : true 면 필드명·단위가 아직 임시값(수위 탭 안내문에 '임시'로 표시).
   * 예) 수위를 서버가 m 로 주면 scale: 100 (→ cm), 전기전도도를 mS/cm 로 주면 scale: 1000 (→ µS/cm).
   * 아래 level/ec 의 필드명·scale 은 임시값이며 실제 DB 컬럼과 단위가 정해지면 여기만 고치면 됩니다.
   */
  metricFields: {
    temp: { fields: ['temp'], scale: 1 },
    hum: { fields: ['hum'], scale: 1 },
    co2: { fields: ['co2'], scale: 1 },
    radon: { fields: ['radon'], scale: 1 },
    rtemp: { fields: ['radon_temp'], scale: 1 },    /* sensor_db.radon_data.temperature (℃) */
    rhum: { fields: ['radon_hum'], scale: 1 },      /* sensor_db.radon_data.humidity (%) */
    /* ── 학교 DB(monitoring_db.water_sensor) 연결 설정 ──
     * 아래 두 줄이 서버(backend/main.py)의 컬럼과 맞물립니다. 화면 표시를 바꾸려면 이 두 줄만 고치면 됩니다.
     * level : water_level_m (미터) × 100 → cm
     * ec    : 사용자가 정한 power_vin_v (원래는 공급전압 컬럼, 단위 V). 값 그대로(scale 1)이고, 단위는 µS/cm 가 아니라 V 로 표시합니다.
     *         나중에 진짜 전도도(conductivity_ms_cm, mS/cm)로 바꿀 때는 다음 한 줄로 교체:
     *           ec: { fields: ['conductivity_ms_cm'], scale: 1000, provisional: true, unit: 'µS/cm', dec: 0, minSpan: 20, max: 1000 }
     * label/unit/dec/minSpan/max 는 선택 항목으로, rest·websocket·mqtt 소스에서만 화면 표시(META)를 덮어씁니다(mock 은 그대로). */
    level: { fields: ['water_level_m'], scale: 100 },
    /* 2026-12-11: 전기전도도를 실제 컬럼 monitoring_db.water_sensor.conductivity_ms_cm (mS/cm) 로 바로잡음. 값 그대로(scale 1) mS/cm 로 표시 */
    ec: { fields: ['conductivity_ms_cm'], scale: 1, label: '전기전도도', unit: 'mS/cm', dec: 3, minSpan: 0.02, max: 1 }
  },

  /* ── /history 데이터 계약 (rest/websocket/mqtt 공통) ─────────────
   * 요청  GET {base}/history?sensor=<ID>&metric=<서버 필드명>&from=<ms>&to=<ms>&step=<ms>
   *  - from 은 step 격자에 맞춰 내려 보냅니다: 한국 시간 자정부터 step 간격으로 센 시각(하루 단위 step 이면 한국 시간 자정).
   *    예) step=1시간이면 from 은 정각, step=1일이면 from 은 00:00(KST).
   *  - to 는 임의 시각(ms, 현재 이하), step 은 60000 ~ 2678400000 (분·시간·일 단위, 2026-12-17 부터 기간 길이 제한 없음·점은 최대 2000개. 서버가 길이에 맞춰 집계 테이블을 읽음).
   * 응답  {points:[{t:<구간 시작 ms>, v:<값 또는 null>}, ...]}
   *  - 집계는 평균(avg): 구간 [t, t+step) 안의 측정값 평균. 구간에 값이 없으면 null 이거나 생략.
   *  - t 는 격자(from + k*step) 위의 시각이어야 합니다. 어긋나면 화면이 가장 가까운 구간에 넣습니다
   *    (store.js series: 같은 구간에 여럿이면 격자에 가장 가까운 점 하나만 씀).
   * 모의 데이터(mock.js _bucket)의 의미: step 이 1시간 이하면 t 시각의 값, 1시간보다 크면 [t, t+step) 안 12개 표본의 평균.
   */

  /* 마지막 수신 후 이 시간이 지나면 '수신 없음' 으로 표시 */
  offAfterMs: 15 * 60 * 1000,

  /* 동굴 적정 인원. null 이면 KPI 카드에서 생략 (시안에는 '[적정 인원]' 자리표시) */
  capacity: null,

  /* 카메라 영상. 소스가 내려주는 stream 정보가 없을 때의 기본값 */
  stream: {
    /* 'image'(스냅샷 주기 갱신) | 'mjpeg' | 'hls' | 'sample'(시안 사진) */
    snapshotRefreshMs: 1000
  }
};

(function applyQuery() {
  try {
    var q = new URLSearchParams(location.search);
    var c = window.CAVE_CONFIG;
    if (q.get('source')) c.source.type = q.get('source');
    if (q.get('refresh')) c.source.refreshMs = Math.max(500, +q.get('refresh') || c.source.refreshMs);
    if (q.get('base')) c.source.rest.base = q.get('base');
    if (q.get('ws')) c.source.websocket.url = q.get('ws');
    if (q.get('mqtt')) c.source.mqtt.url = q.get('mqtt');
  } catch (e) { /* ignore */ }
})();
