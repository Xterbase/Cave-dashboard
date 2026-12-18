-- 동굴 대시보드 집계 테이블 DDL 초안 (2026-12-16) : 아직 실행하지 않음
-- 대상: MariaDB 10.6, monitoring_db
-- 이 계정에는 DROP·DELETE 권한이 없어 만든 테이블을 지울 수 없습니다. 확인 후 한 번만 실행하세요.
-- 중간에 오류가 나면 파일 전체를 다시 돌리지 말고, 멈춘 문장부터 이어서 실행하세요.
-- IF NOT EXISTS 는 일부러 뺐습니다. 같은 이름이 이미 있으면 조용히 넘어가지 않고 오류로 멈춥니다.

-- 1) 5분 평균 (원본에서 계산)
CREATE TABLE monitoring_db.cave_agg_5m (
  branch_id INT UNSIGNED NOT NULL COMMENT '지점 번호(원본의 branch_id 와 같음, 현재 1)',
  metric    VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT '항목: temperature, humidity, co2, water_level_m, power_vin_v, water_temp_degc, conductivity_ms_cm, radon, radon_temp, radon_hum',
  sensor_id SMALLINT UNSIGNED NOT NULL COMMENT '대시보드 센서 번호(S1~S9). 수질=4, 라돈=6',
  bucket    DATETIME     NOT NULL COMMENT '구간 시작 시각(한국 시간)',
  n         INT UNSIGNED NOT NULL COMMENT '평균에 쓴 측정 건수. 0 = 무효 구간(행을 지울 수 없어 0으로 표시, 읽을 때 n > 0 만 사용)',
  avg_v     DOUBLE       NULL     COMMENT '평균 (무효 구간은 NULL)',
  min_v     DOUBLE       NULL     COMMENT '최솟값 (무효 구간은 NULL)',
  max_v     DOUBLE       NULL     COMMENT '최댓값 (무효 구간은 NULL)',
  PRIMARY KEY (branch_id, metric, sensor_id, bucket)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='동굴 대시보드 5분 평균';

-- 2) 1시간·1일·1개월 평균: 5분 테이블과 열·기본키가 같음 (각각 바로 앞 단계에서 계산)
CREATE TABLE monitoring_db.cave_agg_1h  LIKE monitoring_db.cave_agg_5m;
CREATE TABLE monitoring_db.cave_agg_1d  LIKE monitoring_db.cave_agg_5m;
CREATE TABLE monitoring_db.cave_agg_1mo LIKE monitoring_db.cave_agg_5m;
ALTER TABLE monitoring_db.cave_agg_1h  COMMENT='동굴 대시보드 1시간 평균';
ALTER TABLE monitoring_db.cave_agg_1d  COMMENT='동굴 대시보드 1일 평균';
ALTER TABLE monitoring_db.cave_agg_1mo COMMENT='동굴 대시보드 1개월 평균';

-- 3) 채우기 진행 위치: 원본별로 따로 기록해, 한 원본이 실패해도 나머지는 계속 진행
CREATE TABLE monitoring_db.cave_agg_state (
  branch_id    INT UNSIGNED NOT NULL COMMENT '지점 번호',
  source       VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'sensor, water, radon',
  tier         VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT '5m, 1h, 1d, 1mo',
  done_through DATETIME NOT NULL COMMENT '이 시각 전까지 집계 완료(한국 시간, 미포함)',
  PRIMARY KEY (branch_id, source, tier)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='동굴 대시보드 집계 진행 위치';
