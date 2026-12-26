"""Изоляция OpenCode, проверок и сборки на Linux. Не требует прав root."""
import argparse
import os
from pathlib import Path


def sandbox(*, network=False):
    """Пустые HOME и /tmp. За пределами каталогов сборки видны только системные пакеты."""
    args = [
        "prlimit", "--cpu=300", "--fsize=268435456", "--core=0", "--", "bwrap",
        "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent",
        "--new-session", "--cap-drop", "ALL", "--clearenv", "--proc", "/proc", "--dev", "/dev",
        "--size", str(512 * 1024**2), "--tmpfs", "/tmp", "--dir", "/tmp/home",
    ]
    system = [
        "/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache",
        "/etc/localtime", "/etc/ssl/certs/ca-certificates.crt", "/etc/hosts", "/etc/nsswitch.conf",
    ]
    if network:
        # Только процесс OpenCode, которому доступны задание и один навык.
        args += ["--share-net"]
        system += ["/etc/resolv.conf"]
    for path in system:
        if Path(path).exists():
            args += ["--ro-bind", path, path]
    env = {
        "PATH": "/usr/bin:/bin", "HOME": "/tmp/home", "TMPDIR": "/tmp", "LANG": "C.UTF-8",
        "XDG_DATA_HOME": "/tmp/data", "XDG_CACHE_HOME": "/tmp/cache",
        "XDG_CONFIG_HOME": "/tmp/config", "XDG_STATE_HOME": "/tmp/state",
        "CI": "1", "NO_COLOR": "1", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1",
        "PYTEST_ADDOPTS": "-p no:cacheprovider",
        "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1", "RAYON_NUM_THREADS": "2",
        "npm_config_offline": "true", "npm_config_update_notifier": "false",
        "OPENCODE_DISABLE_AUTOUPDATE": "true", "OPENCODE_DISABLE_CLAUDE_CODE": "true",
        "OPENCODE_DISABLE_DEFAULT_PLUGINS": "true",
    }
    for key, value in env.items():
        args += ["--setenv", key, value]
    return args


def isolated_command(build, cwd, command, *, dist_write=False):
    build = build.resolve(strict=True)
    if cwd not in ("backend", "frontend") or (build / cwd).resolve(strict=True).parent != build:
        raise ValueError("Неверный каталог проверки.")
    args = sandbox() + ["--ro-bind", str(build), "/app", "--chdir", f"/app/{cwd}"]
    if cwd == "frontend":
        for name in (".vite", ".vite-temp"):
            # Vite записывает конфигурацию и кеш в эти каталоги даже без сервера.
            path = build / "frontend/node_modules" / name
            path.mkdir(exist_ok=True)
            if path.resolve(strict=True) != path:
                raise ValueError("Каталог кеша Vite содержит ссылку.")
            args += ["--tmpfs", f"/app/frontend/node_modules/{name}"]
        if command[:2] == ["npm", "test"]:
            if "--" not in command:
                command = [*command, "--"]
            command = [*command, "--maxWorkers=1", "--minWorkers=1", "--no-file-parallelism"]
    if dist_write:
        if cwd != "frontend" or command != ["npm", "run", "build"]:
            raise ValueError("Запись в dist доступна только во время сборки фронтенда.")
        destination = build / "frontend/dist"
        destination.mkdir(exist_ok=True)
        if destination.resolve(strict=True) != destination:
            raise ValueError("Каталог dist содержит ссылку.")
        args += ["--bind", str(destination), "/app/frontend/dist", "--setenv", "VITE_DEMO", "false"]
    return [*args, "--", *command]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=Path, required=True)
    parser.add_argument("--cwd", choices=("backend", "frontend"), required=True)
    parser.add_argument("--dist-write", action="store_true")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    if options.command[:1] != ["--"] or len(options.command) < 2:
        parser.error("Передайте команду после --.")
    command = isolated_command(options.build, options.cwd, options.command[1:], dist_write=options.dist_write)
    os.execvp(command[0], command)


if __name__ == "__main__":
    main()
