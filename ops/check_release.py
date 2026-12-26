"""INS-03. Сквозной тест переключения релизов. Требует готовых .venv и dist."""
import os
import shutil
import ssl
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

SOURCE = Path(__file__).resolve().parents[1]
MOUNT = Path("/verifier")


def isolate():
    from generate_sandbox import sandbox

    args = sandbox()
    config = "/etc/ssl/openssl.cnf"
    if Path(config).exists():
        args += ["--ro-bind", config, config]
    for name in ("backend/.venv", "backend/app", "frontend/dist", "examples/water-100.jpg",
                 "ops/check_release.py", "ops/service.py", "ops/certificates.py", "ops/otschet.service"):
        src = SOURCE / name
        if not src.exists():
            sys.exit(f"Проверка релиза требует сборку с {src}.")
        args += ["--ro-bind", str(src), str(MOUNT / name)]
    args += ["--chdir", str(MOUNT), "--", "/verifier/backend/.venv/bin/python",
             "-I", "-B", "/verifier/ops/check_release.py"]
    os.execvp(args[0], args)


def probe():
    import httpx

    assert Path.home() == Path("/tmp/home")
    base = Path.home() / ".local/share/otschet"
    data = base / "data"
    ctl = base / "ctl"
    for name in ("releases", "logs", "bin"):
        (base / name).mkdir(parents=True)

    def deploy(name, *, broken=False):
        release = base / "releases" / name
        for path in ("backend/app", "frontend/dist", "ops"):
            shutil.copytree(SOURCE / path, release / path)
        (release / "backend/.venv").symlink_to(SOURCE / "backend/.venv")
        (release / "REVISION").write_text(name, encoding="ascii")
        if broken:
            (release / "frontend/dist/mark.svg").write_bytes(b"")
        script = release / "ops/service.py"
        script.chmod(0o700)
        response = subprocess.run(["/usr/bin/python3", script, "activate"],
                                  capture_output=True, text=True, timeout=90)
        if broken:
            assert response.returncode != 0 and "/mark.svg" in response.stderr, response.stderr
        elif response.returncode:
            raise RuntimeError(response.stderr)
        print(f"Проверка релиза {name} пройдена.", flush=True)

    def run(*command):
        try:
            subprocess.run([ctl, *command], check=True, timeout=90)
        except subprocess.SubprocessError:
            log = base / "logs/server.log"
            if log.is_file():
                print(log.read_text(encoding="utf-8")[-1500:], file=sys.stderr)
            raise

    try:
        deploy("first")
        ca = base / "tls/ca.crt"
        secret = (data / ".secret_key").read_bytes()
        assert not (base / "tls/ca.key").exists()
        assert (data / ".admin_password").stat().st_mode & 0o077 == 0
        password = (data / ".admin_password").read_text(encoding="utf-8")
        context = ssl.create_default_context(cafile=str(ca))
        with httpx.Client(base_url="https://127.0.0.1:8443/api/", trust_env=False,
                          timeout=35, verify=context) as api:
            admin = api.post("auth/login", json={"username": "admin", "password": password})
            assert admin.raise_for_status().json()["role"] == "admin"
            meter = api.post("meters", json=dict(serial_number="0000012", location="Стенд", meter_type="water"))
            meter_id = meter.raise_for_status().json()["id"]
            sample = (SOURCE / "examples/water-100.jpg").read_bytes()
            response = api.post("recognitions", data={"meter_id": meter_id},
                                files={"file": ("sample.jpg", sample, "image/jpeg")})
            draft = response.raise_for_status().json()
            assert draft["ok"] and draft["recognized_value"] == 100
            response = api.post("readings", json=dict(
                request_id=str(uuid4()), meter_id=meter_id, previous_reading_id=None,
                recognition_id=draft["recognition_id"], final_value=101.125, reading_date="2026-01-01T12:00:00Z",
            ))
            reading = response.raise_for_status().json()
            photo = api.get(reading["image_url"].removeprefix("/api/")).raise_for_status().content
            assert photo and reading["billing_mode"] == "mock"
            print("Фото принято. Проверяем остановку с открытым соединением.", flush=True)
            run("billing", "http://127.0.0.1:8765/readings")
            api.headers["Connection"] = "close"
            assert api.get("readings").json()[0]["billing_mode"] == "external"
            run("billing", "off")
            deploy("second")
            deploy("broken", broken=True)
            assert (base / "current").resolve().name == "second"
            run("restart")
            run("status")
            assert (data / ".admin_password").read_text(encoding="utf-8") == password
            assert (data / ".secret_key").read_bytes() == secret
            assert api.get("readings").raise_for_status().json() == [reading]
            assert api.get(reading["image_url"].removeprefix("/api/")).raise_for_status().content == photo
    finally:
        if ctl.exists():
            run("stop")
    print("Сессия, исходное показание, правка и фото сохранились после обновления и отката.")


if __name__ == "__main__":
    if SOURCE == MOUNT and Path.home() == Path("/tmp/home"):
        probe()
    else:
        isolate()
