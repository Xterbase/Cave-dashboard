#!/usr/bin/env python3
"""
집계 테이블(cave_agg_5m → 1h → 1d → 1mo) 채우기. 최초 적재와 10분 갱신이 같은 명령입니다.

  python agg.py                       진행 위치부터 현재까지 채우고, 최근 3시간은 다시 계산 (10분마다)
  python agg.py --lookback 168        최근 7일을 다시 계산 (하루 한 번 정합 맞추기)
  python agg.py --to 2025-02-16       그 날짜 0시 전까지만 채움 (하루치 시험 적재용)

안전 규칙
- 원본은 SELECT 만 합니다. 쓰기는 write() 한 곳으로만 하고, cave_agg_ 테이블이 아니면 실행 전에 멈춥니다.
- 하루치(행·진행 위치)를 한 트랜잭션으로 저장합니다. 중간에 꺼지면 그 하루는 없던 일이 되고 다음 실행이 이어서 합니다.
- 원본은 잠금 없는 일반 SELECT 로 읽어 옵니다. 센서 값의 실시간 저장을 막지 않습니다.
"""
import argparse
import datetime as dt
import re
import sys
import time

import pymysql

import main as m    # 접속 설정, 테이블 이름, 라돈 제외 규칙을 백엔드와 똑같이 씁니다

AGG = {k: f"{m.WATER_DB}.`cave_agg_{k}`" for k in ("5m", "1h", "1d", "1mo", "state")}
FMT = {"1h": "%Y-%m-%d %H:00:00", "1d": "%Y-%m-%d 00:00:00", "1mo": "%Y-%m-01 00:00:00"}
DAY = dt.timedelta(days=1)
UPSERT = " ON DUPLICATE KEY UPDATE n=VALUES(n), avg_v=VALUES(avg_v), min_v=VALUES(min_v), max_v=VALUES(max_v)"
_air = ",".join(str(int(x)) for x in m.AIR_SENSOR_IDS)

# 원본별: 테이블, 시각 열, 저장할 센서 번호(SQL 식), 추가 조건, {항목: SQL 식}
SOURCES = {
    "sensor": (m.SENSOR_TABLE, "timestamp", "sensor_id", f" AND sensor_id IN ({_air})",
               {"temperature": "temperature", "humidity": "humidity", "co2": "co2"}),
    "water": (m.WATER_TABLE, "timestamp", str(m.WATER_SENSOR_ID), "", {c: c for c in m.WATER_COLS.values()}),
    "radon": (m.RADON_TABLE, "measured_dt", str(m.RADON_SENSOR_ID),
              f" AND sensor_id = {m.RADON_DB_SENSOR_ID} AND radon < {m.RADON_MAX_VALID}{m.RADON_RESET_SKIP_SQL}", m.RADON_SQL),
}


def floor(t, tier):
    if tier == "5m":
        return t.replace(minute=t.minute // 5 * 5, second=0, microsecond=0)
    return dt.datetime.strptime(t.strftime(FMT[tier]), "%Y-%m-%d %H:%M:%S")


def ceil(t, tier):
    f = floor(t, tier)
    return f if f == t else floor(f + {"1h": dt.timedelta(hours=1), "1d": DAY, "1mo": dt.timedelta(days=32)}[tier], tier)


def connect():
    c = pymysql.connect(**m.WATER_CONN, charset="utf8mb4", autocommit=False, connect_timeout=m.CONNECT_TIMEOUT_S,
                        read_timeout=m.READ_TIMEOUT_S, write_timeout=m.READ_TIMEOUT_S)
    with c.cursor() as cur:
        cur.execute("SET time_zone = %s", (m.DB_TZ,))
        cur.execute("SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED")
        cur.execute("SET SESSION innodb_lock_wait_timeout = 5")
        cur.execute(f"SET SESSION max_statement_time = {int(m.STATEMENT_TIMEOUT_S)}")
    return c


_ALLOWED = re.compile(r"(?:INSERT INTO|UPDATE) " + re.escape(m.WATER_DB) + r"\.`cave_agg_(?:5m|1h|1d|1mo|state)`[ (]")


def write(cur, sql, rows=None, args=None):
    """유일한 쓰기 통로. cave_agg_ 테이블에 대한 INSERT·UPDATE 가 아니면 실행하지 않습니다."""
    if not _ALLOWED.match(sql) or ";" in sql:
        raise RuntimeError("허용되지 않은 쓰기: " + sql[:60])
    cur.executemany(sql, rows) if rows is not None else cur.execute(sql, args)


def fill(c, source, a, b):
    """[a, b) 를 원본에서 다시 계산해 네 단계와 진행 위치까지 한 트랜잭션으로 저장합니다."""
    table, tcol, sid, where, metrics = SOURCES[source]
    sids = _air if source == "sensor" else sid
    names = ",".join(f"'{k}'" for k in metrics)
    # + 0e0: FLOAT·DECIMAL 을 그대로 받으면 6자리 등으로 잘리므로 배정밀도로 바꿔 받음
    cols = ", ".join(f"COUNT({x}), AVG(({x}) + 0e0), MIN({x}) + 0e0, MAX({x}) + 0e0" for x in metrics.values())
    own = f"branch_id = {m.BRANCH} AND metric IN ({names}) AND sensor_id IN ({sids})"   # 기본키를 타도록 IN 으로 나열
    with c.cursor() as cur:
        cur.execute(f"SELECT {sid} AS s, FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(`{tcol}`) / 300) * 300) AS b, {cols} FROM {table} "
                    f"WHERE branch_id = {m.BRANCH} AND `{tcol}` >= %s AND `{tcol}` < %s{where} GROUP BY s, b", (a, b))
        rows = [(m.BRANCH, k, r[0], r[1], *r[2 + 4 * i:6 + 4 * i])
                for r in cur.fetchall() for i, k in enumerate(metrics) if r[2 + 4 * i]]
        # 원본에서 사라진 구간의 옛 값이 남지 않게 먼저 무효(n=0)로 바꾸고, 있는 값으로 덮어씁니다(DELETE 권한 없음).
        write(cur, f"UPDATE {AGG['5m']} SET n = 0, avg_v = NULL, min_v = NULL, max_v = NULL WHERE {own} AND bucket >= %s AND bucket < %s", args=(a, b))
        if rows:
            write(cur, f"INSERT INTO {AGG['5m']} (branch_id, metric, sensor_id, bucket, n, avg_v, min_v, max_v) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)" + UPSERT, rows)
        prev = "5m"
        for tier in ("1h", "1d", "1mo"):
            write(cur, f"INSERT INTO {AGG[tier]} (branch_id, metric, sensor_id, bucket, n, avg_v, min_v, max_v) "
                       f"SELECT branch_id, metric, sensor_id, DATE_FORMAT(bucket, %s) AS b, SUM(n), SUM(avg_v * n) / NULLIF(SUM(n), 0), MIN(min_v), MAX(max_v) "
                       f"FROM {AGG[prev]} WHERE {own} AND bucket >= %s AND bucket < %s GROUP BY branch_id, metric, sensor_id, b" + UPSERT,
                  args=(FMT[tier], floor(a, tier), ceil(b, tier)))
            prev = tier
        # 진행 위치는 '다 끝난 구간'까지만 적습니다(진행 중인 시간·날짜·달은 미완료). 뒤로 되돌리지 않습니다.
        write(cur, f"INSERT INTO {AGG['state']} (branch_id, source, tier, done_through) VALUES (%s,%s,%s,%s) "
                   f"ON DUPLICATE KEY UPDATE done_through = GREATEST(done_through, VALUES(done_through))",
              [(m.BRANCH, source, t, floor(b, t)) for t in ("5m", "1h", "1d", "1mo")])
    c.commit()
    return len(rows)


def run_source(c, source, lookback, to):
    table, tcol, _, where, _ = SOURCES[source]
    with c.cursor() as cur:
        cur.execute("SELECT NOW()")
        end = floor(cur.fetchone()[0], "5m")
        cur.execute(f"SELECT done_through FROM {AGG['state']} WHERE branch_id = %s AND source = %s AND tier = '5m'", (m.BRANCH, source))
        row = cur.fetchone()
        if row:
            a = min(row[0], end - lookback)
        else:
            cur.execute(f"SELECT MIN(`{tcol}`) FROM {table} WHERE branch_id = {m.BRANCH} AND `{tcol}` > '2000-01-01'{where}")
            first = cur.fetchone()[0]
            if first is None:
                return 0, 0
            a = floor(first, "1d")
    c.commit()
    a, end = floor(a, "5m"), min(end, to) if to else end
    days = n = 0
    while a < end:
        b = min(floor(a, "1d") + DAY, end)
        t = time.monotonic()
        n += fill(c, source, a, b)
        days += 1
        if b < end:
            time.sleep(time.monotonic() - t)     # 일한 만큼 쉬어 DB 를 절반만 씁니다
        a = b
    return days, n


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--lookback", type=int, default=3, help="다시 계산할 최근 시간(시간 단위)")
    p.add_argument("--to", type=dt.datetime.fromisoformat, help="이 날짜 0시 전까지만 채움 (YYYY-MM-DD)")
    o = p.parse_args()
    if m.BRANCH is None or m.SENSOR_CONN != m.WATER_CONN:
        raise SystemExit("[설정 오류] BRANCH_ID 가 있어야 하고, 센서·수위 DB 접속 계정이 같아야 합니다.")
    failed = False
    try:
        c = connect()
        with c.cursor() as cur:
            cur.execute("SELECT GET_LOCK('cave_agg', 0)")
            if cur.fetchone()[0] != 1:
                print("이미 실행 중이라 이번에는 건너뜁니다.")
                return 0
        for source in SOURCES:
            t = time.monotonic()
            try:
                days, n = run_source(c, source, dt.timedelta(hours=o.lookback), o.to)
                print(f"{source}: {days}개 구간, 5분 행 {n}개, {time.monotonic() - t:.1f}초", flush=True)
            except pymysql.MySQLError as e:        # 한 원본이 실패해도 나머지는 계속. 메시지에는 접속 정보가 있을 수 있어 번호만
                failed = True
                print(f"{source}: 실패 {type(e).__name__} (errno={e.args[0] if e.args else '?'})", flush=True)
                try:
                    c.rollback()
                except pymysql.MySQLError:
                    break                          # 연결이 끊겼으면 멈춤. 다음 실행이 이어서 합니다
        c.close()
    except pymysql.MySQLError as e:
        failed = True
        print(f"DB 오류 {type(e).__name__} (errno={e.args[0] if e.args else '?'})", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
