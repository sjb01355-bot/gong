import os
import socket
import threading
import time

from waitress import serve

import db
from app import create_app

app = create_app()
PORT = int(os.environ.get("DAEJANG_PORT", "8000"))
HOST = os.environ.get("DAEJANG_HOST", "0.0.0.0")


def keep_backups():
    while True:
        try:
            db.backup(app.config["DB"], app.config["DATA"] / "backups")
        except Exception as e:
            print("백업 실패:", e)
        time.sleep(3600)


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


if __name__ == "__main__":
    threading.Thread(target=keep_backups, daemon=True).start()
    print("\n문서대장 서버가 켜졌습니다. 이 창을 닫으면 서버도 꺼집니다.")
    print(f"  이 PC에서   : http://localhost:{PORT}")
    if HOST == "0.0.0.0" and lan_ip():
        print(f"  다른 PC에서 : http://{lan_ip()}:{PORT}")
    print(flush=True)
    serve(app, host=HOST, port=PORT, threads=8)
