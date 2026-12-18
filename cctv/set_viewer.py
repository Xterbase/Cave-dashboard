#!/usr/bin/env python3
"""CCTV 공용 로그인 계정(viewer.json)을 만듭니다. 서버에서 사용자가 직접 실행하세요: python3 set_viewer.py
비밀번호와 해시는 화면에 표시하지 않으며, 파일은 이 스크립트와 같은 폴더에 권한 600 으로 저장됩니다."""
import getpass
import hashlib
import json
import os
import secrets
import sys
from pathlib import Path

ITER = 200000
out = Path(__file__).resolve().parent / "viewer.json"

user = input("CCTV 로그인 ID: ").strip()
if not user:
    sys.exit("ID 가 비어 있습니다.")
pw = getpass.getpass("비밀번호(8자 이상): ")
if len(pw) < 8:
    sys.exit("비밀번호는 8자 이상이어야 합니다.")
if getpass.getpass("비밀번호 다시 입력: ") != pw:
    sys.exit("두 비밀번호가 다릅니다.")

salt = secrets.token_bytes(16)
h = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt, ITER)
os.umask(0o077)
tmp = out.with_name(out.name + ".tmp")
tmp.write_text(json.dumps({"user": user, "salt": salt.hex(), "hash": h.hex(), "iter": ITER}), encoding="utf-8")
os.chmod(tmp, 0o600)
tmp.replace(out)
print(f"저장했습니다: {out} (권한 600). 백엔드를 다시 켤 필요는 없습니다.")
