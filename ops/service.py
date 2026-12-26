#!/usr/bin/python3
"""Запуск, проверка и смена релиза без полномочий root."""
import fcntl
import json
import os
import re
import shutil
import signal
import ssl
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPSHandler, ProxyHandler, build_opener

RELEASE = Path(__file__).resolve().parents[1]
BASE = (Path.home() / ".local/share/otschet").resolve()
CURRENT = BASE / "current"
DATA = BASE / "data"
TLS = BASE / "tls"
SETTINGS = BASE / "billing.env"
PID = BASE / "server.pid"
UNIT = Path.home() / ".config/systemd/user/otschet.service"
DEMO_URL = "http://127.0.0.1:8765/readings"
PORT = 8443
sys.path.insert(0, str(RELEASE / "ops"))
import certificates


def run_systemctl(*args, **kwargs):
    return subprocess.run(["systemctl", "--user", *args], stdin=subprocess.DEVNULL,
                          timeout=55, **kwargs)


def configure_runner():
    """В минимальном сеансе SSH пользовательская шина systemd бывает недоступна."""
    if UNIT.exists():
        if UNIT.read_bytes() != (RELEASE / "ops/otschet.service").read_bytes():
            raise RuntimeError(f"Файл {UNIT} уже занят. Проверьте его вручную.")
        return False
    if not shutil.which("systemctl") or run_systemctl("show-environment", stdout=subprocess.DEVNULL,
                                                       stderr=subprocess.DEVNULL).returncode:
        print("Пользовательская служба systemd недоступна. Запустим отдельный процесс.")
        return False
    UNIT.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(RELEASE / "ops/otschet.service", UNIT)
    try:
        run_systemctl("daemon-reload", check=True)
        run_systemctl("enable", UNIT.name, check=True)
    except BaseException:
        UNIT.unlink()
        raise
    return True


def billing_env():
    if not SETTINGS.exists():
        return {}
    result = {}
    for line in SETTINGS.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep or key not in {"BILLING_WEBHOOK_URL", "BILLING_API_KEY"}:
            raise RuntimeError("Проверьте файл billing.env.")
        result[key] = value.strip()
    return result


def serve():
    if running():
        raise RuntimeError("Сервер уже запущен.")
    backend = CURRENT.resolve(strict=True) / "backend"
    python = backend / ".venv/bin/python"
    os.chdir(backend)
    env = {
        "HOME": str(BASE), "PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8",
        "DATA_DIR": str(DATA), "UPLOAD_DIR": str(DATA / "uploads"),
        "FRONTEND_DIST_DIR": str(backend.parent / "frontend/dist"),
        "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1",
        "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1", **billing_env(),
    }
    PID.write_text(str(os.getpid()), encoding="ascii")
    os.execve(python, [str(python), "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0",
                      "--port", str(PORT), "--no-proxy-headers", "--no-access-log",
                      "--loop", "asyncio", "--timeout-graceful-shutdown", "26",
                      "--ssl-certfile", str(TLS / "server.crt"),
                      "--ssl-keyfile", str(TLS / "server.key")], env)


def running():
    """Устаревший PID не даёт права завершить чужой процесс."""
    try:
        pid = int(PID.read_text(encoding="ascii"))
        proc = Path("/proc") / str(pid)
        backend = CURRENT.resolve(strict=True) / "backend"
        command = (proc / "cmdline").read_bytes().split(b"\0")
        expected = [os.fsencode(backend / ".venv/bin/python"), b"-m", b"uvicorn", b"app.main:app"]
        if proc.stat().st_uid == os.getuid() and (proc / "cwd").resolve(strict=True) == backend:
            if command[:4] == expected:
                return pid
    except (OSError, ValueError):
        return None


def verify():
    context = ssl.create_default_context(cafile=str(TLS / "ca.crt"))
    client = build_opener(ProxyHandler({}), HTTPSHandler(context=context))

    def get(path):
        with client.open(f"https://127.0.0.1:{PORT}{path}", timeout=3) as response:
            return response.read()

    if json.loads(get("/api/health")) != {"status": "ok"}:
        raise RuntimeError("Сервер не подтвердил готовность базы.")
    try:
        get("/api/auth/me")
    except HTTPError as error:
        if error.code != 401:
            raise
    else:
        raise RuntimeError("Сервер не потребовал авторизацию.")
    index = get("/")
    if index != (CURRENT / "frontend/dist/index.html").read_bytes() or get("/history") != index:
        raise RuntimeError("Стартовая страница или переход к истории не работает.")
    assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', index.decode("utf-8"))
    if not any(path.endswith(".js") for path in assets) or not any(path.endswith(".css") for path in assets):
        raise RuntimeError("В сборке не найден скрипт или таблица стилей.")
    for asset in ["/mark.svg", "/manifest.webmanifest", "/quarter.svg", *assets]:
        content = get(asset)
        if not content or content != (CURRENT / "frontend/dist" / asset[1:]).read_bytes():
            raise RuntimeError(f"Не найден ресурс {asset}.")
    if not running():
        raise RuntimeError("Ответил другой процесс. Проверьте, свободен ли порт 8443.")


def start():
    if not running():
        if UNIT.exists():
            run_systemctl("reset-failed", UNIT.name, capture_output=True)
            run_systemctl("start", UNIT.name, check=True)
        else:
            with (BASE / "logs/server.log").open("ab") as log:
                subprocess.Popen(["/usr/bin/python3", "-I", CURRENT / "ops/service.py", "serve"],
                                 start_new_session=True, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        if running():
            try:
                verify()
                print("Работают HTTPS, API, авторизация и статические файлы.")
                return
            except HTTPError:
                raise
            except (URLError, TimeoutError):
                pass
        time.sleep(.5)
    raise RuntimeError("Сервер не запустился. Проверьте журнал и порт 8443.")


def stop():
    if UNIT.exists():
        run_systemctl("stop", UNIT.name, check=True)
    elif pid := running():
        try:
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            return
        try:
            if running() == pid:
                signal.pidfd_send_signal(fd, signal.SIGTERM)
        finally:
            os.close(fd)
    for _ in range(80):
        if not running():
            PID.unlink(missing_ok=True)
            return
        time.sleep(.5)
    raise RuntimeError("Старый процесс работает. Данные не переключены.")


def select_release(target):
    if target is None:
        CURRENT.unlink(missing_ok=True)
        return
    if target.parent != BASE / "releases" or not target.is_dir():
        raise RuntimeError("Релиз находится вне каталога приложения.")
    with tempfile.TemporaryDirectory(dir=BASE) as folder:
        link = Path(folder) / "candidate"
        link.symlink_to(target, target_is_directory=True)
        link.replace(CURRENT)


def backup(folder, existing):
    # Сервис остановлен. Вместе с БД копируем SQLite WAL, снимки, ключи и сертификат.
    for path in (DATA, TLS):
        if path.exists():
            shutil.copytree(path, folder / path.name)
    if existing is not None:
        (folder / "release").write_text(existing.name + "\n", encoding="ascii")


def restore(folder, existing):
    # Сохраняем состояние неудачной попытки, даже если успели появиться новые записи.
    for path in (DATA, TLS):
        if path.exists():
            path.rename(folder / ("failed-" + path.name))
        copy = folder / path.name
        if copy.exists():
            copy.rename(path)
    select_release(existing)


def activate():
    previous = CURRENT.resolve(strict=True) if CURRENT.is_symlink() else None
    if previous is not None and previous.parent != BASE / "releases":
        raise RuntimeError("Ссылка current ведёт за пределы каталога релизов.")
    if CURRENT.exists() and previous is None:
        raise RuntimeError("Путь current занят обычным каталогом.")
    control = BASE / "ctl"
    if os.path.lexists(control) and (not control.is_symlink() or os.readlink(control) != "current/ops/service.py"):
        raise RuntimeError("Путь ctl занят другим файлом.")
    ips = certificates.addresses()
    backups = BASE / "backups"
    backups.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix=RELEASE.name + "-", dir=backups))
    was_running = bool(running())
    saved = False
    unit_created = False
    if previous:
        stop()
    try:
        backup(folder, previous)
        saved = True
        if previous:
            print("Копия данных и имя предыдущего релиза", folder)
        certificates.prepare(TLS, ips)
        unit_created = configure_runner()
        select_release(RELEASE)
        if not control.is_symlink():
            control.symlink_to("current/ops/service.py")
        start()
        (RELEASE / ".activated").touch()
    except BaseException:
        print("Возвращаем предыдущий релиз.", file=sys.stderr)
        if saved:
            if CURRENT.resolve() == RELEASE:
                stop()
            restore(folder, previous)
        if unit_created and previous is None:
            run_systemctl("disable", UNIT.name)
            UNIT.unlink()
            run_systemctl("daemon-reload")
        if previous is None:
            control.unlink(missing_ok=True)
        if previous and was_running:
            start()
        raise
    print(f"Откройте https://localhost:{PORT}")
    for ip in ips:
        if not ip.startswith("127."):
            print(f"В локальной сети https://{ip}:{PORT}")
    print("Сертификат для телефона", TLS / "ca.crt")
    if (DATA / ".admin_password").is_file():
        print("Логин admin. Пароль для первого входа хранится в", DATA / ".admin_password")
    print("Управление сервером", BASE / "ctl")


def set_billing(mode):
    if mode not in ("off", DEMO_URL):
        raise RuntimeError(f"Ожидается off или {DEMO_URL}. Для других адресов используйте billing.env.")
    old = SETTINGS.read_bytes() if SETTINGS.is_file() else b""
    if old and billing_env() not in ({}, {"BILLING_WEBHOOK_URL": DEMO_URL}):
        raise RuntimeError("Файл billing.env уже настроен вручную. Сохраните текущие настройки.")
    stop()
    try:
        SETTINGS.write_text("" if mode == "off" else f"BILLING_WEBHOOK_URL={mode}\n", encoding="utf-8")
        start()
    except BaseException:
        stop()
        SETTINGS.write_bytes(old)
        start()
        raise


def main(args):
    os.umask(0o077)
    if not os.getuid() or RELEASE.parent != BASE / "releases":
        raise RuntimeError("Запустите установщик или команду ctl от пользователя, установившего приложение.")
    internal = Path(sys.argv[0]).name == "service.py"
    if internal and args == ["serve"]:
        return serve()
    if internal and args == ["activate"]:
        return activate()
    with (BASE / "install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args == ["status"]:
            verify()
            print("Сервер работает. Ревизия", (CURRENT / "REVISION").read_text().strip())
        elif args == ["stop"]:
            stop()
        elif args in (["restart"], ["start"]):
            if args == ["restart"]:
                stop()
            start()
        elif len(args) == 2 and args[0] == "billing":
            set_billing(args[1])
        else:
            raise RuntimeError(f"Укажите команду ctl start, stop, restart, status, billing off или billing {DEMO_URL}.")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except BlockingIOError:
        sys.exit("Уже идёт установка или перезапуск.")
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(f"Ошибка запуска. {error}")
