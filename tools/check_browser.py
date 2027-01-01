"""Сквозная проверка рабочей сборки. Запуск из корня описан в docs/ACCEPTANCE.md."""
import argparse
import base64
import csv
import ipaddress
import os
import re
import secrets
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from openpyxl import load_workbook
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import expect, sync_playwright

from billing_receiver import receiver

ROOT = Path(__file__).resolve().parents[1]
PHOTOS = ROOT / "examples"
OUT = ROOT / "output" / "qa"
BACKEND = ROOT / "backend"
PYTHON = BACKEND / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
DESKTOP = {"width": 1366, "height": 900}
PHONE = {"width": 390, "height": 844}
sys.path.insert(0, str(BACKEND))
from samples import rolling_counter


def tls(directory):
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(hours=2))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
                           critical=False)
            .sign(key, hashes.SHA256()))
    (directory / "localhost.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (directory / "localhost.key").write_bytes(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))


@contextmanager
def temporary_server(directory, *, expected_receipts=1):
    assert (ROOT / "frontend/dist/index.html").is_file(), "Сначала выполните npm run build"
    assert PYTHON.is_file(), "Подготовьте backend/.venv"
    tls(directory)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    with receiver(port=0) as listener:
        thread = threading.Thread(target=listener.serve_forever, daemon=True)
        thread.start()
        password = secrets.token_urlsafe(24)
        origin = f"https://127.0.0.1:{port}"
        env = dict(os.environ, DATA_DIR=str(directory), UPLOAD_DIR=str(directory / "uploads"),
                   DATABASE_URL=f"sqlite:///{directory.as_posix()}/qa.db",
                   FRONTEND_DIST_DIR=str(ROOT / "frontend/dist"), SMTP_HOST="", BILLING_API_KEY="",
                   BILLING_WEBHOOK_URL=f"http://127.0.0.1:{listener.server_port}/readings",
                   ADMIN_USERNAME="admin", ADMIN_PASSWORD=password, ADMIN_EMAIL="admin@example.org",
                   SECRET_KEY=secrets.token_urlsafe(32), DEFAULT_MAX_GROWTH_PERCENT="50",
                   DEFAULT_MIN_INTERVAL_DAYS="20", DEFAULT_MAX_INTERVAL_DAYS="35")
        command = [PYTHON, "-X", "utf8", "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
                   "--port", str(port), "--ssl-keyfile", directory / "localhost.key",
                   "--ssl-certfile", directory / "localhost.crt", "--log-level", "warning"]
        if os.name == "nt":
            # В Windows при закрытии TLS браузером Proactor выдаёт WinError 10054.
            command.extend(["--loop", "asyncio:SelectorEventLoop"])
        process = subprocess.Popen(command, cwd=BACKEND, env=env)
        try:
            ctx = ssl.create_default_context(cafile=str(directory / "localhost.crt"))
            for _ in range(120):
                if process.poll() is not None:
                    raise RuntimeError("API остановился при запуске")
                try:
                    with urllib.request.urlopen(origin + "/api/health", context=ctx, timeout=1) as result:
                        if result.status == 200:
                            break
                except OSError:
                    time.sleep(.2)
            else:
                raise RuntimeError("API не ответил за отведённое время")
            yield origin, password
            received = len(listener.receipts)
            assert received == expected_receipts, f"Передач в биллинг {received}, ожидалось {expected_receipts}"
        finally:
            process.terminate()
            try:
                process.wait(timeout=12)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
            listener.shutdown()
            thread.join(timeout=3)


def camera_frame(filename, width, dial, sensor=(1920, 1080)):
    panel = cv2.imdecode(np.frombuffer((PHOTOS / filename).read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    sw, sh = sensor
    frame = np.full((sh, sw, 3), (155, 159, 152), np.uint8)
    height = round(width * panel.shape[0] / panel.shape[1])
    panel = cv2.resize(panel, (width, height), interpolation=cv2.INTER_AREA)
    # Цифры у водомера расположены чуть выше середины корпуса.
    top = (sh - height) // 2 + (0 if dial else round(height * .05))
    left = (sw - width) // 2
    frame[top:top + height, left:left + width] = panel
    return frame


def camera_sample(directory, filename="water-100.jpg", *, width=480, dial=False, sensor=(1920, 1080)):
    # Chromium принимает такой файл вместо камеры через getUserMedia.
    path = directory / "meter.y4m"
    frame = camera_frame(filename, width, dial, sensor)
    raw = cv2.cvtColor(frame, cv2.COLOR_BGR2YUV_I420).tobytes()
    with path.open("wb") as stream:
        stream.write(f"YUV4MPEG2 W{sensor[0]} H{sensor[1]} F10:1 Ip A1:1 C420jpeg\n".encode("ascii"))
        for _ in range(3):
            stream.write(b"FRAME\n" + raw)
    return path


def simulated_media(engine):
    # Дополнительные движки работают без доступа к камере компьютера.
    # В WebKit проверяем запасной выбор файла при отсутствии видеоустройства.
    capture = "throw new DOMException('No camera', 'NotFoundError')"
    if engine == "firefox":
        ok, data = cv2.imencode(".png", camera_frame("water-100.jpg", 480, False))
        assert ok
        capture = """
          const image = new Image();
          image.src = 'data:image/png;base64,FRAME';
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d');
          const stream = canvas.captureStream(10);
          const timer = setInterval(() => {
            if (stream.active) ctx.drawImage(image, 0, 0);
            else clearInterval(timer);
          }, 100);
          return stream;
        """.replace("FRAME", base64.b64encode(data).decode())
    return """
      if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', {value: {}});
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true, value: async () => { CAPTURE }
      });
    """.replace("CAPTURE", capture)


def snap(page, name, full=False):
    page.evaluate("document.fonts.ready")
    page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), name
    page.screenshot(path=OUT / (name + ".png"), animations="disabled", full_page=full,
                    style="[data-sonner-toast]{visibility:hidden!important}")


def button(page, title):
    return page.get_by_role("button", name=title, exact=True)


def profile(page, username, password, name=None):
    page.locator("#auth-username").wait_for()
    if name:
        button(page, "Регистрация").click()
        page.locator("#auth-fullname").fill(name)
        page.locator("#auth-email").fill(username + "@example.org")
    page.locator("#auth-username").fill(username)
    page.locator("#auth-password").fill(password)
    page.locator('form button[type="submit"]').click()
    page.locator(".profile").wait_for()
    page.locator("main h1").first.wait_for()


def logout(page):
    page.locator(".profile").click()
    button(page, "Выйти").click()
    page.locator("#auth-username").wait_for()


@contextmanager
def workspace_refresh(page):
    # Уведомления приходят последними. Дожидаемся их перед reload и сменой сессии.
    with page.expect_response("**/api/notifications") as inbox:
        yield
    assert inbox.value.ok and isinstance(inbox.value.json(), list)


def section(page, path):
    page.locator(f'nav a[href="/{path}"]').click()
    page.wait_for_url(re.compile("/" + path + r"(?:\?.*)?$"))


def meter_row(page, serial):
    return page.get_by_test_id("meter-row").filter(has_text=serial)


def add_meter(page, serial, location, dials=False):
    page.get_by_test_id("add-meter-btn").click()
    page.get_by_test_id("meter-serial-input").fill(serial)
    page.get_by_test_id("meter-location-input").fill(location)
    if dials:
        page.locator("#meter-type").select_option("electricity")
        page.locator("#meter-display").select_option("multi_dial")
        expect(page.locator("#meter-scale")).to_have_value("4")
        expect(page.locator("#meter-dec")).to_have_value("0")
    else:
        expect(page.locator("#meter-scale")).to_have_value("5")
        expect(page.locator("#meter-dec")).to_have_value("3")
    page.get_by_test_id("meter-submit-btn").click()
    meter_row(page, serial).wait_for()


def history_export(page, name, expected):
    for title, extension in [("CSV", "csv"), ("Excel", "xlsx")]:
        with page.expect_download() as download:
            button(page, title).click()
        entry = download.value
        assert entry.suggested_filename.endswith("." + extension)
        path = OUT / f"{name}.{extension}"
        entry.save_as(path)
        if extension == "csv":
            with path.open(encoding="utf-8-sig", newline="") as stream:
                rows = list(csv.reader(stream, delimiter=";"))
        else:
            book = load_workbook(path, read_only=True)
            rows = list(book.active.values)
            book.close()
        assert len(rows) == expected + 1
        data = [dict(zip(rows[0], row)) for row in rows[1:]]
        corrected = next(r for r in data if r["Дата"] == "2026-03-08" and r["Заводской номер"] == "000123")
        assert [float(corrected[key]) for key in ["Распознано", "Показание", "Расход"]] == [125, 126, 16]
        assert corrected["Ручной ввод"] == "Да" and corrected["Единица"] == "м³"
        assert corrected["Комментарий"] == "Сверено по фото" and corrected["Аномалии"]


def check_camera_examples(page):
    """Проверяем автономную страницу, которую снимают с другого устройства."""
    page.goto((PHOTOS / "camera.html").as_uri())
    page.wait_for_function("Array.from(document.images).every(i => i.complete && i.naturalWidth)")
    for viewport in (DESKTOP, {"width": 320, "height": 700}):
        page.set_viewport_size(viewport)
        if viewport == DESKTOP:
            button(page, "1 января 2026").click()
        else:
            page.get_by_label("Выберите шкалу").select_option(index=0)
        expect(button(page, "Предыдущая шкала")).to_be_disabled()
        for i in range(7):
            if i:
                button(page, "Следующая шкала").click()
            expect(page.locator("output")).to_have_text(f"{i + 1} из 7")
            expect(page.locator("figure:visible")).to_have_count(1)
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        expect(button(page, "Следующая шкала")).to_be_disabled()
        button(page, "Только шкала").click()
        page.keyboard.press("ArrowLeft")
        expect(page.get_by_role("dialog").locator("img")).to_have_attribute("src", re.compile(r"glare\.jpg$"))
        page.keyboard.press("Escape")
        expect(page.get_by_role("dialog")).to_have_count(0)
    page.emulate_media(media="print")
    expect(page.locator("figure:visible")).to_have_count(7)
    page.context.close()
    print("Офлайн-страница, семь шкал и режим печати проверены.", flush=True)


def check_recovery(page, origin):
    # Только первый запрос подменяем ошибкой. Дальше нужен настоящий API.
    def offline(route):
        expect(page.get_by_text("Проверяем вход…")).to_be_visible()
        snap(page, "loading")
        route.fulfill(status=503, json={"error": {"message": "Сервер недоступен"}})

    page.route("**/api/auth/me", offline, times=1)
    page.goto(origin)
    expect(page.get_by_role("alert")).to_contain_text("соединение")
    snap(page, "connection-error")
    button(page, "Повторить").click()
    page.locator("#auth-username").wait_for()
    snap(page, "login")
    assert not page.locator('[data-demo="true"]').count()


def check_directory(page):
    section(page, "meters")
    add_meter(page, "000123", "Лесная, д. 7 · кухня")
    add_meter(page, "004815", "Лесная, д. 7 · щитовая", dials=True)
    add_meter(page, "000200", "Лесная, д. 7 · ванная")
    add_meter(page, "009000", "Временный прибор")
    expect(page.get_by_test_id("meter-row")).to_have_count(4)
    meter_row(page, "000123").get_by_test_id("edit-meter-btn").click()
    page.get_by_test_id("meter-location-input").fill("Лесная, д. 7 · кухня, холодная вода")
    page.get_by_test_id("meter-submit-btn").click()
    expect(meter_row(page, "000123")).to_contain_text("холодная вода")
    meter_row(page, "009000").get_by_test_id("delete-meter-btn").click()
    button(page.get_by_role("dialog"), "Удалить").click()
    expect(page.get_by_test_id("meter-row")).to_have_count(3)
    snap(page, "directory")
    search = page.get_by_label("Поиск приборов")
    search.fill("004815")
    expect(page.get_by_test_id("meter-row")).to_have_count(1)
    search.fill("")
    meter_row(page, "000123").get_by_label("Снять показания").click()
    button(page, "Закрыть камеру").click()
    print("Справочник, оба ресурса, правка, удаление и поиск прошли проверку.", flush=True)


def check_lost_response(page):
    """Сервер уже принял замер. Вкладка получила обрыв сети вместо подтверждения."""
    original = {}

    def lose(route):
        assert route.request.method == "POST"
        response = route.fetch()
        assert response.status == 201
        original.update(body=route.request.post_data_json, saved=response.json())
        route.abort("failed")

    page.route("**/api/readings", lose, times=1)
    page.locator('.scanner button[type="submit"]').click()
    retry = button(page, "Повторить отправку")
    expect(retry).to_be_enabled()
    expect(page.locator('.scanner [role="alert"]')).to_contain_text("второй записи не будет")
    snap(page, "unconfirmed", full=True)
    page.set_viewport_size(PHONE)
    retry.scroll_into_view_if_needed()
    snap(page, "unconfirmed-mobile")
    page.set_viewport_size(DESKTOP)
    # Обновляем рабочие данные между попытками. У прибора уже есть первый замер.
    section(page, "meters")
    meter_row(page, "000200").get_by_test_id("edit-meter-btn").click()
    with page.expect_response(lambda r: r.url.endswith("/api/readings") and r.request.method == "GET") as data:
        page.get_by_test_id("meter-submit-btn").click()
    assert [row["id"] for row in data.value.json()] == [original["saved"]["id"]]
    expect(meter_row(page, "000123").get_by_label("В архив")).to_be_visible()
    section(page, "scan")
    with page.expect_response(lambda r: r.url.endswith("/api/readings") and r.request.method == "POST") as replay:
        retry.click()
    assert replay.value.request.post_data_json == original["body"]
    assert replay.value.status == 200 and replay.value.json()["id"] == original["saved"]["id"]
    print("Ответ 201 потерян. После обновления списка тот же запрос вернул 200 и прежний ID.", flush=True)
    return original["saved"]


def check_batch(page):
    field = page.locator("#reading-value")
    day = page.locator("#reading-date")
    files = [PHOTOS / f"water-{i}.jpg" for i in [100, 110, 125]]
    page.locator('.scanner input[type="file"]').set_input_files(files)
    expect(button(page, "Фото 3")).to_be_visible()
    for i, date in enumerate(["2026-01-01", "2026-01-31", "2026-03-08"]):
        button(page, f"Фото {i+1}").click()
        day.fill(date)
    button(page, "Фото 1").click()
    for i, number in enumerate([100, 110, 125]):
        expect(field).to_have_value(f"{number},000", timeout=42000)
        if i == 0:
            snap(page, "batch")
        if i == 2:
            field.fill("126,000")
            page.locator("#reading-comment").fill("Сверено по фото")
            field.blur()
            expect(page.locator(".original")).to_contain_text("125,000")
            snap(page, "correction")
        if i == 0:
            saved = check_lost_response(page)
        else:
            with page.expect_response(lambda r: r.url.endswith("/api/readings") and r.request.method == "POST") as response:
                page.locator('.scanner button[type="submit"]').click()
            assert response.value.status == 201
            saved = response.value.json()
        assert saved["recognized_value"] == number and saved["is_manual_override"] == (i == 2)
        assert saved["reading_date"].startswith(["2026-01-01", "2026-01-31", "2026-03-08"][i])
    assert saved["final_value"] == 126 and saved["consumption_delta"] == 16
    assert {a["anomaly_type"] for a in saved["anomalies"]} == {"consumption_spike", "period_too_long"}
    print("Три снимка → 100, 110, 125 → 126. Сервер вернул расход 16 и две аномалии.", flush=True)


def check_history(page):
    rows = page.locator(".history-data tbody tr")
    expect(rows).to_have_count(3)
    expect(rows.first).to_contain_text("126,000")
    expect(rows.first).to_contain_text("125,000")
    page.get_by_role("img", name="Динамика потребления").wait_for()
    page.locator(".consumption-chart svg").first.wait_for()
    snap(page, "history", full=True)
    bars = page.get_by_role("button", name=re.compile("^Открыть замер"))
    expect(bars).to_have_count(2)
    expect(bars.first).to_have_accessible_name(re.compile(r"31\.01\.2026.*10,000 м³"))
    expect(bars.last).to_have_accessible_name(re.compile(r"08\.03\.2026.*16,000 м³.*отклонение"))
    bars.last.focus()
    page.keyboard.press("ArrowLeft")
    expect(bars.first).to_be_focused()
    page.keyboard.press("Enter")
    expect(rows.nth(1)).to_be_focused()
    expect(rows.nth(1)).to_have_attribute("aria-current", "true")
    page.set_viewport_size({"width": 320, "height": 718})
    bars.last.click()
    expect(rows.first).to_be_focused()
    expect(rows.first).to_be_in_viewport()
    page.evaluate("window.scrollTo(0, 0)")
    snap(page, "chart-mobile")
    page.set_viewport_size(DESKTOP)
    button(page, "Сверить с фото за 08.03.2026").click()
    photo = page.locator(".reading-image img")
    expect(photo).to_be_visible()
    assert photo.evaluate("img => img.complete && img.naturalWidth > 100")
    expect(page.locator(".photo-comparison")).to_contain_text("126,000")
    snap(page, "photo")
    button(page, "Увеличить фото").click()
    expect(button(page, "Уменьшить фото")).to_be_visible()
    page.keyboard.press("Escape")
    page.get_by_role("dialog").wait_for(state="hidden")
    expect(page.locator(".bell")).to_have_attribute("aria-label", re.compile("непрочитанных 2$"))
    page.locator(".bell").click()
    alerts = page.locator(".alerts")
    spike = alerts.get_by_role("button", name=re.compile("Рост расхода"))
    expect(alerts).to_contain_text("Долгий перерыв")
    expect(spike).to_contain_text("Замер 08.03.2026 · 126,000 м³")
    snap(page, "notifications")
    spike.click()
    expect(page).to_have_url(re.compile(r"/history\?meterId=\d+&readingId=\d+"))
    selected = page.locator(".history-data [aria-current=true]")
    expect(selected).to_be_focused()
    expect(selected).to_contain_text("08.03.2026")
    expect(selected).to_be_in_viewport()
    snap(page, "from-notification")
    expect(page.locator(".bell")).to_have_attribute("aria-label", re.compile("непрочитанных 1$"))
    page.locator(".bell").click()
    button(page, "Отметить все как прочитанные").click()
    expect(page.locator(".bell")).to_have_attribute("aria-label", re.compile("непрочитанных 0$"))
    page.keyboard.press("Escape")
    history_export(page, "meter", 3)
    button(rows.first, "Отправить").click()
    expect(page.get_by_role("dialog")).to_contain_text("126,000")
    with workspace_refresh(page), page.expect_response(re.compile(r"/billing\?mode=external$")) as response:
        button(page, "Передать").click()
    assert response.value.ok and response.value.json()["status_code"] == 201
    expect(rows.first).to_contain_text("Передано")
    page.reload()
    expect(rows.first).to_contain_text("Передано")
    print("История, фото, график, уведомления, CSV, Excel и передача по HTTP проверены.", flush=True)


def open_scan(page, serial, *, camera=False):
    section(page, "meters")
    meter_row(page, serial).get_by_label("Снять показания").click()
    expect(page.locator(".scanner .meter-switch")).to_contain_text(serial)
    if not camera:
        button(page, "Закрыть камеру").click()


def check_crop_handles(page):
    """Углы узкой рамки должны двигать выбранную границу, даже если ручки рядом."""
    button(page, "Выделить шкалу").click()
    box = page.locator(".crop-box")
    expect(box).to_be_visible()
    page.locator(".crop-dialog").evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
    photo = page.locator(".crop-photo")
    photo.scroll_into_view_if_needed()
    frame = photo.bounding_box()

    def drag(x, y, dx, dy):
        bounds = box.bounding_box()
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + dx, y + dy, steps=4)
        page.mouse.up()
        # В WebKit React может перерисовать рамку уже после события pointerup.
        page.wait_for_function("""old => {
            const r = document.querySelector('.crop-box').getBoundingClientRect()
            return Math.abs(r.y - old.y) > 1 || Math.abs(r.height - old.height) > 1
        }""", arg=bounds)
        page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")

    # Начинаем выделение на свободном месте над исходной рамкой.
    drag(frame["x"] + frame["width"] * .2, frame["y"] + frame["height"] * .19,
         frame["width"] * .6, 15)
    before = box.bounding_box()
    assert 13 <= before["height"] <= 17, before
    for grip in page.locator(".crop-grip").all():
        # Учитываем реальную область попадания, включая перекрытие соседним углом.
        assert grip.evaluate("""g => {
            const r = g.getBoundingClientRect()
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === g
        }"""), grip.get_attribute("aria-label")
    corner = page.locator('[data-grip="lt"]').bounding_box()
    drag(corner["x"] + corner["width"] / 2, corner["y"] + corner["height"] / 2, -7, -11)
    after = box.bounding_box()
    assert abs(after["y"] - before["y"] + 11) < 1.5
    assert abs(after["y"] + after["height"] - before["y"] - before["height"]) < 1.5
    # Переносим рамку на табло, не меняя размеры выделения.
    x, y = after["x"] + after["width"] / 2, after["y"] + after["height"] / 2
    desired_y = frame["y"] + frame["height"] * .365
    drag(x, y, 0, desired_y - y)
    moved = box.bounding_box()
    assert abs(moved["y"] + moved["height"] / 2 - desired_y) < 1.5
    assert abs(moved["height"] - after["height"]) < 1
    snap(page, "crop-small")
    # Вблизи видны те же разряды. Видимый размер вырос, координаты для JPEG прежние.
    dimensions = page.locator("#crop-size")
    source = dimensions.text_content()
    button(page, "Приблизить").click()
    expect(button(page, "Весь кадр")).to_be_visible()
    page.wait_for_function(
        "width => document.querySelector('.crop-box').getBoundingClientRect().width > width * 1.2",
        arg=moved["width"],
    )
    expect(dimensions).to_have_text(source)
    snap(page, "crop-close")
    button(page, "Весь кадр").click()
    expect(button(page, "Приблизить")).to_be_visible()
    expect(dimensions).to_have_text(source)
    assert abs(box.bounding_box()["width"] - moved["width"]) < 1
    button(page, "Отмена").click()
    expect(box).to_have_count(0)


def check_transition(page):
    open_scan(page, "000200")
    field = page.locator("#reading-value")
    save = button(page, "Сохранить показание")
    hint = page.get_by_role("img", name=re.compile("Разряды слева направо"))
    for offset, display, marker, value in [(12, "00090,305", "5", "90,305"), (18, "00090,30?", "?", "")]:
        page.locator('.scanner input[type="file"]').set_input_files({
            "name": "drum.jpg", "mimeType": "image/jpeg", "buffer": rolling_counter(offset)
        })
        expect(hint).to_have_text(display, timeout=42000)
        expect(hint.locator("mark")).to_have_text(marker)
        expect(field).to_have_value(value)
        if value:
            expect(save).to_be_enabled()
            snap(page, "digit-hint")
        else:
            expect(save).to_be_disabled()
        page.set_viewport_size(PHONE)
        page.evaluate("window.scrollTo(0, 0)")
        snap(page, "digit-hint-mobile" if value else "partial-mobile")
        expect(hint).to_be_in_viewport()
        page.set_viewport_size({"width": 320, "height": 700})
        button(page, "Тёмная тема").click()
        snap(page, "digit-hint-dark" if value else "partial-dark")
        expect(hint).to_be_in_viewport()
        button(page, "Светлая тема").click()
        if not value:
            check_crop_handles(page)
            expect(field).to_have_value("")
            expect(hint).to_have_text(display)
        field.fill("90,306")
        expect(save).to_be_enabled()
        expect(hint).to_have_text(display)
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        expect(save).to_be_in_viewport(ratio=1)
        save.click(trial=True)
        page.set_viewport_size(DESKTOP)
        button(page, "Убрать снимок").click()
        expect(hint).to_have_count(0)
    print("Барабан между 5 и 6. Проверены подсказка, пустое поле и ручная правка.", flush=True)


def check_dials_and_rejection(page):
    open_scan(page, "004815")
    upload = page.locator('.scanner input[type="file"]')
    upload.set_input_files(PHOTOS / "power-dials-1346.jpg")
    value = page.locator("#reading-value")
    expect(value).to_have_value("1346", timeout=42000)
    page.locator("#reading-date").fill("2026-03-15")
    snap(page, "dials")
    button(page, "Сохранить показание").click()
    expect(page.locator(".history-data tbody tr")).to_have_count(1)
    open_scan(page, "000123")
    upload.set_input_files(PHOTOS / "glare.jpg")
    page.locator(".result .notice").wait_for(timeout=42000)
    expect(value).to_have_value("")
    expect(value).to_be_enabled()
    snap(page, "unreadable")
    value.fill("8")
    page.locator("#reading-date").fill("2026-04-08")
    expect(page.get_by_role("alert")).to_contain_text("меньше")
    save = button(page, "Сохранить показание")
    expect(save).to_be_disabled()
    page.get_by_role("checkbox").check()
    expect(save).to_be_disabled()
    page.locator("#reading-comment").fill("Замена прибора")
    expect(save).to_be_enabled()
    snap(page, "decrease")
    button(page, "Убрать снимок").click()
    section(page, "")
    page.get_by_label("Месяц обхода", exact=True).select_option("2026-03")
    expect(page.locator("a.meter-row")).to_have_count(3)
    expect(page.locator("a.meter-row .status.check > span > span")).to_have_text(["Расход вырос на 60%", "Интервал 36 дн."])
    snap(page, "desktop")
    page.get_by_role("button", name=re.compile("На проверку")).click()
    expect(page.locator("a.meter-row")).to_have_count(1)
    expect(page.locator("a.meter-row")).to_contain_text("000123")
    print("Стрелки 1346, отказ при блике, блокировка снижения и фильтр проверены.", flush=True)


def check_mobile(page, origin, password, engine="chromium"):
    page.goto(origin)
    profile(page, "meter.reader", password)
    snap(page, "mobile")
    page.set_viewport_size({"width": 320, "height": 700})
    snap(page, "compact")
    button(page, "Тёмная тема").click()
    snap(page, "compact-dark")
    button(page, "Светлая тема").click()
    page.set_viewport_size(PHONE)
    section(page, "meters")
    meter_row(page, "000123").get_by_label("История").click()
    page.locator(".consumption-chart svg").first.wait_for()
    expect(page.locator(".history-data tbody tr")).to_have_count(3)
    snap(page, "mobile-history")
    page.locator(".bell").tap()
    pause = page.locator(".alerts").get_by_role("button", name=re.compile("Долгий перерыв"))
    expect(pause).to_contain_text("Замер 08.03.2026 · 126,000 м³")
    snap(page, "mobile-notifications")
    pause.tap()
    selected = page.locator(".history-data [aria-current=true]")
    expect(selected).to_be_focused()
    expect(selected).to_contain_text("08.03.2026")
    expect(selected).to_be_in_viewport()
    snap(page, "mobile-from-notification")
    open_scan(page, "000200", camera=True)
    assert page.evaluate("window.isSecureContext && Boolean(navigator.mediaDevices)")
    button(page, "Закрыть камеру").click()
    snap(page, "mobile-scan")
    button(page, "Сфотографировать").click()
    if engine == "webkit":
        expect(page.locator(".camera-error")).to_contain_text("Камера недоступна")
        snap(page, "camera-fallback")
        fallback = page.get_by_role("dialog").locator("input[capture=environment]")
        fallback.set_input_files(PHOTOS / "water-100.jpg")
    else:
        expect(button(page, "Сделать снимок")).to_be_enabled(timeout=15000)
        snap(page, "camera")
        track = page.locator("video").evaluate_handle("v => v.srcObject.getVideoTracks()[0]")
        button(page, "Сделать снимок").click()
        page.wait_for_function("t => t.readyState === 'ended'", arg=track)
    expect(page.locator("#reading-value")).to_have_value("100,000", timeout=42000)
    page.locator("#reading-date").fill("2026-03-18")
    page.locator("#reading-date").blur()
    snap(page, "mobile-review")
    with workspace_refresh(page):
        button(page, "Сохранить показание").click()
    expect(page.locator(".history-data tbody tr")).to_have_count(1)
    page.locator("button.bell").wait_for()
    source = {"chromium": "камера Y4M", "firefox": "поток из canvas", "webkit": "поле capture=environment"}
    print(f"HTTPS, {source[engine]} → OCR → 100,000 м³.", flush=True)

    # Эмуляция отказа в разрешении камеры происходит отдельно от настоящего захвата.
    page.reload()
    page.evaluate("""Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        value: async () => { throw new DOMException('Denied', 'NotAllowedError') }
    })""")
    open_scan(page, "000200", camera=True)
    expect(page.locator(".camera-error")).to_contain_text("Браузер запретил")
    snap(page, "camera-denied")
    button(page, "Закрыть камеру").click()
    button(page, "Тёмная тема").click()
    snap(page, "mobile-scan-dark")
    button(page, "Светлая тема").click()
    section(page, "meters")
    meter_row(page, "000200").get_by_test_id("delete-meter-btn").click()
    button(page.get_by_role("dialog"), "В архив").click()
    expect(page.get_by_test_id("meter-row")).to_have_count(2)
    page.locator('a[href="/meters?archive=1"]').click()
    meter_row(page, "000200").get_by_label("История").click()
    expect(page.locator(".history-data tbody tr")).to_have_count(1)
    expect(page.locator(".history-data")).to_contain_text("100,000")
    expect(button(page, "Отправить")).to_have_count(0)
    print("Тёмная тема, отказ в доступе к камере и история в архиве проверены.", flush=True)


def check_admin(page, secondary, origin, password, first_password):
    secondary.goto(origin)
    profile(secondary, "review.user", first_password, "Андрей Петров")
    page.goto(origin)
    profile(page, "admin", password)
    section(page, "admin")
    table = page.locator(".user-data")
    user = table.locator("tr").filter(has_text="@review.user")
    expect(user).to_contain_text("Обходчик")
    snap(page, "admin", full=True)
    for action, expected in [("Сменить роль", "Администратор"), ("Сменить роль", "Обходчик"),
                             ("Блокировать", "Заблокирован"), ("Разблокировать", "Активен")]:
        button(user, action).click()
        button(page.get_by_role("dialog"), "Подтвердить").click()
        expect(user).to_contain_text(expected)
        if expected == "Администратор":
            logout(secondary)
            profile(secondary, "review.user", first_password)
            section(secondary, "admin")
            expect(secondary.locator(".user-data tbody tr")).to_have_count(3)
        elif expected == "Обходчик":
            secondary.reload()
            expect(secondary.locator("nav a[href='/admin']")).to_have_count(0)
            expect(secondary.locator("main")).to_contain_text("Добавить прибор")
        elif expected == "Заблокирован":
            secondary.reload()
            expect(secondary.locator("#auth-username")).to_be_visible()
    report = page.get_by_role("group", name="Раздел управления")
    report.get_by_role("button", name=re.compile("Показания")).click()
    rows = page.locator(".report-table tbody tr")
    expect(rows).to_have_count(5)
    page.get_by_text("Только с аномалиями").click()
    expect(rows).to_have_count(1)
    snap(page, "summary", full=True)
    count = page.locator(".summary dl div").filter(has_text="Аномалии").locator("dd")
    expect(count).to_have_text("2")
    for growth, days, anomalies in [("60", "35", "1"), ("60", "36", "0"), ("50", "35", "2")]:
        page.locator("#cfg-growth").fill(growth)
        page.locator("#cfg-max-days").fill(days)
        button(page, "Сохранить и пересчитать").click()
        expect(count).to_have_text(anomalies)
    history_export(page, "summary", 5)
    report.get_by_role("button", name=re.compile("Биллинг")).click()
    expect(page.locator(".billing-data")).to_contain_text("HTTP 201")
    snap(page, "billing", full=True)
    page.set_viewport_size(PHONE)
    snap(page, "admin-phone")
    section(page, "meters")
    meter_row(page, "004815").get_by_test_id("edit-meter-btn").click()
    expect(page.locator("#meter-scale")).to_be_disabled()
    page.get_by_test_id("meter-location-input").fill("Лесная, д. 7 · электрощитовая")
    with workspace_refresh(page):
        page.get_by_test_id("meter-submit-btn").click()
    expect(meter_row(page, "004815")).to_contain_text("электрощитовая")
    page.context.clear_cookies()
    section(page, "admin")
    expect(page.locator("#auth-username")).to_be_visible()
    print("Роли, блокировка, пересчёт 2 → 1 → 0 → 2, отчёт на 5 строк и журнал проверены.", flush=True)


def walkthrough(directory, origin, admin_password, *, engine="chromium"):
    password = secrets.token_urlsafe(14)
    OUT.mkdir(exist_ok=True, parents=True)
    expect.set_options(timeout=12000)
    with sync_playwright() as pw:
        if engine == "chromium":
            browser = pw.chromium.launch(args=[
                "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
                f"--use-file-for-fake-video-capture={camera_sample(directory)}",
            ])
        else:
            browser = {"firefox": pw.firefox, "webkit": pw.webkit}[engine].launch()
        print(f"{engine} {browser.version}", flush=True)
        errors = []

        def page_for(mobile=False):
            ctx = browser.new_context(viewport=PHONE if mobile else DESKTOP, has_touch=mobile,
                                      is_mobile=mobile and engine != "firefox",
                                      locale="ru-RU", timezone_id="Europe/Moscow", ignore_https_errors=True)
            ctx.on("weberror", lambda problem: errors.append(str(problem.error)))
            if engine != "chromium":
                ctx.add_init_script(simulated_media(engine))
            page = ctx.new_page()
            page.set_default_timeout(12000)
            return page

        try:
            check_camera_examples(page_for())
            page = page_for()
            check_recovery(page, origin)
            profile(page, "meter.reader", password, "Марина Петрова")
            snap(page, "empty")
            logout(page)
            profile(page, "meter.reader", password)
            check_directory(page)
            # Страница уже открыта. Во время обновления сервера новые файлы JS
            # могут быть недоступны. После записи должны остаться и таблица, и график.
            page.route("**/assets/*.js", lambda route: route.abort())
            check_batch(page)
            expect(page.locator(".history-data tbody tr")).to_have_count(3)
            page.get_by_role("img", name="Динамика потребления").wait_for()
            page.unroute("**/assets/*.js")
            check_history(page)
            check_transition(page)
            check_dials_and_rejection(page)
            mobile = page_for(True)
            check_mobile(mobile, origin, password, engine)
            check_admin(page_for(), page_for(), origin, admin_password, password)
            assert not errors, errors
            print(f"Исключений JavaScript нет. Снимки и выгрузки сохранены в {OUT.relative_to(ROOT)}.")
        except Exception:
            for index, context in enumerate(browser.contexts):
                for page in context.pages:
                    if not page.is_closed():
                        try:
                            page.screenshot(path=OUT / f"failed-{index}.png", timeout=3500)
                        except (PlaywrightError, OSError) as exc:
                            # Вкладка могла зависнуть. Сохраняем исходную ошибку сценария.
                            print(f"Не удалось сохранить снимок окна {index} ({type(exc).__name__}).")
            if errors:
                print(errors)
            raise
        finally:
            for context in browser.contexts:
                context.close()
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", choices=("chromium", "firefox", "webkit"), default="chromium")
    args = parser.parse_args()
    if args.browser != "chromium":
        OUT = OUT / args.browser
    with TemporaryDirectory(prefix="otschet-qa-") as work:
        with temporary_server(Path(work)) as (url, password):
            walkthrough(Path(work), url, password, engine=args.browser)
