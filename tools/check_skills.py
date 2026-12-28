"""INS-01. Проверка обнаружения навыков самим OpenCode на Debian без подключения к модели."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time


class Mismatch(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Mismatch(message)


def verify_catalog(name, source, catalog):
    require(catalog["location"]["directory"] == "/workspace", "CLI открыл другой каталог.")
    project = [s for s in catalog["data"] if s["id"].startswith("meter-")]
    require([s["id"] for s in project] == [name], "Ожидается только один навык проекта.")
    header, separator, body = source.partition("\n---\n")
    require(header.startswith("---\n") and separator and body.strip()
            and project[0]["content"].strip() == body.strip(), "Текст навыка отличается от SKILL.md.")


def verify_agents(name, model, agents):
    required = {"build", "title", "summary", "compaction"}
    selected = {agent["id"]: agent for agent in agents if agent["id"] in required}
    require(selected.keys() == required, "В профиле нет одного из четырёх агентов.")
    for agent in selected.values():
        actual = agent["model"]
        require(f'{actual["providerID"]}/{actual["id"]}' == model, "Модель агента отличается от заданной.")
    rules = selected["build"]["permissions"]
    deny = {"action": "*", "resource": "*", "effect": "deny"}
    allow = {"action": "skill", "resource": name, "effect": "allow"}
    require(deny in rules, "Нет общего запрета инструментов.")
    last_deny = max(i for i, rule in enumerate(rules) if rule == deny)
    after = rules[last_deny + 1:]
    require([r for r in after if r["effect"] != "deny"] == [allow],
            "Проверьте разрешения build для инструмента skill.")
    for rule in after[after.index(allow) + 1:]:
        require(rule["resource"] not in (name, "*") or rule["action"] not in ("skill", "*"),
                "Право на загрузку навыка отменено последующим правилом.")


def query(*args):
    result = subprocess.run(["/opencode", *args], stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=15, check=True)
    return json.loads(result.stdout)


def probe():
    # Только внутри bubblewrap. Все запросы относятся к локальному процессу CLI.
    path, = Path(".opencode/skills").glob("*/SKILL.md")
    name = path.parent.name
    config = json.loads(Path("opencode.json").read_bytes())
    verify_agents(name, config["model"], query("debug", "agents", "--standalone"))
    # Первый ответ может прийти до окончания индексации. Повторно читаем тот же каталог.
    end = time.monotonic() + 10
    while True:
        catalog = query("api", "skill.list", "-H", "x-opencode-directory:/workspace")
        if any(s["id"] == name for s in catalog["data"]) or time.monotonic() >= end:
            break
        time.sleep(0.25)
    verify_catalog(name, path.read_text(encoding="utf-8"), catalog)


def inspect(root, binary):
    sys.path.insert(0, str(root / "ops"))
    from generate import JOBS, MODELS, checked_version, config_for
    from generate_sandbox import sandbox

    require(binary.is_file(), "Сначала нужен пакет OpenCode из пятого этапа установки.")
    isolated = [*sandbox(network=False), "--ro-bind", str(binary), "/opencode"]
    result = subprocess.run([*isolated, "--", "/opencode", "--version"], stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=15)
    print(f"OpenCode {checked_version(result)} · проверка без сети", flush=True)
    for job in JOBS:
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            path = Path(".opencode/skills") / job.skill / "SKILL.md"
            require((root / path).is_file(), f"Нет файла {path}.")
            data = (root / path).read_bytes()
            (folder / path).parent.mkdir(parents=True)
            (folder / path).write_bytes(data)
            config = config_for(MODELS[0], job.skill)
            (folder / "opencode.json").write_text(json.dumps(config), encoding="utf-8")
            cmd = [
                *isolated, "--ro-bind", work, "/workspace", "--chdir", "/workspace",
                "--setenv", "OPENCODE_CONFIG", "/workspace/opencode.json",
                "--ro-bind", str(Path(__file__).resolve()), "/probe.py",
                "--", "python3", "-IB", "/probe.py",
            ]
            print(f"{job.skill} · {config['model']}", flush=True)
            result = subprocess.run(cmd, stdin=subprocess.DEVNULL, timeout=45)
            require(result.returncode == 0, f"Профиль {job.skill} не прошёл проверку.")
            print(f"Текст и права совпали. SHA-256 файла {hashlib.sha256(data).hexdigest()}", flush=True)
    print("Три навыка доступны. Генерация кода и запуск приложения проверяются отдельно.")


if __name__ == "__main__":
    try:
        if Path(__file__) == Path("/probe.py") and Path.cwd() == Path("/workspace"):
            probe()
        else:
            inspect(Path(__file__).resolve().parents[1], Path.home() / ".local/share/otschet/bin/opencode")
    except (Mismatch, RuntimeError) as exc:
        sys.exit(str(exc))
    except (OSError, KeyError, ValueError, TypeError, subprocess.SubprocessError):
        sys.exit("Не удалось получить сведения от OpenCode. Проверьте пакет CLI и поддержку bubblewrap.")
