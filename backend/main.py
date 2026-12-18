"""
동굴 환경 모니터링 대시보드 백엔드 (FastAPI + PyMySQL).

- 학교 MariaDB 를 '읽기 전용'으로 조회해서, 프런트(js/sources/rest.js)가 기대하는 REST 계약으로 내려줍니다.
- 같은 서버가 정적 대시보드(index.html, js/, assets/)도 함께 서비스합니다. http://localhost:8000/ 으로 열면 됩니다.
- DB 접속 정보(호스트·포트·계정·비밀번호·DB 이름)는 코드에 없습니다. backend/.env 에서만 읽습니다.
- SQL 은 전부 SELECT 이며, 값은 항상 파라미터로 넘깁니다(식별자는 .env 에서 읽어 영숫자·밑줄만 허용, 컬럼은 화이트리스트).
"""
import base64
import csv
import datetime as _dt
import hashlib
import hmac
import http.cookiejar
import io
import json
import logging
import os
import re
import secrets
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote

import pymysql
import pymysql.cursors
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE = Path(__file__).resolve().parent
ROOT = BASE.parent                       # 대시보드 프로젝트 폴더(index.html 이 있는 곳)
load_dotenv(BASE / ".env")

# 로그에는 예외 종류와 오류 번호만 남깁니다. pymysql 오류 메시지에는 접속 호스트가 들어 있어서 메시지는 기록하지 않습니다.
log = logging.getLogger("cave")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


# ───────────────────────── 설정 (.env) ─────────────────────────
def env(name: str, default: str = "") -> str:
    v = os.getenv(name)
    return default if v is None or v.strip() == "" else v.strip()


def ident(value: str, what: str) -> str:
    """DB·테이블 이름은 영숫자·밑줄만 허용한 뒤 백틱으로 감쌉니다(SQL 인젝션 방지)."""
    if not re.fullmatch(r"[A-Za-z0-9_]+", value or ""):
        raise SystemExit(f"[설정 오류] {what} 값이 비어 있거나 허용되지 않는 문자가 있습니다. backend/.env 를 확인하세요.")
    return f"`{value}`"


def conn_cfg(prefix: str = "") -> dict:
    """prefix 가 'WATER_' 이면 WATER_DB_HOST 등을 먼저 보고, 없으면 공통 DB_HOST 등을 씁니다."""
    def pick(key: str, default: str = "") -> str:
        return env(prefix + key) or env(key, default)
    return {
        "host": pick("DB_HOST"),
        "port": int(pick("DB_PORT", "3306")),
        "user": pick("DB_USER"),
        "password": os.getenv(prefix + "DB_PASSWORD") or os.getenv("DB_PASSWORD") or "",
    }


SENSOR_CONN = conn_cfg()
WATER_CONN = conn_cfg("WATER_")
SENSOR_DB = ident(env("SENSOR_DB_NAME"), "SENSOR_DB_NAME")
WATER_DB = ident(env("WATER_DB_NAME"), "WATER_DB_NAME")
SENSOR_TABLE = f"{SENSOR_DB}.{ident(env('SENSOR_TABLE', 'sensor_data'), 'SENSOR_TABLE')}"
WATER_TABLE = f"{WATER_DB}.{ident(env('WATER_TABLE', 'water_sensor'), 'WATER_TABLE')}"
RADON_TABLE = f"{SENSOR_DB}.{ident(env('RADON_TABLE', 'radon_data'), 'RADON_TABLE')}"   # 라돈: sensor_db.radon_data.radon (Bq/m³), 시각 measured_dt
for _name, _cfg in (("공통(DB_HOST…)", SENSOR_CONN), ("WATER_", WATER_CONN)):
    if not _cfg["host"] or not _cfg["user"]:
        raise SystemExit(f"[설정 오류] {_name} DB_HOST / DB_USER 가 비어 있습니다. backend/.env 를 채워 주세요.")

_b = os.getenv("BRANCH_ID")                        # 설정 안 함 → 1, 'BRANCH_ID=' 처럼 비움 → branch_id 조건을 쓰지 않음
BRANCH = 1 if _b is None else (int(_b) if _b.strip().isdigit() else None)
SENSOR_IDS = [int(x) for x in env("SENSOR_IDS", "1,2,3,4,5,6,7,8,9").split(",") if x.strip()]
WATER_SENSOR_ID = int(env("WATER_SENSOR_ID", "4"))  # 수위·전기전도도(water_sensor)를 붙일 대시보드 센서 번호
# 2026-12-11(b): S4·S6 도 sensor_data 의 온도·습도·CO2 를 함께 보여 줍니다(사용자 확인).
#   S4 = 수위·전기전도도(water_sensor) + 온도·습도·CO2     S6 = 라돈(radon_data) + 라돈센서 온도·습도 + 온도·습도·CO2
AIR_SENSOR_IDS = [int(x) for x in env("AIR_SENSOR_IDS", "1,2,3,4,5,6,7,8,9").split(",") if x.strip()]
RADON_SENSOR_ID = int(env("RADON_SENSOR_ID", "6"))      # 라돈을 붙일 대시보드 센서 번호(지도 S6)
RADON_DB_SENSOR_ID = int(env("RADON_DB_SENSOR_ID", "1"))  # sensor_db.radon_data 의 sensor_id (현재 1개뿐)
RADON_MAX_VALID = int(env("RADON_MAX_VALID", "100000"))  # 이 값 이상은 센서 통신 오류값(예: 303104=0x4A000)이라 제외
# radon_data 의 temperature(float)·humidity(tinyint): 오류 행 말고도 -5.8e17 같은 쓰레기 값이 섞여 있어 범위 밖은 NULL 로 봅니다.
RADON_COLS = {   # 요청 metric → (SQL 식, 범위 검사 조건)
    "radon": ("radon", ""),
    "radon_temp": ("temperature", " AND temperature BETWEEN -40 AND 60"),
    "radon_hum": ("humidity", " AND humidity BETWEEN 0 AND 100"),
}
# 2026-12-11: 라돈 DB 는 매일 00:00 에 초기화되고 약 20분 뒤(00:20 무렵)부터 다시 쌓입니다.
# 평균(추이 구간 평균·내보내기 평균)에서는 measured_dt 가 매일 00:00:00~00:20:00(양끝 포함)인 행을 뺍니다.
# 이 시간대만으로 된 구간은 행이 없어 점이 비고(null), 1시간·1일 평균은 이 행들을 건너뛰고 계산합니다.
RADON_RESET_SKIP_SQL = " AND TIME(measured_dt) > '00:20:00'"
RADON_SQL = {   # SELECT 용: 범위 밖은 NULL
    "radon": "radon",
    "radon_temp": "CASE WHEN temperature BETWEEN -40 AND 60 THEN temperature END",
    "radon_hum": "CASE WHEN humidity BETWEEN 0 AND 100 THEN humidity END",
}
SITE_SUBTITLE = env("SITE_SUBTITLE", "1지점")

# DB 에 저장된 datetime 은 한국 시간(벽시계)이라고 가정합니다. 접속(세션)마다 이 오프셋으로 맞춰서
# UNIX_TIMESTAMP / FROM_UNIXTIME 이 서버 시간대 설정과 무관하게 한국 시간 기준으로 동작합니다.
DB_TZ = env("DB_TZ_OFFSET", "+09:00")
if not re.fullmatch(r"[+-]\d{2}:\d{2}", DB_TZ):
    raise SystemExit("[설정 오류] DB_TZ_OFFSET 은 +09:00 형식이어야 합니다.")
STATEMENT_TIMEOUT_S = int(env("STATEMENT_TIMEOUT_S", "20"))   # 쿼리 1건 최대 실행 시간(MariaDB max_statement_time)
CONNECT_TIMEOUT_S = int(env("CONNECT_TIMEOUT_S", "5"))
READ_TIMEOUT_S = int(env("READ_TIMEOUT_S", "30"))
DB_CONCURRENCY = int(env("DB_MAX_CONCURRENCY", "4"))           # 동시에 DB 로 나가는 쿼리 수 제한(학교 DB 보호)
CORS_ORIGINS = [o.strip() for o in env("CORS_ORIGINS").split(",") if o.strip()]

# 항목 → DB 컬럼 (화이트리스트. 이 밖의 값은 SQL 에 절대 들어가지 않습니다)
# 프런트의 config.js metricFields.<항목>.fields[0] 이 /history 의 metric 으로 넘어옵니다.
SENSOR_COLS = {"temp": "temperature", "temperature": "temperature",
               "hum": "humidity", "humidity": "humidity",
               "co2": "co2"}
WATER_COLS = {"water_level_m": "water_level_m", "power_vin_v": "power_vin_v",
              "water_temp_degc": "water_temp_degc", "conductivity_ms_cm": "conductivity_ms_cm"}

DAY_MS = 86_400_000
MAX_RANGE_MS = 20 * 366 * DAY_MS     # 2026-12-17: 90일 제한 해제. 집계 테이블(2025-02~)로 전체 기간을 읽으므로 20년은 사실상 '제한 없음'(점 수·행 수 상한이 따로 있음)
MIN_STEP_MS, MAX_STEP_MS = 60_000, 31 * DAY_MS    # 2026-12-17: 긴 기간용 2일·7일 간격을 받도록 1일 → 31일
MAX_POINTS = 2000

# 지도 위치(%): 프런트 모의 데이터(mock.js)의 구축 현황 도면 좌표를 그대로 옮긴 값입니다.
# DB 센서 번호 N ↔ 도면 S N 이 같다는 가정이므로, 실제 위치와 다르면 여기 x, y 만 고치면 됩니다.
LAYOUT = {1: (91.4, 7.9), 2: (86.7, 12.7), 3: (80.2, 40.6), 4: (72.5, 56.9), 5: (66.1, 56.6),
          6: (49.6, 55.1), 7: (47.8, 66.1), 8: (49.3, 74.3), 9: (36.7, 56.4)}

# 도면 위 CCTV 자리. 이름·좌표·구역은 화면 모의 데이터(js/sources/mock.js)와 같습니다.
# 영상·출입 원본은 아직 없어 pending(연결 전) 빈 칸으로만 내려 주고, 샘플 이미지나 숫자는 넣지 않습니다.
# 나중에 영상을 붙일 때 해당 항목에 stream 을 넣고 pending 을 빼면 화면(dash.js camStream)이 그 자리에 재생합니다.
#   "stream": {"type": "hls", "url": "https://예/index.m3u8"}     # HLS 영상
#   "stream": {"type": "image", "url": "https://예/snapshot.jpg"} # 주기적 스냅샷
# 2026-12-11 개정: 센서와 CCTV 를 묶지 않고 따로 표시합니다(sensors 연결 없음). 좌표는 사용자 가이드(빨간 원)를 지도 그림 위에 옮긴 값이며
# CCTV0·1·2·4·6 은 그림 설명만으로 놓은 근사 위치라 현장 확인이 필요합니다. 영상 주소(stream)는 아직 없습니다.
CAMERAS = [
    {"id": "cctv0", "name": "CCTV0", "short": "CCTV0", "x": 96.6, "y": 12.4, "sensors": []},
    {"id": "cctv1", "name": "CCTV1", "short": "CCTV1", "x": 91.4, "y": 3.6, "sensors": []},
    {"id": "cctv2", "name": "CCTV2", "short": "CCTV2", "x": 89.6, "y": 15.8, "sensors": []},
    {"id": "cctv3", "name": "CCTV3", "short": "CCTV3", "x": 80.2, "y": 46.0, "sensors": []},
    {"id": "cctv4", "name": "CCTV4", "short": "CCTV4", "x": 71.0, "y": 62.0, "sensors": []},
    {"id": "cctv5", "name": "CCTV5", "short": "CCTV5", "x": 66.1, "y": 50.8, "sensors": []},
    {"id": "cctv6", "name": "CCTV6", "short": "CCTV6", "x": 62.0, "y": 59.6, "sensors": []},
    {"id": "cctv7", "name": "CCTV7", "short": "CCTV7", "x": 57.0, "y": 55.1, "sensors": []},
    {"id": "cctv8", "name": "CCTV8", "short": "CCTV8", "x": 49.6, "y": 48.8, "sensors": []},
]


# ───────────────────────── DB 접근 ─────────────────────────
_gate = threading.BoundedSemaphore(DB_CONCURRENCY)


class DbError(Exception):
    pass


def connect(cfg: dict):
    try:
        c = pymysql.connect(host=cfg["host"], port=cfg["port"], user=cfg["user"], password=cfg["password"],
                            connect_timeout=CONNECT_TIMEOUT_S, read_timeout=READ_TIMEOUT_S, write_timeout=READ_TIMEOUT_S,
                            charset="utf8mb4", autocommit=True, cursorclass=pymysql.cursors.Cursor)
        with c.cursor() as cur:
            cur.execute("SET time_zone = %s", (DB_TZ,))
            for sql in ("SET SESSION TRANSACTION READ ONLY",                      # 쓰기 불가(이중 안전장치)
                        f"SET SESSION max_statement_time = {int(STATEMENT_TIMEOUT_S)}"):  # MariaDB 전용. 실패해도 무시
                try:
                    cur.execute(sql)
                except pymysql.MySQLError:
                    pass
        return c
    except pymysql.MySQLError as e:
        log.error("DB 접속 실패: %s (errno=%s)", type(e).__name__, e.args[0] if e.args else "?")
        raise DbError() from None


def query(cfg: dict, sql: str, params: tuple = ()) -> list:
    """SELECT 전용 실행기. 다른 문장은 거부합니다."""
    if not sql.lstrip().upper().startswith("SELECT"):
        raise RuntimeError("SELECT 만 실행할 수 있습니다")
    with _gate:
        c = connect(cfg)
        try:
            with c.cursor() as cur:
                cur.execute(sql, params)
                return list(cur.fetchall())
        except pymysql.MySQLError as e:
            log.error("쿼리 실패: %s (errno=%s)", type(e).__name__, e.args[0] if e.args else "?")
            raise DbError() from None
        finally:
            c.close()


# ───────────────────────── 작은 캐시 ─────────────────────────
_cache: dict = {}
_cache_lock = threading.Lock()


def cached(key, ttl: float, fn):
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > now:
            return hit[1]
    val = fn()
    with _cache_lock:
        if len(_cache) > 300:
            for k in [k for k, v in _cache.items() if v[0] <= now] or list(_cache)[:100]:
                _cache.pop(k, None)
        _cache[key] = (now + ttl, val)
    return val


def num(v):
    return None if v is None else round(float(v), 5)


def branch_clause():
    return (" AND branch_id = %s", (BRANCH,)) if BRANCH is not None else ("", ())


# ───────────────────────── 집계 테이블 읽기 (cave_agg_5m / 1h / 1d) ─────────────────────────
# 2026-12-17: 길이가 긴 평균 조회는 monitoring_db 의 5분·1시간·1일 평균 테이블(agg.py 가 채움, 이 코드는 읽기만)에서 읽습니다.
#  - 구간 간격(step)과 격자가 나누어떨어지는 가장 굵은 단계(1일 > 1시간 > 5분)를 고릅니다. 맞는 단계가 없거나 기간이 짧으면 원본 그대로 읽습니다.
#  - 집계는 '진행 위치(cave_agg_state.done_through)' 이전의 완성된 칸만 씁니다. 그 뒤(오늘 등)와 칸에 안 맞는 앞뒤 가장자리는 원본에서 읽어
#    합계·건수로 합치므로 결과가 원본 AVG 와 같습니다(가중평균). 집계가 아직 비어 있거나 테이블이 없으면 자동으로 원본만 읽습니다.
#  - 원본으로 읽는 한 덩어리가 RAW_SEGMENT_MAX_DAYS(기본 90일)를 넘으면 학교 DB 를 보호하려고 503 으로 거절합니다(집계가 준비되지 않은 구간).
#  - 1개월 단계(cave_agg_1mo)는 '달력 달' 격자라 고정 간격 그래프에는 쓰지 않고, 내보내기의 '1개월 평균'(MONTH_STEP_MS)에서만 month_sums() 로 읽습니다.
AGG_ENABLED = env("AGG_ENABLED", "1") != "0"                       # 0 이면 예전처럼 항상 원본만(문제 시 즉시 끄는 스위치)
AGG_MIN_SPAN_MS = int(env("AGG_MIN_SPAN_MS", str(2 * DAY_MS)))      # 이보다 짧은 조회는 원본(실시간)으로 읽음
RAW_SEGMENT_MAX_S = int(env("RAW_SEGMENT_MAX_DAYS", "90")) * 86400
AGG_TIERS = (("1d", 86400), ("1h", 3600), ("5m", 300))              # (단계, 한 칸 초)
AGG_TABLE = {t: f"{WATER_DB}.`cave_agg_{t}`" for t in ("5m", "1h", "1d", "1mo")}
AGG_STATE = f"{WATER_DB}.`cave_agg_state`"
_tzm = re.fullmatch(r"([+-])(\d{2}):(\d{2})", DB_TZ)
TZ_OFF_S = (1 if _tzm.group(1) == "+" else -1) * (int(_tzm.group(2)) * 3600 + int(_tzm.group(3)) * 60)   # 한국 시간 +09:00 → 32400


def agg_cuts() -> dict:
    """{(원본, 단계): 완성된 시각(UNIX 초)}. 60초 캐시. 테이블이 없거나 읽기 실패면 빈 값(= 원본만 사용)."""
    def run():
        try:
            rows = query(WATER_CONN, f"SELECT source, tier, UNIX_TIMESTAMP(done_through) FROM {AGG_STATE} WHERE branch_id = %s", (BRANCH,))
        except DbError:
            return {}
        return {(r[0], r[1]): int(r[2]) for r in rows if r[2] is not None}
    return cached(("aggcut",), 60.0, run)


def bucket_sums(source: str, items: list, sids: list, a_s, e_s, grid0, step_s) -> dict:
    """
    [a_s, e_s)(UNIX 초)를 grid0 + k*step_s 격자(구간 = [t, t+step))로 묶어 항목별 (합계, 건수)를 돌려줍니다.
    source: 'sensor' | 'water' | 'radon'.  items: [(집계 테이블의 metric 이름, 원본 SQL 식), ...].  sids: 대시보드 센서 번호(water·radon 은 해당 번호 하나).
    반환: {(구간 번호, 센서 번호): [[합계, 건수], ...]}  (items 순서). 평균 = 합계 / 건수.
    """
    out: dict = {}
    nitem = len(items)
    names = [k for k, _ in items]

    def add(b, sid, i, ssum, cnt):
        if b is None or ssum is None or not cnt:
            return
        cell = out.setdefault((int(b), int(sid)), [[0.0, 0] for _ in range(nitem)])[i]
        cell[0] += float(ssum)
        cell[1] += int(cnt)

    raw = [(a_s, e_s)]
    agg = None
    if AGG_ENABLED and BRANCH is not None and (e_s - a_s) * 1000 >= AGG_MIN_SPAN_MS:
        cuts = agg_cuts()
        for tier, u in AGG_TIERS:
            if step_s % u or (grid0 + TZ_OFF_S) % u:      # 간격·격자가 이 단계의 칸에 맞아야 함
                continue
            cut = cuts.get((source, tier))
            if not cut:
                continue
            lo = -(-(a_s + TZ_OFF_S) // u) * u - TZ_OFF_S      # a_s 이상의 첫 칸 경계
            hi = min((e_s + TZ_OFF_S) // u * u - TZ_OFF_S, cut)  # e_s 이하의 마지막 칸 경계, 완성된 곳까지만
            if hi > lo:
                agg, raw = (tier, lo, hi), [(a_s, lo), (hi, e_s)]
                break

    if agg:
        tier, lo, hi = agg
        ph_n, ph_s = ",".join(["%s"] * nitem), ",".join(["%s"] * len(sids))
        rows = query(WATER_CONN,
                     f"SELECT FLOOR((UNIX_TIMESTAMP(bucket) - %s) / %s) AS b, sensor_id, metric, SUM(avg_v * n), SUM(n) FROM {AGG_TABLE[tier]} "
                     f"WHERE branch_id = %s AND metric IN ({ph_n}) AND sensor_id IN ({ph_s}) AND bucket >= FROM_UNIXTIME(%s) AND bucket < FROM_UNIXTIME(%s) AND n > 0 "
                     f"GROUP BY b, sensor_id, metric",
                     (grid0, step_s, BRANCH) + tuple(names) + tuple(sids) + (lo, hi))
        for b, sid, metric, ssum, cnt in rows:
            if metric in names:
                add(b, sid, names.index(metric), ssum, cnt)

    bsql, bp = branch_clause()
    for a, e in raw:
        if e <= a:
            continue
        if e - a > RAW_SEGMENT_MAX_S:
            log.warning("집계 없이 원본으로 읽기엔 너무 긴 구간(%s, %d일)", source, int((e - a) // 86400))
            raise HTTPException(status_code=503, detail="aggregates not ready for this range")
        if source == "sensor":
            cfg, table, tcol, sid_sql = SENSOR_CONN, SENSOR_TABLE, "timestamp", "sensor_id"
            where, wp = f" AND sensor_id IN ({','.join(['%s'] * len(sids))}){bsql}", tuple(sids) + bp
        elif source == "water":
            cfg, table, tcol, sid_sql = WATER_CONN, WATER_TABLE, "timestamp", str(WATER_SENSOR_ID)
            where, wp = bsql, bp
        else:
            cfg, table, tcol, sid_sql = SENSOR_CONN, RADON_TABLE, "measured_dt", str(RADON_SENSOR_ID)
            where, wp = " AND sensor_id = %s AND radon < %s" + RADON_RESET_SKIP_SQL + bsql, (RADON_DB_SENSOR_ID, RADON_MAX_VALID) + bp
        cols = ", ".join(f"SUM(({x}) + 0e0), COUNT({x})" for _, x in items)
        rows = query(cfg,
                     f"SELECT FLOOR((UNIX_TIMESTAMP(`{tcol}`) - %s) / %s) AS b, {sid_sql} AS s, {cols} FROM {table} "
                     f"WHERE `{tcol}` >= FROM_UNIXTIME(%s) AND `{tcol}` < FROM_UNIXTIME(%s){where} GROUP BY b, s",
                     (grid0, step_s, a, e) + wp)
        for r in rows:
            for i in range(nitem):
                add(r[0], r[1], i, r[2 + 2 * i], r[3 + 2 * i])
    return out


MONTH_STEP_MS = 30 * DAY_MS     # 내보내기 전용 표식: 이 step 은 '30일'이 아니라 한국 시간 달력 1개월(월초 0시 ~ 다음 월초 0시)을 뜻합니다


def month_ranges(a_s, e_s) -> list:
    """[a_s, e_s) 와 겹치는 한국 시간 달력 달들의 (월 시작 초, 다음 달 시작 초)."""
    k = _dt.timezone(_dt.timedelta(seconds=TZ_OFF_S))
    d = _dt.datetime.fromtimestamp(a_s, k).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    out = []
    while d.timestamp() < e_s:
        n = (d.replace(day=28) + _dt.timedelta(days=4)).replace(day=1)
        out.append((int(d.timestamp()), int(n.timestamp())))
        d = n
    return out


def month_sums(source: str, items: list, sids: list, a_s, e_s) -> dict:
    """
    bucket_sums 의 달력 1개월 버전. 반환 {(월 시작 UNIX 초, 센서 번호): [[합계, 건수], ...]}.
    통째로 들어간 완성된 달은 cave_agg_1mo 에서, 시작·끝에 걸친 달과 아직 집계가 안 끝난 달은 그 달의 일부 구간을 bucket_sums(1일·1시간 집계 또는 원본)로 읽어 합칩니다.
    """
    out: dict = {}
    nitem, names = len(items), [k for k, _ in items]

    def merge(key, cells):
        tgt = out.setdefault(key, [[0.0, 0] for _ in range(nitem)])
        for i, (ssum, cnt) in enumerate(cells):
            tgt[i][0] += ssum
            tgt[i][1] += cnt

    cut = agg_cuts().get((source, "1mo")) if AGG_ENABLED and BRANCH is not None else None
    if not cut and e_s - a_s > RAW_SEGMENT_MAX_S:
        raise HTTPException(status_code=503, detail="aggregates not ready for this range")
    full = []
    for ms, me in month_ranges(a_s, e_s):
        x, y = max(ms, a_s), min(me, e_s)
        if cut and x == ms and y == me and me <= cut:
            full.append(ms)
        else:
            for (_b, sid), cells in bucket_sums(source, items, sids, x, y, x, y - x).items():
                merge((ms, sid), cells)
    if full:
        ph_n, ph_s = ",".join(["%s"] * nitem), ",".join(["%s"] * len(sids))
        rows = query(WATER_CONN,
                     f"SELECT UNIX_TIMESTAMP(bucket), sensor_id, metric, SUM(avg_v * n), SUM(n) FROM {AGG_TABLE['1mo']} "
                     f"WHERE branch_id = %s AND metric IN ({ph_n}) AND sensor_id IN ({ph_s}) AND bucket >= FROM_UNIXTIME(%s) AND bucket <= FROM_UNIXTIME(%s) AND n > 0 "
                     f"GROUP BY bucket, sensor_id, metric",
                     (BRANCH,) + tuple(names) + tuple(sids) + (full[0], full[-1]))
        for t, sid, metric, ssum, cnt in rows:
            if metric in names and cnt:
                cells = [[0.0, 0] for _ in range(nitem)]
                cells[names.index(metric)] = [float(ssum), int(cnt)]
                merge((int(t), int(sid)), cells)
    return out


# ───────────────────────── 앱 ─────────────────────────
app = FastAPI(title="cave dashboard backend", docs_url=None, redoc_url=None, openapi_url=None)
if CORS_ORIGINS:
    app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["GET", "POST"], allow_headers=["*"])


@app.exception_handler(DbError)
async def db_error_handler(_req, _exc):
    return JSONResponse(status_code=503, content={"error": "db_unavailable"})


def sensor_metrics(sid: int) -> list:
    """센서별 화면 항목. 대기: 온도·습도·CO2(S1~S9 모두) / S4: + 수위·전기전도도(conductivity_ms_cm) / S6: + 라돈·라돈센서 온도·습도."""
    m = ["temp", "hum", "co2"] if sid in AIR_SENSOR_IDS else []
    if sid == WATER_SENSOR_ID:
        m += ["water_level_m", "conductivity_ms_cm"]
    if sid == RADON_SENSOR_ID:
        m += ["radon", "radon_temp", "radon_hum"]
    return m


def sensor_kind(sid: int) -> str:
    """지도 색 구분: water(수질, 파랑) / air(대기, 빨강). 라돈은 대기 환경이라 air 입니다."""
    return "water" if sid == WATER_SENSOR_ID else "air"


@app.get("/api/config")
def get_config():
    return {
        "site": {"subtitle": SITE_SUBTITLE},
        "sensors": [{"id": str(s), "name": f"S{s}", "label": f"S{s}",
                     "x": LAYOUT.get(s, (50.0, 50.0))[0], "y": LAYOUT.get(s, (50.0, 50.0))[1],
                     "metrics": sensor_metrics(s), "kind": sensor_kind(s)} for s in SENSOR_IDS],
        # 자리는 모의 화면과 같고, 영상·출입은 아직 없음(pending). /cameras/status 는 빈 목록이라 이 값이 유지됩니다.
        # mediamtx.yml 에서 켜져 있는 카메라만 HLS(로그인 필요)로 내려 줍니다. url 은 상대경로이며 프런트가 cctv 기본주소를 앞에 붙입니다.
        "cameras": [dict(c, online=True, pending=False, stream={"type": "hls", "url": f"hls/{c['id']}/index.m3u8", "auth": True}, lastSeen=None)
                    if c["id"] in active_cams() else dict(c, online=False, pending=True, stream=None, lastSeen=None) for c in CAMERAS],
    }


def latest_all() -> list:
    bsql, bp = branch_clause()
    out = {}
    for sid in SENSOR_IDS:
        if sid not in AIR_SENSOR_IDS:
            continue                                   # S4(수질)·S6(라돈)은 대기 항목 없음
        rows = query(SENSOR_CONN,
                     f"SELECT UNIX_TIMESTAMP(`timestamp`), temperature, humidity, co2 FROM {SENSOR_TABLE} "
                     f"WHERE sensor_id = %s{bsql} ORDER BY `timestamp` DESC LIMIT 1", (sid,) + bp)
        if rows:
            ts, t, h, c = rows[0]
            out[sid] = {"sensorId": str(sid), "ts": int(ts) * 1000, "temp": num(t), "hum": num(h), "co2": num(c)}
    if WATER_SENSOR_ID in SENSOR_IDS:
        rows = query(WATER_CONN,
                     f"SELECT UNIX_TIMESTAMP(`timestamp`), water_level_m, power_vin_v, water_temp_degc, conductivity_ms_cm "
                     f"FROM {WATER_TABLE} WHERE 1=1{bsql} ORDER BY `timestamp` DESC LIMIT 1", bp)
        if rows:
            ts, lv, vin, wt, ec = rows[0]
            r = out.setdefault(WATER_SENSOR_ID, {"sensorId": str(WATER_SENSOR_ID), "ts": int(ts) * 1000,
                                                 "temp": None, "hum": None, "co2": None})
            # 한 센서 = 한 reading 이므로 수위 계열 값은 같은 객체에 합칩니다. ts 는 환경센서(sensor_data) 시각 기준입니다.
            r.update({"water_level_m": num(lv), "power_vin_v": num(vin), "water_temp_degc": num(wt), "conductivity_ms_cm": num(ec)})
    if RADON_SENSOR_ID in SENSOR_IDS:
        rows = query(SENSOR_CONN,
                     f"SELECT UNIX_TIMESTAMP(measured_dt), radon, {RADON_SQL['radon_temp']}, {RADON_SQL['radon_hum']} FROM {RADON_TABLE} "
                     f"WHERE sensor_id = %s AND radon < %s{bsql} ORDER BY measured_dt DESC LIMIT 1",
                     (RADON_DB_SENSOR_ID, RADON_MAX_VALID) + bp)
        if rows:
            ts, rd, rt, rh = rows[0]
            r = out.setdefault(RADON_SENSOR_ID, {"sensorId": str(RADON_SENSOR_ID), "ts": int(ts) * 1000,
                                                 "temp": None, "hum": None, "co2": None})
            r["radon"], r["radon_temp"], r["radon_hum"] = num(rd), num(rt), num(rh)
    return list(out.values())


@app.get("/api/sensors/latest")
def get_latest():
    return cached("latest", 2.0, latest_all)


def parse_sensor(raw: str) -> int:
    m = re.fullmatch(r"[Ss]?(\d{1,4})", raw.strip())
    if not m or int(m.group(1)) not in SENSOR_IDS:
        raise HTTPException(status_code=404, detail="unknown sensor")
    return int(m.group(1))


@app.get("/api/history")
def get_history(sensor: str, metric: str, frm: int = Query(alias="from"), to: int = Query(), step: int = Query()):
    """
    구간 평균(AVG)을 한국 시간 자정 기준 step 격자(= 프런트가 보낸 from + k*step)로 묶어 돌려줍니다.
    points: [{t: 구간 시작 ms, v: 평균}] — 값이 없는 구간은 생략합니다. 계약 전문은 js/config.js 주석 참고.
    """
    sid = parse_sensor(sensor)
    if step % 1000 or not (MIN_STEP_MS <= step <= MAX_STEP_MS):
        raise HTTPException(status_code=400, detail="step must be 60000..2678400000 ms (multiple of 1000)")
    if to < frm or to - frm > MAX_RANGE_MS + step:      # to == from 은 '그 시각 한 구간' 조회(예: 1시간 전 값 비교)로 허용
        raise HTTPException(status_code=400, detail="range must be 0 <= to-from (90일 제한은 2026-12-17 해제, 점은 최대 2000개)")
    n = (to - frm) // step + 1
    if n > MAX_POINTS:
        raise HTTPException(status_code=400, detail="too many points")

    if metric in SENSOR_COLS and sid in AIR_SENSOR_IDS:
        source, table, col, item = "sensor", SENSOR_TABLE, SENSOR_COLS[metric], (SENSOR_COLS[metric], f"`{SENSOR_COLS[metric]}`")
    elif metric in WATER_COLS and sid == WATER_SENSOR_ID:
        source, table, col, item = "water", WATER_TABLE, WATER_COLS[metric], (WATER_COLS[metric], f"`{WATER_COLS[metric]}`")
    elif metric in RADON_COLS and sid == RADON_SENSOR_ID:
        source, table, col, item = "radon", RADON_TABLE, RADON_COLS[metric][0], (metric, RADON_SQL[metric])
    elif metric in SENSOR_COLS or metric in WATER_COLS or metric in RADON_COLS:
        return {"points": []}                       # 이 센서에는 없는 항목
    else:
        raise HTTPException(status_code=400, detail="unknown metric")

    from_s, step_s = frm // 1000, step // 1000
    end_s = from_s + n * step_s          # 마지막 구간의 끝(미포함). 구간 = [t, t+step)

    def run():
        # 길이가 길면 집계 테이블을, 짧거나 아직 집계가 없는 부분은 원본을 읽어 (합계, 건수)로 합칩니다(bucket_sums).
        sums = bucket_sums(source, [item], [sid], from_s, end_s, from_s, step_s)
        pts = []
        for (i, _s), cell in sorted(sums.items()):
            ssum, cnt = cell[0]
            if cnt and 0 <= i < n:
                pts.append({"t": frm + i * step, "v": num(ssum / cnt)})
        return {"points": pts}

    return cached(("h", sid, table, col, frm, to, step), 20.0, run)   # table 도 키에 넣어야 radon_data.temperature 와 sensor_data.temperature 가 섞이지 않음


@app.get("/api/cameras/status")
def cameras_status():
    return []


@app.get("/api/access-events")
def access_events(frm: int = Query(0, alias="from"), to: int = Query(0)):
    return []


@app.post("/api/cameras/{cam_id}/reconnect")
def camera_reconnect(cam_id: str):
    return JSONResponse(status_code=501, content={"ok": False, "error": "CCTV 연동 전입니다"})


@app.get("/api/health")
def health():
    """DB 연결과 각 테이블의 가장 최근 시각(ms)만 보여 줍니다. 접속 정보는 나오지 않습니다."""
    bsql, bp = branch_clause()
    s = query(SENSOR_CONN, f"SELECT UNIX_TIMESTAMP(MAX(`timestamp`)) FROM {SENSOR_TABLE} WHERE 1=1{bsql}", bp)
    w = query(WATER_CONN, f"SELECT UNIX_TIMESTAMP(MAX(`timestamp`)) FROM {WATER_TABLE} WHERE 1=1{bsql}", bp)
    r = query(SENSOR_CONN, f"SELECT UNIX_TIMESTAMP(MAX(measured_dt)) FROM {RADON_TABLE} WHERE sensor_id = %s{bsql}", (RADON_DB_SENSOR_ID,) + bp)
    f = lambda r: int(r[0][0]) * 1000 if r and r[0][0] is not None else None
    return {"ok": True, "sensor_latest_ms": f(s), "water_latest_ms": f(w), "radon_latest_ms": f(r), "server_now_ms": int(time.time() * 1000)}


# ───────────────────────── 내보내기 (CSV / XLSX) ─────────────────────────
# GET /api/export?from=<ms>&to=<ms>&sensors=1,2,4&metrics=temp,hum,co2,water_level_m,power_vin_v&format=csv|xlsx&step=<ms>&dry=1
#  - 기간은 [from, to) 입니다. 2026-12-17 부터 90일 제한이 없습니다(행 수 상한만 적용). 긴 기간은 /history 와 같이 집계 테이블에서 읽습니다.
#  - step 은 5분(300000)·10분(600000, 기본)·1시간(3600000)·1일(86400000)·1개월(2592000000, 한국 시간 달력 월 단위) 평균만 받습니다(한국 시간 자정 기준 격자). 그 밖의 값은 400.
#  - 시각은 DB 에 저장된 한국 시간(KST) 그대로 내보냅니다. CSV 는 엑셀에서 한글이 깨지지 않도록 UTF-8 BOM 을 붙입니다.
#  - dry=1 이면 파일 대신 예상 행 수만 JSON 으로 돌려줍니다(화면이 다운로드 전에 보여 줌).
#  - 행 수가 상한을 넘으면 413 과 함께 '간격을 넓히거나 기간을 줄이라'는 안내를 돌려줍니다.
#  - SQL 은 /history 와 같이 SELECT 전용·파라미터 바인딩이며, 컬럼은 아래 화이트리스트에서만 고릅니다.
#    기간을 하루(원자료) 또는 2000구간(평균) 단위로 나눠 여러 번 조회하므로 쿼리 1건이 statement 시간 제한을 넘지 않습니다.
EXPORT_MAX_ROWS_CSV = int(env("EXPORT_MAX_ROWS_CSV", "300000"))      # CSV 한 번에 최대 행 수(중계 api.php 의 20초 제한 안에 끝나도록)
EXPORT_MAX_ROWS_XLSX = int(env("EXPORT_MAX_ROWS_XLSX", "100000"))    # XLSX 는 만들기가 느려 더 작게
_export_gate = threading.BoundedSemaphore(int(env("EXPORT_MAX_CONCURRENCY", "1")))   # 동시에 만드는 파일 수
EXPORT_STEPS = {300_000, 600_000, 3_600_000, DAY_MS, MONTH_STEP_MS}   # 2026-12-11: 5분·10분·1시간·1일 평균만 (원자료·1분·15분·30분·2시간·6시간·12시간 제거)
EXPORT_STEP_DEFAULT = 600_000                          # step 을 안 보내면 10분 평균
KST = _dt.timezone(_dt.timedelta(hours=9))
EXPORT_STEP_MSG = "간격(step)은 5분(300000), 10분(600000), 1시간(3600000), 1일(86400000), 1개월(2592000000 = 한국 시간 달력 1개월) 평균만 지원합니다"

# 내보낼 수 있는 항목: 요청 이름(화면 이름·서버 필드명 모두 허용) → (테이블 종류, 컬럼, 엑셀 머리글, 배율, 소수 자리)
# 수위는 화면과 같게 m × 100 = cm 로, power_vin_v 는 화면(config.js)처럼 '임시 공급전압(V)' 으로 적습니다.
EXPORT_ITEMS = {
    "temperature": ("s", "temperature", "온도(℃)", 1, 2),
    "humidity": ("s", "humidity", "습도(%)", 1, 2),
    "co2": ("s", "co2", "CO2(ppm)", 1, 1),
    "water_level_m": ("w", "water_level_m", "수위(cm)", 100, 3),
    "power_vin_v": ("w", "power_vin_v", "임시 공급전압(V)", 1, 3),
    "conductivity_ms_cm": ("w", "conductivity_ms_cm", "전기전도도(mS/cm)", 1, 4),
    "water_temp_degc": ("w", "water_temp_degc", "수온(℃)", 1, 2),
    "radon": ("r", "radon", "라돈(Bq/m³)", 1, 0),
    "radon_temp": ("r", "radon_temp", "온도(라돈센서)(℃)", 1, 2),
    "radon_hum": ("r", "radon_hum", "습도(라돈센서)(%)", 1, 1),
}
# 2026-12-11: 전기전도도(ec)는 monitoring_db.water_sensor.conductivity_ms_cm(mS/cm) 로 바로잡았습니다(이전: power_vin_v).
EXPORT_ALIAS = {"temp": "temperature", "hum": "humidity", "level": "water_level_m", "ec": "conductivity_ms_cm",
                "rtemp": "radon_temp", "rhum": "radon_hum"}
EXPORT_ORDER = list(EXPORT_ITEMS)


def export_parse(frm: int, to: int, sensors: str, metrics: str, step: int):
    """요청값 검사. 잘못된 값은 400 과 한국어 안내로 돌려줍니다."""
    if to <= frm or to - frm > MAX_RANGE_MS:
        raise HTTPException(status_code=400, detail="기간은 시작 < 종료여야 합니다")
    if step not in EXPORT_STEPS:
        raise HTTPException(status_code=400, detail=EXPORT_STEP_MSG)
    sids = []
    for raw in (sensors or "").split(","):
        if raw.strip():
            sid = parse_sensor(raw)
            if sid not in sids:
                sids.append(sid)
    names = []
    for raw in (metrics or "").split(","):
        k = EXPORT_ALIAS.get(raw.strip(), raw.strip())
        if not k:
            continue
        if k not in EXPORT_ITEMS:
            raise HTTPException(status_code=400, detail="unknown metric")
        if k not in names:
            names.append(k)
    names.sort(key=EXPORT_ORDER.index)
    air = [x for x in sids if x in AIR_SENSOR_IDS]     # 대기 항목은 대기 센서만(S4·S6 제외)
    s_items = [EXPORT_ITEMS[k] for k in names if EXPORT_ITEMS[k][0] == "s"] if air else []
    w_items = [EXPORT_ITEMS[k] for k in names if EXPORT_ITEMS[k][0] == "w"] if WATER_SENSOR_ID in sids else []
    r_items = [EXPORT_ITEMS[k] for k in names if EXPORT_ITEMS[k][0] == "r"] if RADON_SENSOR_ID in sids else []
    if not sids or not (s_items or w_items or r_items):
        raise HTTPException(status_code=400, detail="센서와 항목을 하나 이상 골라 주세요")
    if r_items:   # 라돈센서 온도·습도가 같은 표에 있으면 대기 쪽 머리글에 (대기)를 붙여 구분
        s_items = [(it[0], it[1], it[2].replace("온도(", "온도(대기)(").replace("습도(", "습도(대기)("), *it[3:]) for it in s_items]
    return air, s_items, w_items, r_items


def export_count(frm: int, to: int, sids: list, s_items: list, w_items: list, step: int, r_items: list = ()) -> tuple:
    """(센서 행 수, 수위 행 수, 라돈 행 수). 원자료는 COUNT 로 정확히, 평균은 구간 수 × 센서 수(최대치)로 셉니다."""
    if step:
        n = -(-(to - frm) // step) + 1
        return (n * len(sids) if s_items else 0, n if w_items else 0, n if r_items else 0)
    bsql, bp = branch_clause()
    f_s, t_s = frm / 1000, to / 1000
    sc = wc = 0
    if s_items:
        ph = ",".join(["%s"] * len(sids))
        sc = query(SENSOR_CONN, f"SELECT COUNT(*) FROM {SENSOR_TABLE} WHERE `timestamp` >= FROM_UNIXTIME(%s) AND `timestamp` < FROM_UNIXTIME(%s) "
                                f"AND sensor_id IN ({ph}){bsql}", (f_s, t_s) + tuple(sids) + bp)[0][0] or 0
    if w_items:
        wc = query(WATER_CONN, f"SELECT COUNT(*) FROM {WATER_TABLE} WHERE `timestamp` >= FROM_UNIXTIME(%s) AND `timestamp` < FROM_UNIXTIME(%s){bsql}",
                   (f_s, t_s) + bp)[0][0] or 0
    rc = 0
    if r_items:
        rc = query(SENSOR_CONN, f"SELECT COUNT(*) FROM {RADON_TABLE} WHERE measured_dt >= FROM_UNIXTIME(%s) AND measured_dt < FROM_UNIXTIME(%s) "
                                f"AND sensor_id = %s AND radon < %s{bsql}", (f_s, t_s, RADON_DB_SENSOR_ID, RADON_MAX_VALID) + bp)[0][0] or 0
    return int(sc), int(wc), int(rc)


def export_windows(frm: int, to: int, step: int):
    """조회를 나눌 구간들. 원자료는 하루씩, 평균은 2000구간씩(구간 경계는 격자에 맞춤)."""
    size = DAY_MS if not step else step * 2000
    t = frm
    while t < to:
        e = min(to, t + size)
        yield t, e
        t = e


def export_rows(frm: int, to: int, sids: list, s_items: list, w_items: list, step: int, r_items: list = ()):
    """(센서 행 목록, 수위 행 목록)을 창(window) 단위로 차례로 내줍니다. 각 행 = (시각 datetime(KST), 센서 이름, 값...)."""
    bsql, bp = branch_clause()
    ph = ",".join(["%s"] * len(sids)) or "NULL"
    step_s = step // 1000
    # 평균 격자: 한국 시간 자정 기준(예: 1시간 간격이면 정각). 첫 구간은 from 보다 앞에서 시작할 수 있지만 값은 from 이후만 평균합니다.
    grid0 = ((frm // 1000 + 9 * 3600) // step_s) * step_s - 9 * 3600 if step else 0
    scol = ", ".join(f"`{c[1]}`" for c in s_items)
    wcol = ", ".join(f"`{c[1]}`" for c in w_items)
    savg = ", ".join(f"AVG(`{c[1]}`)" for c in s_items)
    wavg = ", ".join(f"AVG(`{c[1]}`)" for c in w_items)

    def avgs(cells):      # [[합계, 건수], ...] → 평균 목록(건수 0 이면 None)
        return [c[0] / c[1] if c[1] else None for c in cells]

    def conv(vals, items):
        return [None if v is None else round(float(v) * it[3], it[4]) for v, it in zip(vals, items)]

    is_month = step == MONTH_STEP_MS

    def bucket_dt(b):      # 달력 1개월이면 b 가 이미 월 시작 UNIX 초
        return _dt.datetime.fromtimestamp(int(b) if is_month else grid0 + int(b) * step_s, KST).replace(tzinfo=None)

    def sums_of(source, items, sids_, a_s, e_s):
        return month_sums(source, items, sids_, a_s, e_s) if is_month else bucket_sums(source, items, sids_, a_s, e_s, grid0, step_s)

    for a, e in export_windows(frm, to, step):
        a_s, e_s = a / 1000, e / 1000
        srows, wrows = [], []
        if s_items:
            if step:
                sums = sums_of("sensor", [(c[1], f"`{c[1]}`") for c in s_items], sids, a_s, e_s)
                srows = [[bucket_dt(b), f"S{sid}"] + conv(avgs(v), s_items) for (b, sid), v in sorted(sums.items())]
            else:
                rs = query(SENSOR_CONN,
                           f"SELECT `timestamp`, sensor_id, {scol} FROM {SENSOR_TABLE} "
                           f"WHERE `timestamp` >= FROM_UNIXTIME(%s) AND `timestamp` < FROM_UNIXTIME(%s) AND sensor_id IN ({ph}){bsql} "
                           f"ORDER BY `timestamp`, sensor_id",
                           (a_s, e_s) + tuple(sids) + bp)
                srows = [[r[0], f"S{r[1]}"] + conv(r[2:], s_items) for r in rs]
        if w_items:
            if step:
                sums = sums_of("water", [(c[1], f"`{c[1]}`") for c in w_items], [WATER_SENSOR_ID], a_s, e_s)
                wrows = [[bucket_dt(b), f"S{WATER_SENSOR_ID}"] + conv(avgs(v), w_items) for (b, _sid), v in sorted(sums.items())]
            else:
                rs = query(WATER_CONN,
                           f"SELECT `timestamp`, {wcol} FROM {WATER_TABLE} "
                           f"WHERE `timestamp` >= FROM_UNIXTIME(%s) AND `timestamp` < FROM_UNIXTIME(%s){bsql} ORDER BY `timestamp`",
                           (a_s, e_s) + bp)
                wrows = [[r[0], f"S{WATER_SENSOR_ID}"] + conv(r[1:], w_items) for r in rs]
        rrows = []
        if r_items:   # 라돈: sensor_db.radon_data, 시각 measured_dt, 오류값(RADON_MAX_VALID 이상) 제외
            rp = (RADON_DB_SENSOR_ID, RADON_MAX_VALID) + bp
            rcol = ", ".join(RADON_SQL[c[1]] if c[1] in RADON_SQL else RADON_SQL["radon"] for c in r_items)
            ravg = ", ".join(f"AVG({RADON_SQL[c[1]]})" for c in r_items)
            if step:
                sums = sums_of("radon", [(c[1], RADON_SQL[c[1]]) for c in r_items], [RADON_SENSOR_ID], a_s, e_s)
                rrows = [[bucket_dt(b), f"S{RADON_SENSOR_ID}"] + conv(avgs(v), r_items) for (b, _sid), v in sorted(sums.items())]
            else:
                rs = query(SENSOR_CONN,
                           f"SELECT measured_dt, {rcol} FROM {RADON_TABLE} "
                           f"WHERE measured_dt >= FROM_UNIXTIME(%s) AND measured_dt < FROM_UNIXTIME(%s) AND sensor_id = %s AND radon < %s{bsql} "
                           f"ORDER BY measured_dt", (a_s, e_s) + rp)
                rrows = [[r[0], f"S{RADON_SENSOR_ID}"] + conv(r[1:], r_items) for r in rs]
        yield srows, wrows, rrows


def export_step_label(step: int) -> str:
    """0 → 원자료, 3600000 → 1시간 평균"""
    if not step:
        return "원자료"
    if step == MONTH_STEP_MS:
        return "1개월 평균"
    return (f"{step // DAY_MS}일" if step >= DAY_MS else f"{step // 3_600_000}시간" if step >= 3_600_000 else f"{step // 60_000}분") + " 평균"


def export_name(frm: int, to: int, step: int, ext: str) -> tuple:
    """(한글 파일 이름, ASCII 대체 이름). 예) 동굴센서_20261201-0000_20261208-0000_1시간평균.csv"""
    f = _dt.datetime.fromtimestamp(frm / 1000, KST).strftime("%Y%m%d-%H%M")
    t = _dt.datetime.fromtimestamp(to / 1000, KST).strftime("%Y%m%d-%H%M")
    return f"동굴센서_{f}_{t}_{export_step_label(step).replace(' ', '')}.{ext}", f"cave_sensor_{f}_{t}.{ext}"


def ts_text(v) -> str:
    return v.strftime("%Y-%m-%d %H:%M:%S") if isinstance(v, _dt.datetime) else str(v)


@app.get("/api/export")
def export_data(frm: int = Query(alias="from"), to: int = Query(), sensors: str = Query(""), metrics: str = Query(""),
                format: str = Query("csv"), step: str = Query(str(EXPORT_STEP_DEFAULT)), dry: int = Query(0)):
    fmt = format.lower()
    if fmt not in ("csv", "xlsx"):
        raise HTTPException(status_code=400, detail="format 은 csv 또는 xlsx 입니다")
    try:
        step = int(step)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail=EXPORT_STEP_MSG)
    sids, s_items, w_items, r_items = export_parse(frm, to, sensors, metrics, step)
    limit = EXPORT_MAX_ROWS_CSV if fmt == "csv" else EXPORT_MAX_ROWS_XLSX
    sc, wc, rc = export_count(frm, to, sids, s_items, w_items, step, r_items)
    total = sc + wc + rc
    if dry:
        return {"rows": total, "sensorRows": sc, "waterRows": wc, "radonRows": rc, "estimate": bool(step), "limit": limit, "ok": total <= limit}
    if total > limit:
        return JSONResponse(status_code=413, content={"error": "too_many_rows", "rows": total, "limit": limit,
                                                      "detail": f"{total:,}행으로 {fmt.upper()} 상한({limit:,}행)을 넘습니다. 평균 간격을 넓히거나 기간·센서를 줄여 주세요."})
    if total == 0:
        return JSONResponse(status_code=404, content={"error": "no_rows", "detail": "이 기간에 받은 기록이 없습니다."})
    if fmt == "xlsx":
        try:
            from openpyxl import Workbook                      # 서버에 openpyxl 이 없으면 CSV 만 됩니다
        except ImportError:
            return JSONResponse(status_code=501, content={"error": "xlsx_unavailable", "detail": "서버에 openpyxl 이 설치되어 있지 않아 XLSX 를 만들 수 없습니다. CSV 를 써 주세요."})
    if not _export_gate.acquire(timeout=1):
        return JSONResponse(status_code=429, content={"error": "busy", "detail": "다른 내보내기를 만드는 중입니다. 잠시 후 다시 시도해 주세요."})
    try:
        s_head = ["시각(KST)", "센서"] + [c[2] for c in s_items]
        w_head = ["시각(KST)", "센서"] + [c[2] for c in w_items]
        name, ascii_name = export_name(frm, to, step, fmt)
        out = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
        if fmt == "csv":
            # 한 표에 센서·수위 행을 시각 순으로 함께 적고, 해당하지 않는 칸은 비웁니다.
            head = ["시각(KST)", "센서"] + [c[2] for c in s_items] + [c[2] for c in w_items] + [c[2] for c in r_items]
            txt = io.TextIOWrapper(out, encoding="utf-8-sig", newline="")
            wr = csv.writer(txt)
            wr.writerow(head)
            ns, nw, nr = len(s_items), len(w_items), len(r_items)
            for srows, wrows, rrows in export_rows(frm, to, sids, s_items, w_items, step, r_items):
                rows = ([r + [None] * (nw + nr) for r in srows] + [r[:2] + [None] * ns + r[2:] + [None] * nr for r in wrows]
                        + [r[:2] + [None] * (ns + nw) + r[2:] for r in rrows])
                rows.sort(key=lambda r: r[0])                   # 같은 창 안에서 시각 순(안정 정렬이라 센서 순서 유지)
                wr.writerows([[ts_text(r[0])] + ["" if v is None else v for v in r[1:]] for r in rows])
            txt.flush()
            txt.detach()
            media = "text/csv; charset=utf-8"
        else:
            # 시트: 센서(온도·습도·CO2), 수위(수위·공급전압), 정보(조회 조건). 시각은 엑셀 날짜 칸(한국 시간)입니다.
            wb = Workbook(write_only=True)
            if s_items:
                ws = wb.create_sheet("센서")
                ws.freeze_panes = "A2"
                ws.column_dimensions["A"].width = 20
                ws.append(s_head)
            if w_items:
                ww = wb.create_sheet("수위")
                ww.freeze_panes = "A2"
                ww.column_dimensions["A"].width = 20
                ww.append(w_head)
            if r_items:
                wrd = wb.create_sheet("라돈")
                wrd.freeze_panes = "A2"
                wrd.column_dimensions["A"].width = 20
                wrd.append(["시각(KST)", "센서"] + [c[2] for c in r_items])
            from openpyxl.cell import WriteOnlyCell

            def tc(ws_, v):
                c = WriteOnlyCell(ws_, value=v)
                c.number_format = "yyyy-mm-dd hh:mm:ss"
                return c
            for srows, wrows, rrows in export_rows(frm, to, sids, s_items, w_items, step, r_items):
                for r in srows:
                    ws.append([tc(ws, r[0])] + r[1:])
                for r in wrows:
                    ww.append([tc(ww, r[0])] + r[1:])
                for r in rrows:
                    wrd.append([tc(wrd, r[0])] + r[1:])
            info = wb.create_sheet("정보")
            fs = lambda ms: _dt.datetime.fromtimestamp(ms / 1000, KST).strftime("%Y-%m-%d %H:%M:%S")
            for row in (["항목", "값"], ["기간 시작(KST)", fs(frm)], ["기간 끝(KST, 미포함)", fs(to)],
                        ["간격", "원자료(측정 행 그대로)" if not step else export_step_label(step) + " (구간 시작 시각 기준)"],
                        ["센서", ", ".join(f"S{s}" for s in sorted(set(sids) | ({WATER_SENSOR_ID} if w_items else set()) | ({RADON_SENSOR_ID} if r_items else set())))],
                        ["항목", ", ".join(c[2] for c in s_items + w_items + r_items)],
                        ["행 수(센서/수위/라돈)", f"{sc:,} / {wc:,} / {rc:,}" + (" (평균은 최대치)" if step else "")],
                        ["만든 시각(KST)", _dt.datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S")]):
                info.append(row)
            wb.save(out)
            media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        size = out.tell()
        out.seek(0)
        body = out.read()
        out.close()
    finally:
        _export_gate.release()
    log.info("export %s rows=%d bytes=%d", fmt, total, size)
    return Response(content=body, media_type=media, headers={
        "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}",
        "Cache-Control": "no-store", "X-Export-Rows": str(total)})


# ───────────────────────── CCTV (MediaMTX HLS 중계 + 공용 계정 로그인) ─────────────────────────
# 비밀값(카메라 주소·읽기 비밀번호·로그인 해시)은 이 백엔드만 읽습니다. 로그·응답에는 넣지 않습니다.
CCTV_DIR = Path(env("CCTV_DIR")) if env("CCTV_DIR") else ROOT / "cctv"
MTX_CONF = CCTV_DIR / "mediamtx.yml"
READER_SECRET = CCTV_DIR / "reader.secret"
VIEWER_FILE = CCTV_DIR / "viewer.json"
MTX_HLS = "http://127.0.0.1:8888"
MTX_READER = "cctv_reader"
CCTV_COOKIE = "cave_cctv"
SESSION_TTL = 2 * 3600                 # 2026-12-16: 로그인 후 2시간이 지나면 서버에서 세션 만료(8시간 -> 2시간)
FAIL_MAX, LOCK_SEC = 5, 600
HLS_FILE = re.compile(r"[A-Za-z0-9_.-]{1,80}\.(m3u8|mp4|m4s)")
HLS_QUERY = re.compile(r"[A-Za-z0-9_=&.-]{0,100}")

_cam_cache = (0.0, frozenset())
_sessions: dict = {}                    # 토큰 -> 만료 시각(메모리 전용: 서버를 다시 켜면 모두 로그아웃)
_fails: dict = {}                       # IP -> [실패 횟수, 잠금 해제 시각]
_auth_lock = threading.Lock()
_mtx_jar = http.cookiejar.CookieJar()   # MediaMTX 의 cookieCheck 쿠키를 보관
_mtx = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(_mtx_jar))


def active_cams() -> frozenset:
    """mediamtx.yml 에서 주석이 아닌 '  cctvN:' 경로 이름들(5초 캐시). 파일이 없으면 빈 집합."""
    global _cam_cache
    now = time.time()
    if now - _cam_cache[0] < 5:
        return _cam_cache[1]
    try:
        names = frozenset(re.findall(r"^  (cctv\d+):[ \t\r]*$", MTX_CONF.read_text(encoding="utf-8"), re.M))
    except OSError:
        names = frozenset()
    _cam_cache = (now, names)
    return names


def client_ip(request: Request) -> str:
    ip = request.client.host if request.client else ""
    if ip in ("127.0.0.1", "::1"):                      # 중계(cctv.php)가 보낸 값만 믿음
        xff = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if re.fullmatch(r"[0-9A-Fa-f:.]{1,45}", xff):
            return xff
    return ip


def logged_in(request: Request) -> bool:
    tok = request.cookies.get(CCTV_COOKIE)
    with _auth_lock:
        exp = _sessions.get(tok or "")
        if exp is not None and exp < time.time():
            _sessions.pop(tok, None)
            exp = None
    return exp is not None


def session_left(request: Request) -> int:
    """남은 세션 시간(초). 로그인 상태가 아니면 0."""
    with _auth_lock:
        exp = _sessions.get(request.cookies.get(CCTV_COOKIE) or "")
    return max(0, int(exp - time.time())) if exp else 0


def cctv_json(status: int, body: dict) -> JSONResponse:
    return JSONResponse(status_code=status, content=body, headers={"Cache-Control": "no-store"})


class LoginBody(BaseModel):
    user: str = Field(max_length=100)
    passwd: str = Field(alias="pass", max_length=200)


@app.post("/api/cctv/login")
@app.post("/cctv/login")
def cctv_login(body: LoginBody, request: Request):
    ip, now = client_ip(request), time.time()
    with _auth_lock:
        f = _fails.get(ip)
        if f and f[1] > now:
            return cctv_json(429, {"ok": False, "error": "로그인 시도가 너무 많습니다. 잠시 뒤 다시 시도하세요"})
        for t in [t for t, e in _sessions.items() if e < now]:
            del _sessions[t]
    try:
        v = json.loads(VIEWER_FILE.read_text(encoding="utf-8"))
        salt, want, it, vuser = bytes.fromhex(v["salt"]), bytes.fromhex(v["hash"]), int(v["iter"]), str(v["user"])
    except (OSError, ValueError, KeyError, TypeError):
        return cctv_json(503, {"ok": False, "error": "로그인 계정이 아직 설정되지 않았습니다"})
    got = hashlib.pbkdf2_hmac("sha256", body.passwd.encode("utf-8"), salt, it)   # 아이디가 틀려도 계산해 시간 차이를 줄임
    ok = hmac.compare_digest(body.user.encode("utf-8"), vuser.encode("utf-8")) & hmac.compare_digest(got, want)
    with _auth_lock:
        if not ok:
            f = _fails.setdefault(ip, [0, 0.0])
            f[0] += 1
            if f[0] >= FAIL_MAX:
                f[0], f[1] = 0, now + LOCK_SEC
            return cctv_json(401, {"ok": False, "error": "아이디 또는 비밀번호가 다릅니다"})
        _fails.pop(ip, None)
        tok = secrets.token_urlsafe(32)
        _sessions[tok] = now + SESSION_TTL
    resp = cctv_json(200, {"ok": True, "expiresIn": SESSION_TTL})
    resp.set_cookie(CCTV_COOKIE, tok, httponly=True, samesite="lax", path="/")
    return resp


@app.post("/api/cctv/logout")
@app.post("/cctv/logout")
def cctv_logout(request: Request):
    with _auth_lock:
        _sessions.pop(request.cookies.get(CCTV_COOKIE) or "", None)
    resp = cctv_json(200, {"ok": True})
    resp.delete_cookie(CCTV_COOKIE, path="/")
    return resp


@app.get("/api/cctv/status")
@app.get("/cctv/status")
def cctv_status(request: Request):
    return cctv_json(200, {"ok": True, "loggedIn": logged_in(request), "expiresIn": session_left(request)})


@app.get("/api/cctv/hls/{cam}/{file}")
@app.get("/cctv/hls/{cam}/{file}")
def cctv_hls(cam: str, file: str, request: Request):
    if not logged_in(request):
        return cctv_json(401, {"ok": False, "error": "로그인이 필요합니다"})
    if cam not in active_cams() or not HLS_FILE.fullmatch(file):
        return cctv_json(404, {"ok": False, "error": "없는 영상입니다"})
    try:
        pw = READER_SECRET.read_text(encoding="utf-8").strip()
    except OSError:
        return cctv_json(503, {"ok": False, "error": "CCTV 서버 설정이 없습니다"})
    q = request.url.query
    url = f"{MTX_HLS}/{cam}/{file}" + (f"?{q}" if q and HLS_QUERY.fullmatch(q) else "")
    req = urllib.request.Request(url, headers={"Authorization": "Basic " + base64.b64encode(f"{MTX_READER}:{pw}".encode()).decode()})
    try:
        with _mtx.open(req, timeout=20) as r:
            status, data, ctype = r.status, r.read(), r.headers.get("Content-Type")
    except urllib.error.HTTPError as e:
        status, data, ctype = e.code, e.read(), e.headers.get("Content-Type")
        e.close()
    except (urllib.error.URLError, OSError):
        return cctv_json(502, {"ok": False, "error": "CCTV 서버에 연결하지 못했습니다"})
    headers = {"Cache-Control": "no-store"} if file.endswith(".m3u8") else {}
    return Response(content=data, status_code=status, media_type=ctype or "application/octet-stream", headers=headers)


# 썸네일(정지 화면): CCTV 탭 카메라 목록용. 영상을 계속 열어 두지 않고, 요청이 올 때 60초 캐시가 낡았으면 카메라 한 대만
# cctv_thumb.py(별도 가상환경 thumbenv, PyAV)로 한 장 뜹니다. 로그인 필요, 카메라 주소는 이 서버 안에서만 쓰입니다.
THUMB_DIR = CCTV_DIR / "thumbs"
THUMB_TTL, THUMB_BACKOFF = 60, 20
THUMB_PY, THUMB_SCRIPT = ROOT / "thumbenv" / "bin" / "python", ROOT / "cctv_thumb.py"
THUMB_NAME = re.compile(r"(cctv\d{1,2})\.jpg")
_thumb_locks: dict = {}
_thumb_fail: dict = {}                  # 카메라 -> 마지막 실패 시각(실패한 카메라를 계속 두드리지 않게)


@app.get("/api/cctv/thumb/{name}")
@app.get("/cctv/thumb/{name}")
def cctv_thumb(name: str, request: Request):
    if not logged_in(request):
        return cctv_json(401, {"ok": False, "error": "로그인이 필요합니다"})
    m = THUMB_NAME.fullmatch(name)
    if not m or m.group(1) not in active_cams():
        return cctv_json(404, {"ok": False, "error": "없는 영상입니다"})
    cam = m.group(1)
    p = THUMB_DIR / f"{cam}.jpg"

    def age():
        try:
            return time.time() - p.stat().st_mtime
        except OSError:
            return None

    a = age()
    if a is None or a >= THUMB_TTL:
        with _auth_lock:
            lock = _thumb_locks.setdefault(cam, threading.Lock())
        with lock:                                         # 같은 카메라를 동시에 여러 번 뜨지 않음
            a = age()
            if (a is None or a >= THUMB_TTL) and time.time() - _thumb_fail.get(cam, 0) > THUMB_BACKOFF:
                try:
                    r = subprocess.run([str(THUMB_PY), str(THUMB_SCRIPT), cam], timeout=35, stdin=subprocess.DEVNULL,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=str(ROOT),
                                       env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": os.environ.get("HOME", ""), "CCTV_DIR": str(CCTV_DIR)})
                    if r.returncode != 0:
                        _thumb_fail[cam] = time.time()
                except (subprocess.TimeoutExpired, OSError):
                    _thumb_fail[cam] = time.time()
                a = age()
    if a is None:
        return cctv_json(503, {"ok": False, "error": "화면을 가져오지 못했습니다"})
    try:
        data = p.read_bytes()
    except OSError:
        return cctv_json(503, {"ok": False, "error": "화면을 가져오지 못했습니다"})
    cc = f"private, max-age={max(1, int(THUMB_TTL - a))}" if a < THUMB_TTL else "no-store"
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": cc})


# ───────────────────────── 정적 대시보드 ─────────────────────────
# backend/ 폴더(.env 포함)가 밖으로 나가지 않도록, 필요한 것만 골라서 서비스합니다.
@app.get("/")
def root():
    return RedirectResponse("/index.html?source=rest&base=/api")   # 주소창에 / 만 쳐도 REST 모드로 열림


@app.get("/index.html")
def index():
    return FileResponse(ROOT / "index.html")


app.mount("/js", StaticFiles(directory=ROOT / "js"), name="js")
app.mount("/assets", StaticFiles(directory=ROOT / "assets"), name="assets")


class SafeStatic(StaticFiles):
    """/mobile 전용 정적 서비스: 허용한 확장자만 내려주고, 점(.)으로 시작하는 파일(.DS_Store, .env 등)은 404 로 막습니다."""
    ALLOWED = {".html", ".css", ".js", ".png", ".jpg", ".svg", ".ico"}

    async def get_response(self, path, scope):
        p = Path(path)
        if any(part.startswith(".") and part not in (".", "..") for part in p.parts) or (p.suffix and p.suffix.lower() not in self.ALLOWED):
            raise HTTPException(status_code=404)
        return await super().get_response(path, scope)


if (ROOT / "mobile").is_dir():          # mobile 폴더가 없으면 마운트하지 않음
    app.mount("/mobile", SafeStatic(directory=ROOT / "mobile", html=True), name="mobile")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=env("HOST", "127.0.0.1"), port=int(env("PORT", "8000")))
