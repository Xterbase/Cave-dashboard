#!/usr/bin/env bash
# 사용법: ~/cave/cctv_stop.sh   → CCTV 변환 종료
screen -S cave_cctv -X quit 2>/dev/null && echo "cave_cctv 종료"
true
