"""INS-01. Генерация трёх модулей при установке и проверка независимыми тестами."""
import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from generate_checks import Rejected, check_jsx, check_python
from generate_sandbox import isolated_command, sandbox


# Страница 3 задания. Свободная модель вне этого перечня тоже запрещена.
MODELS = tuple(f"opencode/{name}-free" for name in (
    "deepseek-v4.1-flash", "nemotron-3.5-lightning", "mimo-v2.6-flash", "iceman",
    "glm-5.3-flash", "minimax-m3.1-flash", "longcat-2.5", "flint-40b", "beam",
    "inkling-2-small", "nemotron-3.5-super-vl",
))


@dataclass(frozen=True)
class Job:
    skill: str
    target: str
    test: str
    function: str = ""

    @property
    def area(self):
        return self.target.split("/")[0]


JOBS = (
    Job("meter-anomalies", "backend/app/services/anomalies.py", "tests/test_anomalies.py", "analyze"),
    Job("meter-exports", "backend/app/services/exports.py", "tests/test_exports.py", "export_history"),
    Job("meter-directory", "frontend/src/pages/MetersPage.jsx", "src/pages/MetersPage.test.jsx"),
)


class Unavailable(Rejected):
    """Отказ модели. При ограничении квоты нельзя сразу повторять запрос."""

    def __init__(self, message, wait=0):
        super().__init__(message)
        self.wait = wait


def config_for(model, skill):
    if model not in MODELS:
        raise ValueError("Модель отсутствует в перечне задания.")
    return {
        "model": model, "share": "disabled", "update": "disable", "warming": False,
        "snapshots": False, "websearch": False, "lsp": False, "formatter": False,
        "agents": {agent: {"model": model} for agent in ("build", "title", "summary", "compaction")},
        "permissions": [
            {"action": "*", "resource": "*", "effect": "deny"},
            {"action": "skill", "resource": skill, "effect": "allow"},
        ],
        "policies": [
            {"action": "provider.use", "resource": "*", "effect": "deny"},
            {"action": "provider.use", "resource": "opencode", "effect": "allow"},
        ],
    }


def cli(options, job, model, args):
    # Отдельный профиль для каждого вызова. Ни каталог сборки, ни исходники
    # приложения, ни рабочий HOME в файловое пространство CLI не попадают.
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        path = Path(".opencode/skills") / job.skill / "SKILL.md"
        (root / path).parent.mkdir(parents=True)
        (root / path).write_bytes((options.source / path).read_bytes())
        config = config_for(model, job.skill)
        (root / "opencode.json").write_text(json.dumps(config), encoding="utf-8")
        command = [
            *sandbox(network=True), "--ro-bind", str(options.opencode), "/opencode",
            "--ro-bind", work, "/workspace", "--chdir", "/workspace",
            "--setenv", "OPENCODE_CONFIG", "/workspace/opencode.json", "--", "/opencode", *args,
        ]
        return subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=300)


def models_for(options):
    wanted = os.environ.get("OTCHET_MODEL", "")
    if wanted and wanted not in MODELS:
        raise RuntimeError("OTCHET_MODEL должен входить в перечень бесплатных моделей задания.")
    result = cli(options, JOBS[0], MODELS[0], ["models", "--standalone"])
    if result.returncode:
        raise RuntimeError("Не удалось получить список моделей. Проверьте OpenCode и доступность bubblewrap.")
    available = result.stdout.decode().splitlines()
    choices = [m for m in MODELS if m in available and (not wanted or m == wanted)]
    if not choices:
        raise RuntimeError("OpenCode не предлагает подходящей бесплатной модели из списка жюри.")
    return choices


def response(result, skill):
    text = []
    loaded = False
    for line in result.stdout.splitlines():
        if not line.strip():
            continue
        try:
            event = json.loads(line)
        except ValueError:
            raise Rejected("OpenCode не вернул ожидаемый поток JSON.") from None
        if not isinstance(event, dict) or not isinstance(event.get("part", {}), dict):
            raise Rejected("Неверный формат события OpenCode.")
        kind = event.get("type")
        part = event.get("part", {})
        if kind == "error":
            error = event.get("error", {})
            if not isinstance(error, dict):
                raise Rejected("OpenCode не вернул описание ошибки.")
            if error.get("status") == 429 or error.get("type") == "provider.free-limit":
                delay = error.get("retryAfterMs") or 60_000
                if not isinstance(delay, (int, float)) or not 0 < delay < 10**13:
                    delay = 60_000
                raise Unavailable("OpenCode исчерпал квоту бесплатных запросов (HTTP 429).",
                                  wait=math.ceil(delay / 1000))
            if str(error.get("type", "")).startswith("provider."):
                raise Unavailable("Провайдер OpenCode не принял запрос. Проверьте доступность модели.")
            raise Rejected("OpenCode сообщил об ошибке выполнения задания.")
        if kind == "tool_use":
            state = part.get("state", {})
            if (part.get("tool") != "skill" or not isinstance(state, dict)
                    or state.get("status") != "completed" or not isinstance(state.get("input"), dict)
                    or state["input"].get("id") != skill or not isinstance(state.get("output"), str)
                    or not state["output"].startswith(f'<skill_content name="{skill}">')
                    or not state["output"].rstrip().endswith("</skill_content>")):
                raise Rejected("Нужен успешный вызов только указанного инструмента skill с точным id.")
            loaded = True
        if kind == "text" and loaded:
            if not isinstance(part.get("text"), str):
                raise Rejected("В событии OpenCode отсутствует текст ответа.")
            text.append(part["text"])
        if kind == "step_finish" and part.get("reason") == "length":
            raise Rejected("Ответ не поместился в лимит. Верни краткую, но полную реализацию.")
    if result.returncode:
        raise Rejected(f"OpenCode завершился с кодом {result.returncode}.")
    if not loaded:
        raise Rejected("OpenCode не загрузил навык. Сначала вызови skill с указанным id.")

    body = "".join(text).strip()
    if "```" in body:
        blocks = re.findall(r"```[a-zA-Z]*[ \t]*\r?\n(.*?)\r?\n[ \t]*```", body, re.S)
        if len(blocks) != 1 or body.count("```") != 2:
            raise Rejected("Нужен один полный файл в одном блоке кода.")
        body = blocks[0].strip()
    if not body or len(body.encode()) > 32768 or "\x00" in body:
        raise Rejected("Нужен непустой текстовый модуль до 32 КиБ.")
    return body + "\n"


def manifest(build):
    # node_modules и .venv также доступны тестам только для чтения.
    files = {}
    for folder, dirs, names in os.walk(build):
        dirs[:] = [d for d in dirs if d not in {".venv", "node_modules"}]
        for name in names:
            path = Path(folder, name)
            if path.is_symlink():
                raise RuntimeError("Неожиданная ссылка в исходниках сборки.")
            files[path.relative_to(build).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return files


def check_contract(build, job):
    if job.area == "backend":
        command = [".venv/bin/python", "-m", "pytest", "-q", "--tb=short", job.test]
    else:
        command = ["npm", "test", "--", job.test]
    test = subprocess.run(isolated_command(build, job.area, command), stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
    output = test.stdout.decode("utf-8", "replace")
    if test.returncode:
        # В повторный запрос передаём только известный вид ошибки.
        for marker, hint in (
            ("test_growth_percent", "Проверь формат details, точность Decimal и равенство порогу."),
            ("test_reset", "Проверь независимость интервала, подтверждение сброса и нулевую базу."),
            ("test_analyze", "Проверь независимость меток и сравнение соседних расходов без округления."),
            ("test_columns", "Сверь заголовки, формат чисел каждой строки, имя листа и A2."),
            ("test_user_text", "Защити текст с начальными пробелами и знаками = + - @ от формул."),
            ("test_csv", "Проверь BOM, разделитель, точность и текстовые ячейки CSV."),
            ("test_xlsx", "Проверь типы ячеек XLSX, формат дробных значений и ведущие нули номера."),
            ("?add=1", "Проверь открытие создания по URL и удаление add при закрытии."),
            ("confirms removal", "Проверь обработчик onConfirm и повтор при отказе API."),
            ("protects the scale", "В приборе с историей передавай только location и не скрывай ошибки."),
            ("combines type", "Сверь имена пропсов и совместную фильтрацию без учёта регистра."),
            ("archive", "Проверь смену архива через URL и точные тексты пустых состояний."),
        ):
            if marker in output:
                raise Rejected(f"Не прошёл контракт {job.test}. {hint}")
        raise Rejected(f"Не прошёл контракт {job.test}. Проверь все импорты, типы и имена полей.")
    count = re.search(r"Tests\s+(\d+) passed" if job.area == "frontend" else r"(\d+) passed", output)
    if not count or not int(count.group(1)) or re.search(r"\b[1-9]\d* (skipped|xfailed|todo)\b", output):
        raise Rejected("Нет подтверждения успешного выполнения всех тестов.")
    return count.group(1)


def generate(options, job, models, log):
    before = manifest(options.build)
    target = options.build / job.target
    prompt = (options.source / "prompts" / f"{job.skill}.md").read_text(encoding="utf-8")
    reason = ""
    for attempt in (1, 2):
        model = models[0]
        wrote = False
        log(f"{job.skill} → {job.target}, попытка {attempt}/2, модель {model}")
        started = time.monotonic()
        try:
            result = cli(options, job, model, [
                "run", "--standalone", "--format", "json", "--title", job.skill,
                "--model", model, prompt + reason,
            ])
            code = response(result, job.skill)
            log(f"Навык {job.skill} загружен, ответ получен за {time.monotonic() - started:.1f} с.")
            if job.function:
                check_python(code, job.function)
            else:
                check_jsx(options.build, code)
            digest = hashlib.sha256(code.encode()).hexdigest()
            with target.open("x", encoding="utf-8", newline="\n") as file:
                file.write(code)
            wrote = True
            try:
                count = check_contract(options.build, job)
            finally:
                if manifest(options.build) != before | {job.target: digest}:
                    raise RuntimeError("Состав сборки или контрольная сумма файлов изменились.")
            log(f"{job.test} пройдено тестов {count}. SHA-256 {digest}")
            return
        except subprocess.TimeoutExpired:
            failure = Rejected("Превышено время ожидания OpenCode или тестов.")
        except Rejected as exc:
            failure = exc
        log(str(failure))
        if wrote:
            target.unlink()
        if isinstance(failure, Unavailable) and failure.wait:
            retry = datetime.now(timezone.utc) + timedelta(seconds=failure.wait)
            log(f"Повтор разрешён после {retry.isoformat(timespec='seconds')}.")
        if attempt == 2:
            raise RuntimeError(f"Две неудачные попытки {job.skill}. Установка прервана.")
        if isinstance(failure, Unavailable):
            if failure.wait:
                if failure.wait > 7200:
                    raise RuntimeError("Квота недоступна более двух часов. Повторите установку позже.")
                time.sleep(failure.wait + 1)
            elif len(models) > 1:
                models.pop(0)
        else:
            reason = "\nПредыдущая попытка не прошла проверку. " + str(failure)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("source", "build", "opencode", "log"):
        parser.add_argument("--" + key, type=Path, required=True)
    options = parser.parse_args()
    options.source = options.source.resolve(strict=True)
    options.build = options.build.resolve(strict=True)
    options.opencode = options.opencode.resolve(strict=True)
    if options.source == options.build or (options.build / ".git").exists():
        parser.error("Нужна отдельная сборка без каталога Git.")
    if options.log.resolve().is_relative_to(options.build):
        parser.error("Журнал должен находиться вне сборки.")
    for job in JOBS:
        path = options.build / job.target
        if path.exists() or path.is_symlink() or path.parent.resolve(strict=True) != path.parent:
            parser.error(f"Ожидался свободный путь без ссылок для {job.target}.")
    with options.log.open("x", encoding="utf-8") as file:
        def log(message):
            line = f"[{datetime.now(timezone.utc).isoformat(timespec='seconds')}] {message}"
            print(line, flush=True)
            print(line, file=file, flush=True)

        try:
            version = cli(options, JOBS[0], MODELS[0], ["--version"])
            if version.returncode or version.stdout.strip() not in (b"opencode v2.5.1", b"2.5.1"):
                raise RuntimeError("Ожидается OpenCode 2.5.1 в рабочем окружении bubblewrap.")
            log("OpenCode 2.5.1 запущен в изолированном профиле.")
            models = models_for(options)
            for job in JOBS:
                generate(options, job, models, log)
            log("Все три модуля прошли проверки. Можно начинать полную сборку.")
        except RuntimeError as error:
            log(str(error))
            return 1
        except (OSError, ValueError, subprocess.TimeoutExpired):
            log("Проверьте доступность OpenCode, каталог сборки и поддержку изоляции процессов.")
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
