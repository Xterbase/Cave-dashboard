#!/usr/bin/env python3
"""
/history·/export 의 집계 테이블 읽기(main.bucket_sums) 시험. 맥 안의 임시 MariaDB 10.6 만 사용하고 학교 DB 에는 접속하지 않습니다.
  .venv/bin/python test_hist.py
임시 DB 에 가상 데이터 50일을 만들고 agg.py 로 집계를 채운 뒤, 같은 조회를 '원본만(AGG_ENABLED=False)'과 '집계 사용'으로 각각 읽어 같은지 대조합니다.
"""
import datetime as dt, os, shutil, subprocess, sys, time
import test_agg as T

HERE, W = T.HERE, T.W
good = True
def ok(name, cond, detail=""):
    global good
    good &= bool(cond); print(f"{'통과' if cond else '실패'} | {name} | {detail}", flush=True)


def now_y(kst):
    import datetime as d
    return d.datetime.now(kst).year


def run():
    s = T.Server(W / "d"); T.setup(s, 50)
    rc, out = T.agg_done(); print("적재:", rc, out, flush=True)
    os.environ.update({k: v for k, v in T.ENV.items() if k != "PATH"})
    sys.path.insert(0, str(W / "backend"))
    import main as m
    from fastapi import HTTPException

    def both(source, items, sids, a, e, g0, st):
        m._cache.clear(); m.AGG_ENABLED = False; raw = m.bucket_sums(source, items, sids, a, e, g0, st)
        m._cache.clear(); m.AGG_ENABLED = True; agg = m.bucket_sums(source, items, sids, a, e, g0, st)
        return raw, agg

    def close(r, a):
        if set(r) != set(a): return False, f"키 불일치 {len(r)} vs {len(a)}"
        for k in r:
            for (s1, c1), (s2, c2) in zip(r[k], a[k]):
                if c1 != c2 or abs(s1 - s2) > 1e-6 * max(1.0, abs(s1)): return False, f"{k}: ({s1},{c1}) vs ({s2},{c2})"
        return True, f"{len(r)}칸"

    now = int(time.time()); off = m.TZ_OFF_S
    day0 = (now + off) // 86400 * 86400 - off          # 오늘 한국 시간 0시
    SENS = [("temperature", "`temperature`"), ("humidity", "`humidity`"), ("co2", "`co2`")]
    WAT = [(c, f"`{c}`") for c in ("water_level_m", "conductivity_ms_cm", "water_temp_degc", "power_vin_v")]
    RAD = [(k, m.RADON_SQL[k]) for k in ("radon", "radon_temp", "radon_hum")]
    cases = []
    for st in (300, 600, 3600, 7200, 86400, 2 * 86400, 7 * 86400):
        g0 = day0 - 25 * 86400                        # 25일 전 0시부터 지금까지(오늘 진행 중인 칸 포함)
        for src, items, sids in (("sensor", SENS, [1, 4, 6]), ("water", WAT, [m.WATER_SENSOR_ID]), ("radon", RAD, [m.RADON_SENSOR_ID])):
            cases.append((f"{src} step={st}s 25일", src, items, sids, g0, now, g0, st))
    # 칸에 안 맞는 시작·끝(내보내기처럼 임의 시각), 격자는 자정 기준
    a = day0 - 20 * 86400 + 4321; e = now - 777
    for st in (600, 3600, 86400):
        g0 = (a + off) // st * st - off
        cases.append((f"sensor 임의 시각 step={st}s", "sensor", SENS, [1, 2, 3], a, e, g0, st))
        cases.append((f"radon 임의 시각 step={st}s", "radon", RAD, [m.RADON_SENSOR_ID], a, e, g0, st))
    # 격자가 5분에도 안 맞는 경우(원본으로 읽혀야 함)
    cases.append(("격자 안 맞음(from+7초)", "sensor", SENS, [1], day0 - 10 * 86400 + 7, now, day0 - 10 * 86400 + 7, 3600))
    for name, src, items, sids, a, e, g0, st in cases:
        r, ag = both(src, items, sids, a, e, g0, st); good_, d = close(r, ag); ok(name, good_ and len(r) > 0, d)

    # 실제로 집계 테이블을 읽었는지: 일반 로그에서 cave_agg_ 조회 확인
    s.sql("SET GLOBAL general_log=ON"); m._cache.clear(); m.bucket_sums("sensor", SENS, [1], day0 - 25 * 86400, now, day0 - 25 * 86400, 86400); s.sql("SET GLOBAL general_log=OFF")
    log = (W / "general.log").read_text(errors="replace")
    ok("집계 테이블 사용", "cave_agg_1d" in log, "1일 간격 25일 조회가 cave_agg_1d 를 읽음")

    # /history 전체 경로: 포인트 모양과 90일 넘는 기간, 점 수 상한
    m._cache.clear(); m.AGG_ENABLED = True
    r = m.get_history("S1", "co2", (day0 - 25 * 86400) * 1000, now * 1000, 86400000); ok("get_history 1일 간격", len(r["points"]) >= 25 and all({"t", "v"} == set(p) for p in r["points"]), f"{len(r['points'])}점")
    r = m.get_history("S1", "co2", (day0 - 500 * 86400) * 1000, now * 1000, 7 * 86400000); ok("get_history 500일 범위(앞쪽은 데이터 없음)", len(r["points"]) >= 3, f"{len(r['points'])}점")
    try: m.get_history("S1", "co2", (day0 - 3000 * 86400) * 1000, now * 1000, 86400000); ok("점 수 상한", False)
    except HTTPException as ex: ok("점 수 상한(2000점 넘으면 400)", ex.status_code == 400, ex.detail)
    # 집계가 비어 있고 구간이 길면 원본 대량 조회 대신 503
    s.sql("TRUNCATE monitoring_db.cave_agg_state"); m._cache.clear(); m.RAW_SEGMENT_MAX_S = 5 * 86400
    try: m.get_history("S1", "co2", (day0 - 25 * 86400) * 1000, now * 1000, 86400000); ok("집계 없음 + 긴 구간 → 503", False)
    except HTTPException as ex: ok("집계 없음 + 긴 구간 → 503", ex.status_code == 503, ex.detail)
    m.RAW_SEGMENT_MAX_S = 90 * 86400; m._cache.clear()
    r = m.get_history("S1", "co2", (day0 - 25 * 86400) * 1000, now * 1000, 86400000); ok("집계 없음 + 90일 이내 → 원본으로 읽음", len(r["points"]) >= 25, f"{len(r['points'])}점")
    # 내보내기(5분·1시간·1일) 집계 사용 = 원본만과 같은지
    s.sql("SET GLOBAL general_log=OFF"); T.agg_done(); m._cache.clear()
    sids, si, wi, ri = m.export_parse((day0 - 20 * 86400) * 1000, now * 1000, "1,4,6", "temp,hum,co2,level,ec,radon,rtemp", 3600000)
    def rows(): return [list(map(list, x)) for x in m.export_rows((day0 - 20 * 86400 + 99) * 1000, (now - 5) * 1000, sids, si, wi, 3600000, ri)]
    m.AGG_ENABLED = False; r1 = rows(); m._cache.clear(); m.AGG_ENABLED = True; r2 = rows()
    def flat(x): return [(tuple(map(str, row[:2])), tuple(None if v is None else round(v, 3) for v in row[2:])) for w in x for grp in w for row in grp]
    ok("내보내기 1시간 평균 = 원본만과 동일", flat(r1) == flat(r2) and len(flat(r1)) > 1000, f"{len(flat(r1))}행")
    try: m.export_parse((day0 - 700 * 86400) * 1000, now * 1000, "1", "temp", 3600000); ok("내보내기 90일 넘는 기간 허용", True)
    except HTTPException as ex: ok("내보내기 90일 넘는 기간 허용", False, ex.detail)

    # 달력 1개월(내보내기): 통째로 들어간 11월은 cave_agg_1mo, 앞뒤 걸친 달은 일부 구간으로 읽어 합침
    def both_m(source, items, sids, a, e):
        m._cache.clear(); m.AGG_ENABLED = False; raw = m.month_sums(source, items, sids, a, e)
        m._cache.clear(); m.AGG_ENABLED = True; agg = m.month_sums(source, items, sids, a, e)
        return raw, agg
    import datetime as _d
    kst = _d.timezone(_d.timedelta(seconds=off))
    nov1 = int(_d.datetime(now_y(kst), 11, 1, tzinfo=kst).timestamp()); dec1 = int(_d.datetime(now_y(kst), 12, 1, tzinfo=kst).timestamp())
    for name, a, e in (("11월 한 달 통째", nov1, dec1), ("10월 말~지금(앞뒤 걸침)", nov1 - 3 * 86400 - 555, now), ("11월 중순~12월 중순", nov1 + 14 * 86400 + 3600, dec1 + 14 * 86400)):
        for src, items, sids in (("sensor", SENS, [1, 4, 6]), ("water", WAT, [m.WATER_SENSOR_ID]), ("radon", RAD, [m.RADON_SENSOR_ID])):
            r, ag = both_m(src, items, sids, a, e); g_, d = close(r, ag); ok(f"월별 {src} {name}", g_ and len(r) > 0, d)
    m.AGG_ENABLED = True; m._cache.clear(); s.sql("SET GLOBAL general_log=ON"); m.month_sums("sensor", SENS, [1], nov1, dec1); s.sql("SET GLOBAL general_log=OFF")
    ok("월별 집계 테이블 사용", "cave_agg_1mo" in (W / "general.log").read_text(errors="replace"))
    m._cache.clear(); sidsx, si2, wi2, ri2 = m.export_parse((nov1 - 3 * 86400) * 1000, now * 1000, "1,4,6", "temp,hum,co2,level,ec,radon", m.MONTH_STEP_MS)
    def mrows(): return [list(map(list, x)) for x in m.export_rows((nov1 - 3 * 86400 + 5) * 1000, (now - 5) * 1000, sidsx, si2, wi2, m.MONTH_STEP_MS, ri2)]
    m.AGG_ENABLED = False; q1 = mrows(); m._cache.clear(); m.AGG_ENABLED = True; q2 = mrows()
    ok("내보내기 1개월 평균 = 원본만과 동일", flat(q1) == flat(q2) and len(flat(q1)) >= 10, f"{len(flat(q1))}행, 첫 시각 {flat(q1)[0][0]}")
    print("월 시작 시각들:", sorted({str(x[0]) for w in q2 for grp in w for x in grp})[:5], m.export_step_label(m.MONTH_STEP_MS))
    s.stop()


if __name__ == "__main__":
    (W / "backend").mkdir(); (W / "js").mkdir(); (W / "assets").mkdir()
    for f in ("main.py", "agg.py"): shutil.copy(HERE / f, W / "backend")
    try: run()
    finally:
        subprocess.run(["pkill", "-9", "-f", f"mariadbd.*{W}/s"]); time.sleep(1); shutil.rmtree(W, ignore_errors=True)
    print("전체 결과:", "모두 통과" if good else "실패 있음"); sys.exit(0 if good else 1)
