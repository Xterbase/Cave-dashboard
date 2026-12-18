#!/usr/bin/env python3
"""
agg.py 시험. 맥 안의 임시 MariaDB 10.6 만 사용하고 학교 DB 에는 접속하지 않습니다(.env 없는 임시 폴더에 코드를 복사해 실행).
  .venv/bin/python test_agg.py           시험 1~5
  .venv/bin/python test_agg.py --full    시험 6: 약 3,500만 행 전체 적재 (수십 분)
"""
import datetime as dt, os, random, re, shutil, signal, statistics, subprocess, sys, tempfile, threading, time
from pathlib import Path
import pymysql

B = Path("/opt/homebrew/opt/mariadb@10.6"); HERE = Path(__file__).resolve().parent; PORT = 33999
W = Path(tempfile.mkdtemp(prefix="aggtest", dir="/tmp"))
random.seed(1)


class Server:
    def __init__(self, d):
        self.d = Path(d)
        subprocess.run([B/"bin/mysql_install_db", "--no-defaults", f"--basedir={B}", f"--datadir={self.d}", "--auth-root-authentication-method=normal"], check=True, capture_output=True)
        self.start()

    def start(self):
        # 버퍼 풀 128MB = 학교 서버와 같은 값
        self.p = subprocess.Popen([B/"bin/mariadbd", "--no-defaults", f"--basedir={B}", f"--datadir={self.d}", f"--port={PORT}", "--bind-address=127.0.0.1", f"--socket={W}/s",
                                   "--innodb-buffer-pool-size=128M", "--skip-name-resolve", f"--general-log-file={W}/general.log", "--default-time-zone=+09:00"], stdout=subprocess.DEVNULL, stderr=open(W/"err.log", "a"))
        for _ in range(120):
            try:
                pymysql.connect(unix_socket=f"{W}/s", user="root").close(); return
            except pymysql.MySQLError:
                time.sleep(.5)
        raise RuntimeError("server start failed")

    def sql(self, *qs):
        c = pymysql.connect(host="127.0.0.1", port=PORT, user="root", autocommit=True)
        with c.cursor() as cur:
            for q in qs:
                cur.execute(q); r = cur.fetchall()
        c.close()
        return r

    def stop(self, sig=signal.SIGTERM):
        self.p.send_signal(sig); self.p.wait()


def setup(s, days, first=None):
    """원본과 같은 구조의 가상 데이터. 지금 시각까지 days 일치."""
    n = int(days * 5760); t0 = f"NOW() - INTERVAL {n * 15} SECOND"
    s.sql("CREATE DATABASE sensor_db", "CREATE DATABASE monitoring_db", "SET GLOBAL innodb_flush_log_at_trx_commit=2",
          "CREATE TABLE sensor_db.sensor_data(id INT AUTO_INCREMENT PRIMARY KEY,branch_id INT UNSIGNED NOT NULL,sensor_id INT UNSIGNED NOT NULL,co2 INT UNSIGNED NOT NULL,temperature FLOAT NOT NULL,humidity FLOAT NOT NULL,`timestamp` DATETIME)",
          "CREATE TABLE sensor_db.radon_data(id INT AUTO_INCREMENT PRIMARY KEY,branch_id INT UNSIGNED NOT NULL,sensor_id INT UNSIGNED NOT NULL,radon INT UNSIGNED NOT NULL,temperature FLOAT,humidity TINYINT,measured_dt DATETIME,KEY k(branch_id,sensor_id,measured_dt))",
          "CREATE TABLE monitoring_db.water_sensor(branch_id INT UNSIGNED NOT NULL,`timestamp` DATETIME PRIMARY KEY,power_vin_v DECIMAL(12,5),water_level_m DECIMAL(12,5),water_temp_degc DECIMAL(10,3),conductivity_ms_cm DECIMAL(10,6))")
    for lo in range(0, n, 500_000):
        hi = min(n, lo + 500_000) - 1
        s.sql("USE sensor_db", f"INSERT INTO sensor_data(branch_id,sensor_id,co2,temperature,humidity,`timestamp`) SELECT 1,s.seq,400+RAND()*3000,12+RAND()*5,80+RAND()*20,{t0}+INTERVAL t.seq*15 SECOND FROM seq_{lo}_to_{hi} t JOIN seq_1_to_9 s WHERE MOD(t.seq,40000)>2000 AND RAND()>0.01")
    s.sql("ALTER TABLE sensor_db.sensor_data ADD KEY idx_branch_id(branch_id), ADD KEY idx_timestamp(`timestamp`), ADD KEY idx_branch_sensor_time(branch_id,sensor_id,`timestamp`)")
    s.sql("USE sensor_db",
          f"INSERT INTO radon_data(branch_id,sensor_id,radon,temperature,humidity,measured_dt) SELECT 1,1,IF(RAND()<0.02,303104,RAND()*9000),IF(RAND()<0.02,-5.8e17,13+RAND()),IF(RAND()<0.02,-5,90),{t0}+INTERVAL seq MINUTE FROM seq_0_to_{n // 4}",
          f"INSERT INTO monitoring_db.water_sensor SELECT 1,FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP({t0})/300)*300)+INTERVAL seq*5 MINUTE,12+RAND(),RAND(),13+RAND(),IF(RAND()<0.05,NULL,RAND()) FROM seq_0_to_{n // 20}",
          "CREATE USER cave_t@'127.0.0.1' IDENTIFIED BY 'x'", "GRANT SELECT,SHOW VIEW ON sensor_db.* TO cave_t@'127.0.0.1'",
          "GRANT SELECT,INSERT,UPDATE,CREATE,REFERENCES,INDEX,ALTER,CREATE TEMPORARY TABLES,LOCK TABLES,EXECUTE,CREATE VIEW,SHOW VIEW,CREATE ROUTINE,ALTER ROUTINE,EVENT,TRIGGER ON monitoring_db.* TO cave_t@'127.0.0.1'",
          "ANALYZE TABLE sensor_db.sensor_data, sensor_db.radon_data")
    ddl = re.sub(r"^--.*$", "", (HERE.parent/"집계테이블_DDL_초안.sql").read_text(), flags=re.M)
    c = pymysql.connect(host="127.0.0.1", port=PORT, user="cave_t", password="x", charset="utf8mb4", autocommit=True)
    with c.cursor() as cur:
        for q in filter(str.strip, ddl.split(";")): cur.execute(q)
    c.close()


def reset(s): s.sql(*[f"TRUNCATE monitoring_db.cave_agg_{t}" for t in ("5m", "1h", "1d", "1mo", "state")])


ENV = {"PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1", "DB_HOST": "127.0.0.1", "DB_PORT": str(PORT), "DB_USER": "cave_t", "DB_PASSWORD": "x", "SENSOR_DB_NAME": "sensor_db", "WATER_DB_NAME": "monitoring_db"}
def agg(*a): return subprocess.Popen([sys.executable, W/"backend/agg.py", *a], env=ENV, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
def agg_done(*a):
    p = agg(*a); out = p.communicate()[0]; return p.returncode, out.strip().replace("\n", " | ")


# 대조용 정답: agg.py 와 따로 쓴 SQL 로 원본을 직접 집계
RB = "sensor_id=1 AND radon<100000 AND TIME(measured_dt)>'00:20:00'"
CHK = [("sensor", m, "sensor_id", m, "timestamp", "sensor_db.sensor_data", "1") for m in ("temperature", "humidity", "co2")] \
    + [("water", m, "4", m, "timestamp", "monitoring_db.water_sensor", "1") for m in ("power_vin_v", "water_level_m", "water_temp_degc", "conductivity_ms_cm")] \
    + [("radon", "radon", "6", "radon", "measured_dt", "sensor_db.radon_data", RB), ("radon", "radon_temp", "6", "temperature", "measured_dt", "sensor_db.radon_data", RB + " AND temperature BETWEEN -40 AND 60"),
       ("radon", "radon_hum", "6", "humidity", "measured_dt", "sensor_db.radon_data", RB + " AND humidity BETWEEN 0 AND 100")]
BK = {"5m": "FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP({0})/300)*300)", "1h": "DATE_FORMAT({0},'%Y-%m-%d %H:00:00')", "1d": "DATE({0})", "1mo": "DATE_FORMAT({0},'%Y-%m-01')"}


def compare(s):
    """적재가 끝났다고 적힌 곳까지 모든 단계·항목을 원본과 대조. (대조한 구간 수, 불일치 수, 최대 상대 오차)"""
    done = {r[0]: r[1] for r in s.sql("SELECT source,done_through FROM monitoring_db.cave_agg_state WHERE tier='5m'")}
    tot = bad = 0; err = 0.0
    for src, m, sid, col, tc, tb, w in CHK:
        for tier, b in BK.items():
            a = f"monitoring_db.cave_agg_{tier}"
            if src not in done:
                bad += s.sql(f"SELECT COUNT(*) FROM {a} WHERE branch_id=1 AND metric='{m}'")[0][0]; continue
            r = s.sql(f"SELECT COUNT(*),SUM(a.n IS NULL OR a.n<>r.n OR a.min_v<>r.mi OR a.max_v<>r.ma),MAX(ABS(a.avg_v-r.v)/GREATEST(ABS(r.v),1e-9)),(SELECT COUNT(*) FROM {a} WHERE branch_id=1 AND metric='{m}' AND n>0) "
                      f"FROM (SELECT {sid} sid,CAST({b.format('`'+tc+'`')} AS DATETIME) b,COUNT({col}) n,AVG({col}+0e0) v,MIN({col})+0e0 mi,MAX({col})+0e0 ma FROM {tb} WHERE branch_id=1 AND {w} AND {col} IS NOT NULL AND `{tc}`<'{done[src]}' GROUP BY sid,b) r "
                      f"LEFT JOIN {a} a ON a.branch_id=1 AND a.metric='{m}' AND a.sensor_id=r.sid AND a.bucket=r.b")[0]
            tot += r[0]; bad += int(r[1] or 0) + abs(r[3] - r[0]); err = max(err, r[2] or 0)
    return tot, bad, err


def ok(name, cond, detail): print(f"{'통과' if cond else '실패'} | {name} | {detail}", flush=True); return cond
def same(r): return r[1] == 0 and r[2] < 1e-9
RAW = "CHECKSUM TABLE sensor_db.sensor_data, sensor_db.radon_data, monitoring_db.water_sensor"


def writer(stop, lat, errs):
    """센서 9개가 값을 넣는 상황(실제 15초 간격보다 훨씬 자주, 0.05초 간격). 저장에 걸린 시간을 잽니다."""
    c = pymysql.connect(host="127.0.0.1", port=PORT, user="root", autocommit=True)
    with c.cursor() as cur:
        cur.execute("SET SESSION innodb_lock_wait_timeout=2")
        while not stop.is_set():
            t = time.monotonic()
            try: cur.execute("INSERT INTO sensor_db.sensor_data(branch_id,sensor_id,co2,temperature,humidity,`timestamp`) VALUES " + ",".join(f"(1,{i},500,13,90,NOW())" for i in range(1, 10)))
            except pymysql.MySQLError as e: errs.append(e.args[0])
            lat.append((time.monotonic() - t) * 1000); time.sleep(.05)
    c.close()


def with_writer(fn):
    stop, lat, errs = threading.Event(), [], []
    th = threading.Thread(target=writer, args=(stop, lat, errs)); th.start()
    try: r = fn()
    finally: stop.set(); th.join()
    lat.sort()
    return r, f"저장 {len(lat)}회, 중앙값 {statistics.median(lat):.1f}ms, 99% {lat[int(len(lat)*.99)]:.1f}ms, 최대 {lat[-1]:.1f}ms, 실패 {len(errs)}", errs, lat


def quick():
    s = Server(W/"d"); setup(s, 30); good = True
    print("원본 행:", s.sql("SELECT (SELECT COUNT(*) FROM sensor_db.sensor_data),(SELECT COUNT(*) FROM sensor_db.radon_data),(SELECT COUNT(*) FROM monitoring_db.water_sensor)")[0], flush=True)
    # 1. 강제 종료
    kills = mid = checked = 0
    for _ in range(12):
        p = agg(); time.sleep(random.uniform(.6, 2.0))
        if p.poll() is None: p.kill(); kills += 1
        p.wait(); time.sleep(.3); r = compare(s); mid += r[1]; checked += r[0]
    rc, out = agg_done(); r = compare(s)
    good &= ok("1 강제 종료", kills >= 5 and mid == 0 and rc == 0 and same(r), f"강제 종료 {kills}회, 종료 직후 대조 {checked}구간 중 불일치 {mid}, 완료 후 {r}")
    # 2. 원본 보호
    before = s.sql(RAW); reset(s); s.sql("SET GLOBAL general_log=ON"); rc, out = agg_done(); s.sql("SET GLOBAL general_log=OFF")
    w = re.findall(r"Query\t(?!SELECT|SET|SHOW|COMMIT|ROLLBACK)(\w+(?: INTO)?) (\S+)", (W/"general.log").read_text(errors="replace"))
    tg = {}
    for v, t in w: tg[f"{v} {t}"] = tg.get(f"{v} {t}", 0) + 1
    good &= ok("2a 원본 불변", before == s.sql(RAW) and rc == 0 and bool(tg) and all("cave_agg_" in k and k.startswith(("INSERT", "UPDATE")) for k in tg), f"원본 3개 체크섬 동일, 실제 실행된 쓰기 대상 {tg}")
    code = """
import agg
c = agg.connect(); cur = c.cursor(); n = 0
bad = ["UPDATE `monitoring_db`.`water_sensor` SET water_level_m = 0", "INSERT INTO `monitoring_db`.`water_sensor` (branch_id) VALUES (1)", "DELETE FROM `monitoring_db`.`cave_agg_5m`", "ALTER TABLE `monitoring_db`.`cave_agg_5m` ADD x INT",
       "UPDATE `sensor_db`.`sensor_data` SET co2 = 0", "UPDATE `monitoring_db`.`cave_agg_5m` SET n = 0; DROP TABLE x"]
for q in bad:
    try: agg.write(cur, q)
    except RuntimeError: n += 1
print(n, len(bad))"""
    o = subprocess.run([sys.executable, "-c", code], cwd=W/"backend", env=ENV, capture_output=True, text=True).stdout.split()
    good &= ok("2b 잘못된 쓰기 차단", o[-2:] == ["6", "6"] and before == s.sql(RAW), f"금지된 쓰기 {o[-1:]}개 중 {o[-2:-1]}개 차단")
    # 3. 실시간 저장과 동시 실행
    _, base, _, _ = with_writer(lambda: time.sleep(15)); reset(s)
    (rc, out), det, errs, lat = with_writer(agg_done); agg_done(); r = compare(s)
    good &= ok("3 동시 저장", not errs and rc == 0 and same(r) and lat[-1] < 1000, f"적재 없을 때: {base} / 적재 중: {det} / 대조 {r}")
    def naive():
        c = pymysql.connect(host="127.0.0.1", port=PORT, user="root"); cur = c.cursor()
        cur.execute("CREATE TEMPORARY TABLE monitoring_db.x AS SELECT 1 s, 1e0 v LIMIT 0"); cur.execute("INSERT INTO monitoring_db.x SELECT sensor_id, AVG(co2) FROM sensor_db.sensor_data WHERE branch_id=1 AND `timestamp`>=NOW()-INTERVAL 3 HOUR GROUP BY sensor_id"); time.sleep(5); c.rollback(); c.close()
    _, det, errs, _ = with_writer(naive); print("참고 | 3 잠금 설정을 안 바꾼 단순 방식(비교용) |", det, flush=True)
    # 4. 겹침
    reset(s); p = agg(); time.sleep(1.5); rc2, out2 = agg_done(); still = p.poll() is None; p.communicate(); r = compare(s)
    good &= ok("4 겹침 실행", still and rc2 == 0 and "이미 실행 중" in out2 and p.returncode == 0 and same(r), f"두 번째 실행: {out2} / 대조 {r}")
    # 5. 고장
    reset(s); p = agg(); time.sleep(2.5); s.stop(signal.SIGKILL); out = p.communicate()[0].strip(); rc = p.returncode; s.start(); mid = compare(s); rc2, _ = agg_done(); r = compare(s)
    good &= ok("5a DB 서버가 갑자기 꺼짐", rc == 1 and mid[1] == 0 and rc2 == 0 and same(r), f"중단 메시지: {out.splitlines()[-1]} / 재시작 직후 {mid} / 이어서 완료 {r}")
    reset(s); s.sql("RENAME TABLE sensor_db.radon_data TO sensor_db.radon_x"); rc, out = agg_done(); s.sql("RENAME TABLE sensor_db.radon_x TO sensor_db.radon_data"); rc2, _ = agg_done(); r = compare(s)
    good &= ok("5b 라돈 원본만 실패", rc == 1 and "sensor: 30" in out.replace("31", "30") and "water: 3" in out and "radon: 실패" in out and rc2 == 0 and same(r), f"{out} / 복구 후 {r}")
    s.sql("DELETE FROM sensor_db.sensor_data WHERE sensor_id=2 AND `timestamp` BETWEEN NOW()-INTERVAL 150 MINUTE AND NOW()-INTERVAL 60 MINUTE",
          "INSERT INTO sensor_db.sensor_data(branch_id,sensor_id,co2,temperature,humidity,`timestamp`) VALUES(1,3,9999,15,90,NOW()-INTERVAL 2 HOUR),(1,3,8888,15,90,NOW()-INTERVAL 5 DAY)")
    agg_done(); r3 = compare(s); agg_done("--lookback", "168"); r = compare(s)
    good &= ok("5c 늦게 온 값·사라진 값", r3[1] > 0 and same(r), f"10분 갱신 뒤 불일치 {r3[1]}(5일 전에 늦게 온 1건 때문), 7일 재계산 뒤 {r}")
    s.stop()
    # 5d. 디스크 부족: 작은 가상 디스크에 DB 를 올리고 가득 채움
    subprocess.run(["hdiutil", "create", "-quiet", "-size", "600m", "-fs", "HFS+", "-volname", "aggtest", W/"img.dmg"], check=True)
    mnt = W/"mnt"; mnt.mkdir(); subprocess.run(["hdiutil", "attach", "-quiet", "-nobrowse", "-mountpoint", mnt, W/"img.dmg"], check=True)
    try:
        s = Server(mnt/"d"); setup(s, 12); before = s.sql(RAW)
        free = shutil.disk_usage(mnt).free; (mnt/"ballast").write_bytes(b"x" * (free - 3_000_000))
        rc, out = agg_done(); time.sleep(2); died = s.p.poll() is not None; why = [l[:160] for l in (W/"err.log").read_text(errors="replace").splitlines() if "ERROR" in l][-4:]
        (mnt/"ballast").unlink()
        if died: s.start()
        mid = compare(s); rc2, _ = agg_done(); r = compare(s)
        good &= ok("5d 디스크 부족", rc == 1 and mid[1] == 0 and rc2 == 0 and same(r) and before == s.sql(RAW), f"{out} / DB 서버 {'꺼짐' if died else '유지'} {why} / 복구 직후 대조 {mid} / 이어서 완료 {r}, 원본 체크섬 동일")
        s.stop()
    finally:
        if s.p.poll() is None: s.stop(signal.SIGKILL)
        subprocess.run(["hdiutil", "detach", "-quiet", "-force", mnt])
    return good


def full():
    s = Server(W/"d"); t = time.time(); setup(s, 669); print(f"가상 데이터 준비 {time.time()-t:.0f}초", s.sql("SELECT (SELECT COUNT(*) FROM sensor_db.sensor_data),(SELECT COUNT(*) FROM sensor_db.radon_data),(SELECT COUNT(*) FROM monitoring_db.water_sensor)")[0], flush=True)
    t = time.time(); rc, out = agg_done("--to", (dt.date.today() - dt.timedelta(days=668)).isoformat()); print(f"첫 하루치 {time.time()-t:.1f}초 | {out}", flush=True)
    t = time.time(); rc, out = agg_done(); el = time.time() - t; print(f"전체 적재 {el/60:.1f}분 rc={rc} | {out}", flush=True)
    t = time.time(); rc2, out = agg_done(); print(f"10분 갱신 1회 {time.time()-t:.1f}초 | {out}", flush=True)
    t = time.time(); agg_done("--lookback", "168"); print(f"7일 재계산 {time.time()-t:.1f}초", flush=True)
    s.sql(*[f"ANALYZE TABLE monitoring_db.cave_agg_{k}" for k in ("5m", "1h", "1d", "1mo")])
    for k in ("5m", "1h", "1d", "1mo"):
        sz = os.path.getsize(W/f"d/monitoring_db/cave_agg_{k}.ibd") / 1048576
        print(f"cave_agg_{k}: {s.sql(f'SELECT COUNT(*) FROM monitoring_db.cave_agg_{k}')[0][0]}행, {sz:.1f}MB")
    r = compare(s); g = ok("6 실제 크기", rc == 0 and rc2 == 0 and same(r), f"대조 {r}")
    for name, q in (("전체 기간 1일 간격 CO2, 원본", "SELECT DATE(`timestamp`) b,AVG(co2) FROM sensor_db.sensor_data WHERE branch_id=1 AND sensor_id=1 GROUP BY b"),
                    ("전체 기간 1일 간격 CO2, 집계", "SELECT bucket,avg_v FROM monitoring_db.cave_agg_1d WHERE branch_id=1 AND metric='co2' AND sensor_id=1 AND n>0"),
                    ("1년 5분 간격 CO2, 원본", "SELECT FLOOR(UNIX_TIMESTAMP(`timestamp`)/300) b,AVG(co2) FROM sensor_db.sensor_data WHERE branch_id=1 AND sensor_id=1 AND `timestamp`>=NOW()-INTERVAL 600 DAY AND `timestamp`<NOW()-INTERVAL 235 DAY GROUP BY b"),
                    ("1년 5분 간격 CO2, 집계", "SELECT bucket,avg_v FROM monitoring_db.cave_agg_5m WHERE branch_id=1 AND metric='co2' AND sensor_id=1 AND n>0 AND bucket>=NOW()-INTERVAL 600 DAY AND bucket<NOW()-INTERVAL 235 DAY")):
        t = time.time(); n = len(s.sql(q)); print(f"조회 | {name}: {n}점 {time.time()-t:.3f}초", flush=True)
    s.stop(); return g


if __name__ == "__main__":
    (W/"backend").mkdir(); (W/"js").mkdir(); (W/"assets").mkdir()
    for f in ("main.py", "agg.py"): shutil.copy(HERE/f, W/"backend")      # .env 는 복사하지 않음
    g = False
    try: g = full() if "--full" in sys.argv else quick()
    finally:
        subprocess.run(["pkill", "-9", "-f", f"mariadbd.*{W}/s"]); time.sleep(1); shutil.rmtree(W, ignore_errors=True)
    print("전체 결과:", "모두 통과" if g else "실패 있음"); sys.exit(0 if g else 1)
