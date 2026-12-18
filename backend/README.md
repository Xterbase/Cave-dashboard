<1. 개요>

이 폴더(backend/)는 동굴 환경 모니터링 대시보드의 로컬 백엔드입니다.
학교 MariaDB 를 읽기 전용으로 조회해서, 대시보드(js/sources/rest.js)가 기대하는 REST 형식으로 내려주고,
같은 서버가 대시보드 화면(index.html, js/, assets/)도 함께 띄웁니다.

- 1.1 구성 -
  main.py            서버 전체 (FastAPI + PyMySQL)
  requirements.txt   필요한 파이썬 패키지
  .env.example       접속 정보 양식 (값이 비어 있음)
  .gitignore         .env 가 git 에 올라가지 않게 함
  README.md          이 문서

- 1.2 데이터 대응 -
  센서(sensor_db.sensor_data)   sensor_id 1~9  →  대시보드 S1~S9
    temperature → 온도(temp)   humidity → 습도(hum)   co2 → CO2(co2)   timestamp → 측정 시각
  수위(monitoring_db.water_sensor)  →  S4 에 붙임
    water_level_m → 수위. 미터 값을 화면에서 ×100 해서 cm 로 표시
    power_vin_v   → 전기전도도 자리(사용자가 선택). 값 그대로, 화면 단위는 V (µS/cm 아님), '임시' 표시
    timestamp     → 측정 시각
  라돈: 아직 DB 에 없어서 /config 와 최신값에 넣지 않습니다. 화면에는 라돈 탭·카드가 나타나지 않습니다.
  CCTV: 자리는 모의 화면과 같은 CCTV1~5(좌표·구역 포함)를 /config 에 내려 주고, 영상·출입은 아직 없어 '연결 전' 빈 칸으로만 보여 줍니다. /cameras/status 와 /access-events 는 빈 목록입니다.


<2. 준비와 실행>

- 2.1 파이썬 패키지 설치 -
  터미널에서 이 backend 폴더로 이동한 뒤:
    python3 -m venv .venv
    source .venv/bin/activate
    pip install -r requirements.txt
  (VSCode 에서는 Cmd+Shift+P → 'Python: Select Interpreter' 로 .venv 를 고르면 됩니다.)

- 2.2 접속 정보 입력 (.env) -
    cp .env.example .env
  .env 를 열어 DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, SENSOR_DB_NAME, WATER_DB_NAME 을 직접 채웁니다.
  - 이 값들은 코드와 README, 로그 어디에도 적혀 있지 않습니다. .env 에만 있습니다.
  - .env 는 .gitignore 에 들어 있어 git 에 올라가지 않습니다. 메신저·스크린샷으로 공유하지 마세요.
  - 가능하면 이 서버용으로 SELECT 권한만 있는 DB 계정을 따로 받아서 쓰세요. 코드도 SELECT 만 실행하고
    세션을 READ ONLY 로 열지만, 계정 권한이 가장 확실한 안전장치입니다.

- 2.3 실행 -
  backend 폴더에서:
    python main.py
  또는
    uvicorn main:app --host 127.0.0.1 --port 8000
  VSCode 에서는 main.py 를 열고 오른쪽 위 ▶ (Run Python File) 로 실행해도 됩니다.
  시작할 때 .env 값이 비어 있으면 어떤 항목이 비었는지 한국어로 알려주고 멈춥니다.

- 2.4 화면 열기 -
  브라우저에서 http://localhost:8000/ 을 엽니다. 자동으로 REST 모드(?source=rest&base=/api)로 열립니다.
  - 직접 주소를 쓸 때:  http://localhost:8000/index.html?source=rest&base=/api
  - 기본값을 REST 로 영구히 바꾸려면 js/config.js 의 source.type 을 'mock' → 'rest' 로 고치면
    주소에 ?source 를 붙이지 않아도 REST 로 동작합니다. (mock 으로 되돌리면 모의 데이터)
  - index.html 을 더블클릭(file://)으로 열면 /api 가 없어서 동작하지 않습니다. 반드시 위 주소로 여세요.

- 2.5 동작 확인 -
  http://localhost:8000/api/health   → {"ok":true, "sensor_latest_ms":..., "water_latest_ms":...}
    DB 연결과 두 테이블의 가장 최근 시각(ms)만 보여줍니다. 접속 정보는 나오지 않습니다.
    시각이 오래됐다면 DB 가 최근 데이터를 받지 않는 것이라 화면에 '수신 없음'으로 나옵니다.
  http://localhost:8000/api/config
  http://localhost:8000/api/sensors/latest


<3. API>

모든 시각은 밀리초(ms) epoch 입니다. DB 의 datetime 은 한국 시간(+09:00)으로 간주합니다.

- 3.1 GET /api/config -
  {site:{subtitle}, sensors:[...], cameras:[{id,name,short,x,y,sensors,online:false,pending:true,stream:null,lastSeen:null}, ... CCTV1~5]}
  S1~S9 가 나옵니다. metrics 는 센서마다 temp, hum, co2 이고 S4 만 water_level_m, power_vin_v, conductivity_ms_cm, water_temp_degc 가 더해집니다.
  지도 위치(x, y, %)는 대시보드 모의 데이터의 도면 좌표를 그대로 썼습니다 (main.py 의 LAYOUT).
  실제 센서 위치와 다르면 LAYOUT 의 숫자만 고치면 됩니다.

- 3.2 GET /api/sensors/latest -
  [{sensorId:"1", ts, temp, hum, co2}, ... , S4 는 water_level_m, power_vin_v, water_temp_degc, conductivity_ms_cm 포함]
  2초 동안 결과를 재사용합니다(대시보드가 3초마다 부르므로 DB 부하를 줄임).
  S4 의 ts 는 환경센서(sensor_data) 최신 시각이고, 수위 테이블 시각과는 따로 구분하지 않습니다.

- 3.3 GET /api/history?sensor=4&metric=co2&from=...&to=...&step=... -
  {points:[{t, v}, ...]}
  - sensor: 4 또는 S4.  metric: temp, hum, co2 (센서), water_level_m, power_vin_v, water_temp_degc, conductivity_ms_cm (S4 만).
    그 센서에 없는 항목(라돈 포함)은 {points:[]} 입니다. 알 수 없는 값은 400/404 입니다.
  - step: 60000(1분) ~ 2678400000(31일), 1000 의 배수. 최대 2000 구간. 기간 길이 제한은 없음(2026-12-17, 이전 90일).
  - 길이가 2일 이상이고 step·격자가 5분/1시간/1일 칸에 맞으면 집계 테이블(monitoring_db.cave_agg_5m/1h/1d, agg.py 가 채움)에서 읽고,
    집계가 아직 안 된 최근 구간·가장자리는 원본으로 읽어 (합계, 건수)로 합칩니다(결과는 원본 AVG 와 같음). 집계가 없으면 원본만 읽되,
    원본으로 읽는 덩어리가 90일(RAW_SEGMENT_MAX_DAYS)을 넘으면 503. 끄는 스위치: .env 에 AGG_ENABLED=0. 1개월 테이블은 읽지 않음.
  - 대시보드가 from 을 한국 시간 자정 기준 step 격자에 맞춰 보냅니다. 서버는 from 을 기준으로
    [from + k*step, from + (k+1)*step) 구간마다 평균(AVG)을 구해 t = from + k*step 으로 내려줍니다.
    데이터가 없는 구간은 생략합니다. to == from 이면 그 시각 한 구간(예: 1시간 전 값 비교)입니다.
  - 결과는 20초 동안 재사용합니다.

- 3.4 GET /api/cameras/status, GET /api/access-events -
  [] (빈 목록). 카메라 자리 목록은 /config 가 담당하고, 상태·출입 원본이 아직 없어 빈 값입니다.
  나중에 영상을 붙일 때는 main.py 의 CAMERAS 항목에 stream(type: hls 또는 image, url) 을 넣고 pending 을 빼면 됩니다. 화면(dash.js camStream)이 그 16:9 자리에 재생합니다.

- 3.5 POST /api/cameras/<id>/reconnect -
  501 {"ok":false, ...}  (아직 연동 전)

- 3.6 오류 -
  DB 에 접속하지 못하거나 쿼리가 실패하면 503 {"error":"db_unavailable"} 입니다.
  콘솔 로그에는 오류 종류와 번호만 남고 호스트·계정·메시지는 남기지 않습니다.


<4. 사용하는 SQL>

전부 SELECT 이고 값은 모두 파라미터(%s)로 넘깁니다. 식별자(DB·테이블 이름)는 .env 에서 읽어 영문·숫자·밑줄만 허용하고,
컬럼 이름은 코드의 화이트리스트에서만 고릅니다. 접속할 때마다 세션에 아래 설정을 먼저 적용합니다.
  SET time_zone = '+09:00';                       -- datetime 을 한국 시간으로 해석 (서버 시간대 설정과 무관)
  SET SESSION TRANSACTION READ ONLY;
  SET SESSION max_statement_time = 20;            -- MariaDB 전용, 쿼리 1건 20초 제한 (STATEMENT_TIMEOUT_S)

- 4.1 센서 최신값 (센서 번호마다 1건씩) -
  SELECT UNIX_TIMESTAMP(`timestamp`), temperature, humidity, co2
  FROM <sensor_db>.sensor_data
  WHERE sensor_id = %s AND branch_id = %s
  ORDER BY `timestamp` DESC LIMIT 1

- 4.2 수위 최신값 -
  SELECT UNIX_TIMESTAMP(`timestamp`), water_level_m, power_vin_v, water_temp_degc, conductivity_ms_cm
  FROM <monitoring_db>.water_sensor
  WHERE 1=1 AND branch_id = %s
  ORDER BY `timestamp` DESC LIMIT 1

- 4.3 센서 이력 (서버에서 묶음) -
  SELECT FLOOR((UNIX_TIMESTAMP(`timestamp`) - %s) / %s) AS b, AVG(`<temperature|humidity|co2>`) AS v
  FROM <sensor_db>.sensor_data
  WHERE `timestamp` >= FROM_UNIXTIME(%s) AND `timestamp` < FROM_UNIXTIME(%s)
    AND sensor_id = %s AND branch_id = %s
  GROUP BY b ORDER BY b
  파라미터: from(초), step(초), from(초), from+구간수*step(초), 센서 번호, branch_id

- 4.4 수위 이력 -
  SELECT FLOOR((UNIX_TIMESTAMP(`timestamp`) - %s) / %s) AS b, AVG(`<water_level_m|power_vin_v|water_temp_degc|conductivity_ms_cm>`) AS v
  FROM <monitoring_db>.water_sensor
  WHERE `timestamp` >= FROM_UNIXTIME(%s) AND `timestamp` < FROM_UNIXTIME(%s) AND branch_id = %s
  GROUP BY b ORDER BY b

- 4.5 /api/health -
  SELECT UNIX_TIMESTAMP(MAX(`timestamp`)) FROM <sensor_db>.sensor_data WHERE 1=1 AND branch_id = %s
  SELECT UNIX_TIMESTAMP(MAX(`timestamp`)) FROM <monitoring_db>.water_sensor WHERE 1=1 AND branch_id = %s

WHERE 의 시간 조건에는 컬럼에 함수를 씌우지 않아서(FROM_UNIXTIME 은 상수 쪽에만 있음) 인덱스를 쓸 수 있습니다.
긴 조회도 원본 행을 서버로 가져오지 않고 DB 안에서 GROUP BY 로 묶은 결과(구간 수만큼)만 가져옵니다.


<5. DBeaver 에서 꼭 확인할 것>

센서 테이블은 약 2.8GB 입니다. 인덱스가 없으면 조회 때마다 테이블 전체를 읽어서 느리고 DB 에 부담이 됩니다.

- 5.1 인덱스가 있는지 확인 -
  DBeaver 의 SQL 편집기에서 (이름은 본인 환경에 맞게):
    SHOW INDEX FROM sensor_db.sensor_data;
    SHOW INDEX FROM monitoring_db.water_sensor;
  결과의 Key_name / Column_name 에서 다음이 있으면 좋습니다.
    sensor_data    (sensor_id, timestamp) 복합 인덱스, 또는 최소한 (timestamp) 인덱스
    water_sensor   (timestamp) 인덱스

- 5.2 실제 쿼리가 인덱스를 쓰는지 확인 (EXPLAIN) -
    EXPLAIN
    SELECT FLOOR((UNIX_TIMESTAMP(`timestamp`) - UNIX_TIMESTAMP(NOW() - INTERVAL 1 DAY)) / 900) AS b, AVG(co2)
    FROM sensor_db.sensor_data
    WHERE `timestamp` >= NOW() - INTERVAL 1 DAY AND `timestamp` < NOW()
      AND sensor_id = 6 AND branch_id = 1
    GROUP BY b;
  - 좋은 결과: type 이 range 이고 key 에 인덱스 이름이 나오며 rows 가 수천~수십만 정도.
  - 나쁜 결과: type = ALL, key = NULL, rows 가 수천만 → 인덱스를 쓰지 못함.
  (Using temporary; Using filesort 는 GROUP BY 때문에 나오는 것으로 구간 수가 적어서 괜찮습니다.)
  이 테스트용 쿼리는 NOW() 를 쓰므로 DBeaver 연결의 시간대가 한국이 아니면 몇 시간 어긋날 수 있지만 인덱스 확인에는 문제 없습니다.

- 5.3 인덱스가 없으면 -
  이 프로그램은 인덱스를 만들지 않습니다(읽기 전용). DB 관리자에게 아래 인덱스 생성을 요청하세요.
    CREATE INDEX idx_sensor_data_sensor_ts ON sensor_db.sensor_data (sensor_id, `timestamp`);
    CREATE INDEX idx_water_sensor_ts ON monitoring_db.water_sensor (`timestamp`);
  (2.8GB 테이블에서 인덱스 생성은 시간이 걸리고 부하가 있으므로 관리자가 시간대를 골라 하게 하세요.)
  인덱스가 생기기 전에는 쿼리가 20초 제한(STATEMENT_TIMEOUT_S)에 걸려 503 이 날 수 있습니다.

- 5.4 저장된 시각의 시간대 -
  DB 의 datetime 을 한국 시간(+09:00)으로 가정합니다. DBeaver 가 GMT+09:00 으로 보여 주는 것은 DBeaver 의 표시 설정일 뿐이라
  DB 에 들어 있는 값이 정말 한국 시각인지는 따로 확인해야 합니다. 방법:
    SELECT NOW(), UTC_TIMESTAMP();
    SELECT MAX(`timestamp`) FROM sensor_db.sensor_data;
  (수집이 계속되는 DB 라면) MAX(timestamp) 가 '지금 한국 시각'과 몇 분 이내로 같으면 한국 시각으로 저장된 것이고 그대로 쓰면 됩니다.
  9시간 이르거나 늦다면 값이 UTC 로 저장된 것이므로 .env 에 DB_TZ_OFFSET=+00:00 을 넣으세요.
  이 프로그램은 서버·접속의 시간대 설정과 상관없이 위 오프셋으로 해석합니다.
  (water_sensor 의 tz 컬럼 값 'n' 의 의미는 확인하지 못했고 사용하지 않습니다.)

- 5.5 최신 데이터가 있는지 -
  /api/health 의 sensor_latest_ms, water_latest_ms 가 현재와 가까운지 보세요.
  지금까지 수집이 계속되지 않는 DB 라면 대시보드는 '수신 없음'을 보여주고 최근 구간 그래프는 비어 있습니다.


<6. 설정 값>

- 6.1 .env -
  필수: DB_HOST, DB_USER, DB_PASSWORD, SENSOR_DB_NAME, WATER_DB_NAME  (DB_PORT 는 비우면 3306)
  선택: WATER_DB_HOST/PORT/USER/PASSWORD (수위 DB 가 다른 서버일 때), SENSOR_TABLE, WATER_TABLE,
        BRANCH_ID (기본 1, 'BRANCH_ID=' 로 비우면 필터 없음), SENSOR_IDS (기본 1~9), WATER_SENSOR_ID (기본 4),
        DB_TZ_OFFSET (기본 +09:00), STATEMENT_TIMEOUT_S, CONNECT_TIMEOUT_S, READ_TIMEOUT_S, DB_MAX_CONCURRENCY,
        HOST, PORT, SITE_SUBTITLE, CORS_ORIGINS

- 6.2 화면 쪽 js/config.js (metricFields) -
  level : { fields: ['water_level_m'], scale: 100 }      수위 m → cm
  ec    : { fields: ['power_vin_v'], scale: 1, label: '전기전도도(임시:공급전압)', unit: 'V', dec: 2, minSpan: 0.2, max: 15 }
  fields[0] 이 /history 의 metric 으로 서버에 전달되고, scale 이 화면 값으로 환산합니다.
  label, unit, dec, minSpan, max 는 REST 모드에서 화면 표시(이름·단위·소수 자리·그래프 최소 폭·막대 최대값)를 바꿉니다. mock 모드는 그대로입니다.

- 6.3 전기전도도를 진짜 전도도로 바꾸려면 (config.js 한 줄 교체) -
  js/config.js 의 metricFields.ec 줄을 아래로 바꾸면 끝입니다. 서버는 /config 에 수위 테이블의 네 컬럼을 모두 알려 주고
  이력도 conductivity_ms_cm 을 이미 지원하므로 main.py 는 고칠 필요가 없습니다. (mS/cm → µS/cm 이므로 scale 은 1000)
    ec: { fields: ['conductivity_ms_cm'], scale: 1000, provisional: true, label: '전기전도도', unit: 'µS/cm', dec: 0, minSpan: 20, max: 1000 },


<7. 알려진 한계>

- 7.1 -
  S4 의 환경값(온도·습도·CO2)과 수위 값은 서로 다른 테이블이라 측정 시각이 다릅니다.
  최신값은 한 묶음으로 내려가며 '수신 시각'은 환경센서 기준입니다.
- 7.2 -
  지도의 S1~S9 위치는 도면 좌표를 그대로 쓴 값입니다. DB 센서 번호와 도면 번호가 같다는 가정입니다.
  대시보드 모의 데이터에만 있던 S10 은 DB 에 없어서 나오지 않습니다.
- 7.3 -
  CCTV 자리(CCTV1~5)는 화면에 그대로 두고 영상·출입은 비어 있습니다. 영상을 붙일 곳은 main.py 의 CAMERAS[].stream 입니다. 출입 기록이 정해지면 /access-events 와 /cameras/status 를 채우면 됩니다.
