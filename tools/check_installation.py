"""INS-01. Сверка последней установки и трёх модулей без вывода секретов из журнала."""
import hashlib
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Отдельный скрипт запускается и до появления current. Совпадение с диспетчером проверяет тест.
MODELS = {f"opencode/{name}-free" for name in (
    "deepseek-v4.1-flash", "nemotron-3.5-lightning", "mimo-v2.6-flash", "iceman",
    "glm-5.3-flash", "minimax-m3.1-flash", "longcat-2.5", "flint-40b", "beam",
    "inkling-2-small", "nemotron-3.5-super-vl",
)}
JOBS = (
    ("meter-anomalies", "backend/app/services/anomalies.py", "tests/test_anomalies.py"),
    ("meter-exports", "backend/app/services/exports.py", "tests/test_exports.py"),
    ("meter-directory", "frontend/src/pages/MetersPage.jsx", "src/pages/MetersPage.test.jsx"),
)
STAMP = r"\[[0-9T:+-]+\] "
STAGES = ("среда", "пакеты Debian", "исходный код", "зависимости", "установка OpenCode",
          "генерация модулей", "тесты и сборка", "запуск HTTPS")


class Unconfirmed(Exception):
    """Только собственные сообщения. Внешний текст журналов не выводим."""


def require(condition, message):
    if not condition:
        raise Unconfirmed(message)


def read(path):
    require(path.is_file() and path.resolve() == path, "Не найден обычный файл в каталоге установки.")
    return path.read_bytes()


def read_log(path, errors="strict"):
    # Терминал может сохранить CRLF. Хеши самих модулей считаем по исходным байтам.
    return read(path).decode("utf-8", errors=errors).replace("\r\n", "\n")


def attempt_pattern(skill, target):
    return re.compile(re.escape(f"{skill} → {target}") + r", попытка [12]/2, модель (.+)")


def check_modules(release, generation, phase):
    events = [re.sub("^" + STAMP, "", row) for row in generation.splitlines()]
    require(events and events[-1] == "Все три модуля прошли проверки. Можно начинать полную сборку.",
            "В журнале нет подтверждения проверки всех модулей.")
    results = []
    position = 0
    for skill, target, tests in JOBS:
        problem = f"Нет подтверждения для {skill}."
        start = attempt_pattern(skill, target)
        # После отказа или паузы проверяем именно последнюю попытку по этой задаче.
        attempts = [(i, m[1]) for i, event in enumerate(events) if (m := start.fullmatch(event))]
        require(attempts and attempts[0][0] >= position, problem)
        require(all(model in MODELS for _, model in attempts), "Модель не входит в перечень задания.")
        index, model = attempts[-1]
        position = index + 3
        require(position <= len(events), problem)
        require(re.fullmatch(rf"Навык {skill} загружен, ответ получен за \d+\.\d+ с\.", events[index + 1]),
                problem)
        test = re.fullmatch(re.escape(tests) + r" пройдено тестов ([1-9]\d*)\. SHA-256 ([0-9a-f]{64})",
                            events[index + 2])
        require(test, problem)
        path = release / target
        digest = hashlib.sha256(read(path)).hexdigest()
        require(digest == test[2] and f"{digest}  {path}" in phase.splitlines(),
                f"Контрольная сумма {skill} не подтверждена обоими журналами.")
        results.append(f"{skill} · {model} · тестов {test[1]}\n  SHA-256 {digest}")
    return results


def lock_held(base):
    """install.sh и ctl занимают этот файл на время работы. Отсутствующий файл не создаём."""
    path = base / "install.lock"
    if not path.is_file() or path.resolve() != path:
        return None
    try:
        import fcntl
        with path.open("rb") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
        return False
    except (ImportError, OSError):
        return None


def report_generation(base, phase, failed, emit):
    # Сообщения о квоте из прошлых попыток не описывают текущее состояние.
    events = [re.sub("^" + STAMP, "", row) for row in phase.splitlines() if row.strip()]
    for i in reversed(range(len(events))):
        if events[i].startswith("meter-") and " → " in events[i]:
            events = events[i:]
            for skill, target, _ in JOBS:
                match = attempt_pattern(skill, target).fullmatch(events[0])
                if match and match[1] in MODELS:
                    emit(f"Задание {skill} · {match[1]}")
                    break
            break
    # Старые версии называли любой HTTP 429 исчерпанием бесплатной квоты.
    # Причину можно уточнить только по типу из нового журнала.
    messages = {
        "OpenCode исчерпал квоту бесплатных запросов (HTTP 429).":
            "В старом журнале OpenCode указан HTTP 429 без типа ограничения.",
        "OpenCode отклонил запрос (HTTP 429).": "OpenCode вернул HTTP 429 без уточнения причины.",
        "OpenCode отклонил запрос (provider.free-limit).":
            "OpenCode сообщил о лимите бесплатных запросов (provider.free-limit).",
        "OpenCode отклонил запрос (HTTP 429, provider.free-limit).":
            "OpenCode сообщил о лимите бесплатных запросов (HTTP 429, provider.free-limit).",
        "OpenCode отклонил запрос (provider.rate-limit).":
            "OpenCode ограничил частоту запросов (provider.rate-limit).",
        "OpenCode отклонил запрос (HTTP 429, provider.rate-limit).":
            "OpenCode ограничил частоту запросов (HTTP 429, provider.rate-limit).",
        "OpenCode отклонил запрос (HTTP 429, provider.quota).":
            "OpenCode сообщил об ограничении квоты (HTTP 429, provider.quota).",
    }
    message = next((messages[row] for row in reversed(events) if row in messages), None)
    if not message:
        return
    emit(message)
    retry = next((row for row in reversed(events) if row.startswith("Повтор разрешён после ")), "")
    match = re.fullmatch(r"Повтор разрешён после (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00)\.", retry)
    if not match:
        return
    try:
        deadline = datetime.fromisoformat(match[1])
        moscow = deadline.astimezone(timezone(timedelta(hours=3)))
    except (ValueError, OverflowError):
        return
    emit(f"Повтор разрешён после {deadline:%Y-%m-%d %H:%M:%S} UTC ({moscow:%Y-%m-%d %H:%M:%S} МСК).")
    if failed or not events[-1].startswith(("Ожидаем повтора.", "Ожидаем сброса квоты.")):
        return
    held = lock_held(base)
    if held is False:
        raise Unconfirmed("Блокировка свободна. Ожидание прервано. После указанного срока запустите bash install.sh.")
    if held and deadline > datetime.now(timezone.utc):
        raise Unconfirmed("Автоматический повтор запланирован по журналу. Каталог занят, второй запуск не нужен.")


def audit(base, emit):
    latest = max((base / "logs").glob("install-*.log"), key=lambda p: (p.stat().st_mtime_ns, p.name),
                 default=None)
    require(latest, "Журналов установки пока нет.")
    text = read_log(latest, errors="replace")
    stages = list(re.finditer("^" + STAMP + r"([1-8])/8 ", text, re.M))
    require(stages and [int(m[1]) for m in stages] == list(range(1, len(stages) + 1)),
            "Не удалось восстановить порядок этапов.")
    emit(f"Последний этап {len(stages)}/8 · {STAGES[len(stages) - 1]}")
    system = re.search(r"^Debian (13\.\d+), (amd64|arm64)\. Ядер (\d+)\. ОЗУ (\d+) МиБ\.", text, re.M)
    if system:
        emit(f"Debian {system[1]} · {system[2]} · ядер {system[3]} · ОЗУ {system[4]} МиБ")
    rev = re.search(r"^Ревизия ([0-9a-f]{40})$", text, re.M)
    if rev:
        emit(f"Ревизия {rev[1]}")
    finish = re.search("^" + STAMP + r"Установка завершена за (\d+) с\.", text, re.M)
    failed = "Сбой на этапе «" in text
    if not finish or failed:
        if len(stages) == 6:
            report_generation(base, text[stages[-1].start():], failed, emit)
        raise Unconfirmed("Последний запуск прерван." if failed
                          else "Процесс ещё идёт или журнал неполный.")
    require(len(stages) == 8 and finish.start() > stages[7].start() and rev and system,
            "Не хватает сведений о запуске.")
    current = base / "current"
    require(current.is_symlink(), "Активная версия не найдена.")
    release = current.resolve(strict=True)
    require(release.parent == base / "releases" and re.fullmatch(rev[1][:12] + "-[a-zA-Z0-9]{8}", release.name)
            and read(release / "REVISION").strip() == rev[1].encode() and (release / ".activated").is_file(),
            "Сведения о ревизии и активной версии не совпадают.")
    generation = read_log(base / "logs" / f"generation-{release.name}.log")
    phase = text[stages[5].start():stages[6].start()]
    version = re.search(r"^opencode v(\d+\.\d+\.\d+)$", text, re.M)
    require(version and generation in phase and
            f"OpenCode {version[1]} запущен в изолированном профиле." in generation,
            "Не совпали журнал генерации и журнал установки.")
    results = check_modules(release, generation, phase)
    tests = text[stages[6].start():stages[7].start()]
    backend = re.search(r"^([1-9]\d*) passed\b", tests, re.M)
    frontend = re.search(r"^\s*Tests\s+([1-9]\d*) passed \(\1\)", tests, re.M)
    require(backend and frontend and "built in " in tests and read(release / "frontend/dist/index.html"),
            "Не подтверждены общие тесты и сборка.")
    require("Работают HTTPS, API, авторизация и статические файлы." in text[stages[7].start():finish.start()],
            "Нет отметки о проверке сервера после запуска.")
    emit(f"OpenCode {version[1]} · файлы совпали с обоими журналами")
    for result in results:
        emit(result)
    emit(f"pytest {backend[1]} · Vitest {frontend[1]} · при установке проверены сборка и HTTPS")
    emit(f"По журналу все 8 этапов завершены за {finish[1]} с.")


def inspect(base, emit=print):
    try:
        audit(base.resolve(), emit)
        return True
    except Unconfirmed as exc:
        emit(f"Установка не подтверждена. {exc}")
    except (OSError, RuntimeError, UnicodeError):
        emit("Установка не подтверждена. Проверьте доступ к файлам и журналам.")
    return False


if __name__ == "__main__":
    raise SystemExit(0 if inspect(Path.home() / ".local/share/otschet") else 1)
