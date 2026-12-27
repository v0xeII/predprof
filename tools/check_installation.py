"""INS-01. Сверка последней установки и трёх модулей без вывода секретов из журнала."""
import hashlib
import re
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


def check_modules(release, generation, phase):
    events = [re.sub("^" + STAMP, "", row) for row in generation.splitlines()]
    require(events and events[-1] == "Все три модуля прошли проверки. Можно начинать полную сборку.",
            "В журнале нет подтверждения проверки всех модулей.")
    results = []
    position = 0
    for skill, target, tests in JOBS:
        problem = f"Нет подтверждения для {skill}."
        start = re.compile(re.escape(f"{skill} → {target}") + r", попытка [12]/2, модель (.+)")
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


def audit(base, emit):
    latest = max((base / "logs").glob("install-*.log"), key=lambda p: (p.stat().st_mtime_ns, p.name),
                 default=None)
    require(latest, "Журналов установки пока нет.")
    text = read(latest).decode("utf-8", errors="replace")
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
    if not finish or "Сбой на этапе «" in text:
        if len(stages) == 6 and "(HTTP 429)" in text:
            emit("OpenCode сообщил об ограничении квоты (HTTP 429).")
            retry = re.findall(r"Повтор разрешён после (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\+00:00\.", text)
            if retry:
                emit(f"Сервис разрешил повтор после {retry[-1].replace('T', ' ')} UTC.")
        raise Unconfirmed("Последний запуск прерван." if "Сбой на этапе «" in text
                          else "Процесс ещё идёт или журнал неполный.")
    require(len(stages) == 8 and finish.start() > stages[7].start() and rev and system,
            "Не хватает сведений о запуске.")
    current = base / "current"
    require(current.is_symlink(), "Активная версия не найдена.")
    release = current.resolve(strict=True)
    require(release.parent == base / "releases" and re.fullmatch(rev[1][:12] + "-[a-zA-Z0-9]{8}", release.name)
            and read(release / "REVISION").strip() == rev[1].encode() and (release / ".activated").is_file(),
            "Сведения о ревизии и активной версии не совпадают.")
    generation = read(base / "logs" / f"generation-{release.name}.log").decode("utf-8")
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
