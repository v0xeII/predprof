#!/bin/bash
# INS-02. Этот файл можно запускать отдельно, без клона репозитория.
set -Eeuo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C.UTF-8 PYTHONUNBUFFERED=1
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false
export PYTHONNOUSERSITE=1 PYTHONDONTWRITEBYTECODE=1
unset PYTHONHOME PYTHONPATH NODE_OPTIONS VITE_DEMO NODE_ENV
unset BILLING_WEBHOOK_URL BILLING_API_KEY SMTP_PASSWORD SECRET_KEY ADMIN_PASSWORD

fail() { printf 'Ошибка. %s\n' "$*" >&2; exit 1; }
stage() { step=$1; printf '\n[%s] %s\n' "$(date -Is)" "$step"; }

(( EUID != 0 )) || fail "Запустите bash install.sh от обычного пользователя с правом sudo apt."
[[ ${HOME:-} == /* && $HOME != / ]] || fail "Не найден домашний каталог."
[[ -r /etc/debian_version ]] || fail "Ожидается Debian 13."
version=$(cat /etc/debian_version)
[[ $version == 13.* ]] || fail "Для установки нужна Debian 13. Обнаружена версия $version."
arch=$(dpkg --print-architecture)
case "$arch" in
    amd64|arm64) ;;
    *) fail "Нет проверенных двоичных пакетов для $arch." ;;
esac

repository=${OTCHET_REPOSITORY:-https://github.com/v0xeII/predprof.git}
ref=${OTCHET_REF:-main}
[[ $repository == https://github.com/v0xeII/predprof.git || ( $repository == /* && -d $repository ) ]] ||
    fail "Разрешён публичный репозиторий проекта или локальный каталог Git."
[[ $ref =~ ^[a-zA-Z0-9][a-zA-Z0-9._/-]*$ ]] || fail "Недопустимое имя ревизии."
base="$HOME/.local/share/otschet"
for dir in "$base" "$base"/{releases,logs,bin,data,tls,backups}; do
    [[ ! -L $dir ]] || fail "Каталог $dir не должен быть ссылкой."
done
mkdir -p "$base"/{releases,logs,bin}
base=$(realpath "$base")
chmod 700 "$base"
exec 9>"$base/install.lock"
flock -n 9 || fail "Уже идёт установка или переключение релиза."
log=$(mktemp "$base/logs/install-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX.log")
exec > >(tee -a "$log") 2>&1
work=$(mktemp -d "$base/.build-XXXXXXXX")
build=
step=Подготовка

finish() {
    code=$?
    trap - EXIT
    if (( code != 0 )); then
        printf '\nСбой на этапе «%s». Код %s. Журнал %s\n' "$step" "$code" "$log" >&2
        # До запуска прежний релиз работает. После запуска откат выполняет ctl.
        if [[ $build == "$base"/releases/* && -d $build &&
              $(readlink -f "$base/current" || true) != "$build" &&
              ! -e "$build/.activated" ]]; then
            rm -rf -- "$build"
        fi
    fi
    [[ $work != "$base"/.build-* ]] || rm -rf -- "$work"
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

stage "1/8  Проверка среды"
free_kib=$(df -Pk "$base" | awk 'END {print $4}')
printf 'Debian %s, %s. Ядер %s. ОЗУ %s МиБ. Свободно %s МиБ.\n' \
    "$version" "$arch" "$(nproc)" "$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)" "$((free_kib / 1024))"
(( free_kib >= 3 * 1024 * 1024 )) || fail "Освободите не менее 3 ГиБ на диске с домашним каталогом."
printf 'Журнал %s\n' "$log"

stage "2/8  Установка системных пакетов"
sudo apt -o Acquire::Retries=3 -o DPkg::Lock::Timeout=180 update
sudo apt -o Acquire::Retries=3 -o DPkg::Lock::Timeout=180 -y --no-install-recommends install \
    git ca-certificates openssl python3-venv nodejs npm bubblewrap util-linux libgomp1 \
    libglib2.0-0t64 libstdc++6 dbus-user-session </dev/null
python3 --version
node --version
npm --version
python3 -c 'import sys; assert sys.version_info[:2] == (3, 13), "Нужен Python 3.13"'

stage "3/8  Загрузка исходного кода"
source_dir="$work/source"
git init --quiet "$source_dir"
for attempt in 1 2 3; do
    if git -C "$source_dir" -c http.lowSpeedTime=90 -c http.lowSpeedLimit=128 \
            fetch --quiet --depth=1 --no-tags --no-recurse-submodules "$repository" "$ref"; then
        break
    fi
    (( attempt < 3 )) || fail "Не удалось получить ревизию $ref. Проверьте сеть и доступность репозитория."
    sleep 3
done
git -C "$source_dir" checkout --quiet --detach FETCH_HEAD
commit=$(git -C "$source_dir" rev-parse HEAD)
printf 'Ревизия %s\n' "$commit"
build=$(mktemp -d "$base/releases/${commit:0:12}-XXXXXXXX")
targets=(backend/app/services/anomalies.py backend/app/services/exports.py frontend/src/pages/MetersPage.jsx)
# Готовые реализации из рабочей копии не попадают в установочную сборку.
git -C "$source_dir" archive HEAD -- . "${targets[@]/#/:(exclude)}" | tar -xf - -C "$build"
for target in "${targets[@]}"; do
    [[ ! -e $build/$target && ! -L $build/$target ]] || fail "В архив попал $target."
done
printf '%s\n' "$commit" > "$build/REVISION"

stage "4/8  Установка зависимостей Python и JavaScript"
export npm_config_cache="$work/npm-cache" npm_config_audit=false npm_config_fund=false
export npm_config_fetch_retries=3 npm_config_fetch_timeout=180000 npm_config_update_notifier=false
python3 -m venv "$build/backend/.venv"
python="$build/backend/.venv/bin/python"
"$python" -m pip --isolated install --disable-pip-version-check --no-cache-dir --no-compile \
    --timeout 90 --retries 4 --only-binary=:all: --require-hashes -q -r "$build/backend/requirements-debian.txt"
"$python" -m pip check
(cd "$build/frontend" && npm ci --include=dev --include=optional --ignore-scripts)

stage "5/8  Установка OpenCode"
# Берём один нативный пакет из официального @opencode/cli, без скачивания вариантов для musl и других CPU.
opencode_version=2.5.1
if [[ $arch == arm64 ]]; then
    platform=arm64
    checksum='2CZ0V0Fd5be4B1K+eh9B8UISg+LxifXlwsiOMGCCgZswYeqVrPLu7XbXA0+WYk/sAAC6sydUer8YJxoEJJwMpA=='
elif grep -qw avx2 /proc/cpuinfo; then
    platform=x64
    checksum='U0NG5ofVscMnoZoDas9NUfZ+6dDc26Tm1yhBBpcR2LioteLzy4dyKjxYVFTFjS0UinqiKLn0iJfbDzG4XUONjg=='
else
    platform=x64-baseline
    checksum='JxxfupVb7E9XwWRkvL8XMy918o0NuBDyoZnEgaBbpjrNiOG6rx4+QNyyNb+iQbFRwuNIGNLCDVzrT6sVQ68Cvg=='
fi
package="@opencode/cli-linux-$platform@$opencode_version"
printf 'Пакет %s\n' "$package"
(cd "$work" && npm pack --ignore-scripts --silent "$package")
archive="$work/opencode-cli-linux-$platform-$opencode_version.tgz"
[[ $(openssl dgst -sha512 -binary "$archive" | openssl base64 -A) == "$checksum" ]] ||
    fail "Контрольная сумма пакета OpenCode не совпала."
tar -xOzf "$archive" package/bin/opencode > "$work/opencode"
chmod 700 "$work/opencode"
mkdir "$work/version-home"
version_text=$(env -i HOME="$work/version-home" PATH="$PATH" "$work/opencode" --version)
[[ $version_text == "opencode v$opencode_version" ]] ||
    fail "Не удалось запустить OpenCode $opencode_version."
printf '%s\n' "$version_text"
opencode="$base/bin/opencode"
mv -fT -- "$work/opencode" "$opencode"

stage "6/8  Генерация трёх модулей и проверка контрактов"
python3 "$source_dir/ops/generate.py" --source "$source_dir" --build "$build" \
    --opencode "$opencode" --log "$base/logs/generation-${build##*/}.log"
for target in "${targets[@]}"; do
    [[ -s $build/$target && ! -L $build/$target ]] || fail "Не готов модуль $target."
    sha256sum "$build/$target"
done

stage "7/8  Полные проверки и сборка рабочего клиента"
check=(python3 "$source_dir/ops/generate_sandbox.py" --build "$build")
"${check[@]}" --cwd backend -- .venv/bin/python -m pytest -q
"${check[@]}" --cwd frontend -- npm test
"${check[@]}" --cwd frontend --dist-write -- npm run build
[[ -s $build/frontend/dist/index.html ]] || fail "Не собран интерфейс."
[[ $build == "$base"/releases/* ]] || fail "Неожиданный путь сборки."
rm -rf -- "$build/frontend/node_modules"

stage "8/8  Резервная копия, миграция и запуск HTTPS"
chmod 700 "$build/ops/service.py"
python3 "$build/ops/service.py" activate
printf '\n[%s] Установка завершена за %s с. Журнал %s\n' "$(date -Is)" "$SECONDS" "$log"
