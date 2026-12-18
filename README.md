# Cave-dashboard

동굴 환경 센서와 현장 CCTV를 PC 웹과 모바일(갤럭시 Z 폴드형)에서 함께 보는 모니터링 대시보드입니다.

## 화면

아래 화면은 백엔드 없이 **예시 데이터(Mock 모드)** 로 캡처했습니다.

**데스크톱 대시보드**

![데스크톱 대시보드](docs/images/dashboard-desktop.png)

<table>
  <tr>
    <th>모바일 (접은 화면, 412px)</th>
    <th>폴드 펼침 화면</th>
  </tr>
  <tr>
    <td><img src="docs/images/dashboard-mobile.png" alt="모바일 대시보드" width="300"></td>
    <td><img src="docs/images/dashboard-fold.png" alt="폴드 펼침 대시보드" width="520"></td>
  </tr>
</table>

---

## 1. 프로젝트 개요

- **문제:** 동굴 안의 환경 센서 값과 CCTV 영상을 한 화면에서 실시간으로 보고, 과거 이력과 내보내기까지 해야 합니다.
- **센서 항목:** 온도, 습도, CO₂, 수위, 전기전도도, 라돈, 라돈 센서 온도·습도. 백엔드는 수온(`water_temp_degc`)과 공급전압(`power_vin_v`) 컬럼도 조회할 수 있습니다.
- **화면:** 데스크톱 대시보드(`index.html`)와 폴드형 모바일 화면(`mobile/`).
- **기능:** 실시간 최신값, 기간별 이력 차트, 지도 위 센서·CCTV 위치, CCTV 영상(로그인 후), CSV·XLSX 내보내기.

### 핵심 엔지니어링 포인트

1. **데이터 소스 4종 추상화:** `js/sources/` 의 mock·REST·WebSocket·MQTT 가 같은 인터페이스를 가져, 소스만 바꿔도 화면 코드는 그대로 동작합니다.
2. **4단계 집계 롤업:** 5분 → 1시간 → 1일 → 1개월 `cave_agg_*` 테이블과 원본별 진행 위치(`cave_agg_state`)로 긴 기간 조회를 처리하고, DROP·DELETE 권한이 없는 환경에서는 지울 수 없는 구간을 `n = 0` 무효 구간으로 표시해 해결했습니다.
3. **보안 설계:** DB 접속 정보는 `.env` 로 분리하고, 값은 `%s` 파라미터 바인딩으로 전달하며, 항목·컬럼은 화이트리스트로 제한합니다. CCTV 로그인 비밀번호는 PBKDF2 해시로 비교합니다.

## 2. 아키텍처

```
브라우저 (PC: index.html + js/dash.js / 모바일: mobile/index.html + mobile/fold.js)
   │  js/store.js ← 데이터 소스 (mock / rest / websocket / mqtt)
   ▼
FastAPI 백엔드 (backend/main.py)
   ├─ /api/config, /api/sensors/latest, /api/history, /api/export ...
   ├─ /api/cctv/*  로그인·HLS 중계·썸네일
   └─ 정적 파일: index.html, /js, /assets, /mobile
   ▼
MariaDB (원본 센서 테이블: 조회만 / cave_agg_* 집계 테이블: agg.py 가 채움)

CCTV 카메라(RTSP) → MediaMTX (서버 내부 HLS) → 백엔드 /api/cctv/hls → 브라우저 hls.js
   공개 웹서버에서는 cctv.php 가 /cctv/* 요청을 백엔드로 넘깁니다.
```

### 프런트엔드
- 빌드 도구 없는 Vanilla JS.
- `js/sources/` 에 **mock, rest, websocket, mqtt** 4가지 소스가 같은 인터페이스를 가집니다. `js/store.js` 가 소스 이벤트를 받아 화면에 넘기므로 화면 코드는 소스 종류를 모릅니다.
- `js/config.js` 의 `source.type` 또는 URL 쿼리(`?source=rest&base=/api`)로 소스를 바꿉니다. 백엔드 루트(`/`)는 REST 모드로 이동시킵니다.
- CCTV 재생은 `js/vendor/hls.min.js` (hls.js)를 사용합니다.

### 백엔드
- FastAPI + Uvicorn, PyMySQL, python-dotenv, OpenPyXL(XLSX 내보내기).
- 주요 API: `/api/config`, `/api/sensors/latest`, `/api/history`, `/api/export`, `/api/health`, `/api/cameras/status`, `/api/access-events`.
- CCTV: `/api/cctv/login`, `/api/cctv/logout`, `/api/cctv/status`, `/api/cctv/hls/{cam}/{file}`, `/api/cctv/thumb/{name}` (`/cctv/...` 경로도 함께 제공).
- `/mobile` 은 허용한 확장자만 내려주고, 점(.)으로 시작하는 파일은 404 처리합니다.

### 집계 롤업
- `backend/agg.py` 가 원본을 **5분 → 1시간 → 1일 → 1개월** 순서로 집계해 `cave_agg_5m`, `cave_agg_1h`, `cave_agg_1d`, `cave_agg_1mo` 에 저장합니다.
- 진행 위치는 `cave_agg_state` 에 원본별(`sensor`, `water`, `radon`)·단계별로 기록해, 한 원본이 실패해도 나머지는 계속 진행합니다.
- 계정에 DROP·DELETE 권한이 없어서, 원본에서 사라진 구간은 행을 지우지 않고 **`n = 0` 무효 구간**으로 표시합니다. 읽을 때는 `n > 0` 인 구간만 사용합니다.
- `main.py` 는 조회 기간이 길면 완성된 집계 구간을 쓰고, 앞뒤 가장자리와 아직 집계되지 않은 구간은 원본에서 읽습니다.
- 테이블 정의: `집계테이블_DDL_초안.sql`.

## 3. 보안 설계

- DB 접속 정보는 코드에 두지 않고 `backend/.env` 에서만 읽습니다.
- 조회 값은 `%s` 파라미터 바인딩으로 전달합니다.
- 항목→컬럼 매핑은 화이트리스트로 제한하고, DB·테이블 이름은 영숫자와 밑줄만 허용합니다.
- 정적 서비스는 필요한 폴더만 공개하고 `backend/` 는 노출하지 않습니다.
- `agg.py` 의 쓰기는 한 함수로만 하며 `cave_agg_*` 테이블의 INSERT·UPDATE 만 허용합니다. 원본 테이블은 조회만 합니다.
- CCTV 로그인은 PBKDF2 해시 비교와 HttpOnly 쿠키를 사용합니다.
- CCTV 카메라 주소와 계정은 서버의 MediaMTX 설정에만 두며 저장소에는 올리지 않습니다.

## 4. 기술 스택

| 영역 | 기술 |
|---|---|
| 백엔드 | Python, FastAPI, Uvicorn, PyMySQL, python-dotenv, cryptography, OpenPyXL |
| 데이터베이스 | MariaDB |
| 프런트엔드 | HTML, CSS, Vanilla JavaScript |
| 영상 | hls.js, MediaMTX (RTSP → HLS) |
| 배포 중계 | PHP (`cctv.php`), Apache rewrite |

## 5. 폴더 구조

```
Cave-dashboard/
├── index.html                 데스크톱 대시보드
├── cctv.php                   공개 웹서버용 CCTV 중계
├── assets/                    동굴 지도, CCTV 샘플 이미지
├── js/
│   ├── config.js              화면·소스 설정
│   ├── store.js               데이터 저장소
│   ├── dash.js                데스크톱 화면 로직
│   ├── export.js              내보내기
│   ├── util.js
│   ├── sources/               mock, rest, websocket, mqtt
│   └── vendor/hls.min.js
├── mobile/                    폴드형 모바일 (index.html, fold.js, fold.css, mapzoom.js)
├── backend/
│   ├── main.py                FastAPI 서버
│   ├── agg.py                 집계 롤업 채우기
│   ├── test_agg.py            agg.py 시험 (로컬 임시 MariaDB)
│   ├── test_hist.py           집계 읽기 결과 대조 시험
│   ├── requirements.txt
│   └── .env                   접속 정보 (저장소에 포함하지 않음)
├── cctv/                      MediaMTX 시작·종료 스크립트, 로그인 계정 생성 스크립트
└── 집계테이블_DDL_초안.sql
```

## 6. 실행 방법

```bash
git clone https://github.com/xterbase/Cave-dashboard.git
cd Cave-dashboard/backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

1. `backend/.env` 를 만들고 아래 환경변수 표를 참고해 값을 채웁니다. 이 파일은 저장소에 올리지 않습니다.
2. 서버를 실행합니다.
   ```bash
   cd backend
   python main.py
   ```
3. 브라우저에서 `http://localhost:<PORT>/index.html?source=rest&base=/api` 를 엽니다. 모바일 화면은 `/mobile/` 입니다.
4. DB 없이 화면만 보려면 `index.html` 을 mock 소스로 열 수 있습니다 (`js/config.js` 기본값 `mock`).

### 집계 채우기
```bash
cd backend
python agg.py                  # 진행 위치부터 현재까지 채움
python agg.py --lookback 168   # 최근 7일 다시 계산
```

### 테스트
```bash
cd backend
.venv/bin/python test_agg.py    # --full: 대용량 전체 적재 시험
.venv/bin/python test_hist.py
```
두 시험은 로컬 임시 MariaDB(`mariadb@10.6`)만 사용하고 운영 DB에는 접속하지 않습니다.

## 7. 환경변수

`backend/main.py` 기준 지원 환경변수입니다. `backend/.env.example` 에 자리표시자와 함께 정리되어 있습니다.

**필수 4개:** `DB_HOST`, `DB_USER`, `SENSOR_DB_NAME`, `WATER_DB_NAME` (비밀번호 `DB_PASSWORD` 도 함께 설정합니다.)

<details>
<summary>전체 환경변수 보기</summary>

| 키 | 기본값 (코드 기준) | 설명 |
|---|---|---|
| `DB_HOST` | 없음 (필수) | 센서 DB 호스트 |
| `DB_PORT` | 3306 | DB 포트 |
| `DB_USER` | 없음 (필수) | DB 사용자 |
| `DB_PASSWORD` | 빈 값 | DB 비밀번호 |
| `WATER_DB_HOST` / `WATER_DB_PORT` / `WATER_DB_USER` / `WATER_DB_PASSWORD` | 없으면 공통 `DB_*` 사용 | 수질 DB를 따로 접속할 때 |
| `SENSOR_DB_NAME` | 없음 (필수) | 센서 DB 이름 |
| `WATER_DB_NAME` | 없음 (필수) | 수질·집계 DB 이름 |
| `SENSOR_TABLE` | `sensor_data` | 센서 테이블 |
| `WATER_TABLE` | `water_sensor` | 수질 테이블 |
| `RADON_TABLE` | `radon_data` | 라돈 테이블 |
| `BRANCH_ID` | 1 (비우면 조건 사용 안 함) | 지점 번호 |
| `SENSOR_IDS` | 1~9 | 대시보드 센서 번호 |
| `AIR_SENSOR_IDS` | 1~9 | 온도·습도·CO₂ 를 보여 줄 센서 |
| `WATER_SENSOR_ID` | 4 | 수위·전도도를 붙일 센서 |
| `RADON_SENSOR_ID` | 6 | 라돈을 붙일 센서 |
| `RADON_DB_SENSOR_ID` | 1 | 라돈 테이블의 sensor_id |
| `RADON_MAX_VALID` | 100000 | 이 값 이상은 통신 오류값으로 제외 |
| `SITE_SUBTITLE` | `1지점` | 화면 부제 |
| `DB_TZ_OFFSET` | `+09:00` | DB 시각 기준 오프셋 |
| `STATEMENT_TIMEOUT_S` | 20 | 쿼리 1건 최대 실행 시간 |
| `CONNECT_TIMEOUT_S` | 5 | 접속 제한 시간 |
| `READ_TIMEOUT_S` | 30 | 읽기 제한 시간 |
| `DB_MAX_CONCURRENCY` | 4 | 동시 DB 쿼리 수 제한 |
| `CORS_ORIGINS` | 빈 값 | 허용 출처 목록(쉼표 구분) |
| `AGG_ENABLED` | 1 | 0이면 항상 원본만 읽음 |
| `AGG_MIN_SPAN_MS` | 2일 | 이보다 짧은 조회는 원본에서 읽음 |
| `RAW_SEGMENT_MAX_DAYS` | 90 | 원본으로 읽는 구간 최대 길이 |
| `EXPORT_MAX_ROWS_CSV` | 300000 | CSV 최대 행 수 |
| `EXPORT_MAX_ROWS_XLSX` | 100000 | XLSX 최대 행 수 |
| `EXPORT_MAX_CONCURRENCY` | 1 | 동시에 만드는 내보내기 파일 수 |
| `CCTV_DIR` | `cctv/` | CCTV 설정·계정 파일 폴더 |
| `HOST` | 127.0.0.1 | 서버 바인딩 주소 |
| `PORT` | 8000 | 서버 포트 |

</details>

## 8. 저장소에 포함하지 않는 것

`backend/.env`, 가상환경, 백업 파일, 내부 문서, 보고 자료, CCTV 설정 파일은 `.gitignore` 로 제외합니다.
