#!/usr/bin/env bash
# 사용법: ~/cave/cctv_start.sh   → CCTV 변환(MediaMTX)을 screen 세션 cave_cctv 로 (재)시작
D="$(cd "$(dirname "$0")" && pwd)"
C="$D/cctv/mediamtx.yml"
if [ ! -f "$C" ]; then echo "cctv/mediamtx.yml 이 없습니다."; exit 1; fi
if grep -q 'READER_PASS' "$C"; then echo "읽기 계정 비밀번호가 아직 설정되지 않았습니다."; exit 1; fi
chmod 600 "$C"
screen -ls 2>/dev/null | grep -q '\.cave_cctv[[:space:]]' && screen -S cave_cctv -X quit && sleep 1
screen -dmS cave_cctv bash -c "'$D/bin/mediamtx' '$C' 2>&1 | tee -a '$D/cctv.log'"
sleep 2
screen -ls 2>/dev/null | grep -q '\.cave_cctv[[:space:]]' && echo "cave_cctv 시작" || { echo "시작 실패: tail -30 ~/cave/cctv.log 확인"; exit 1; }
