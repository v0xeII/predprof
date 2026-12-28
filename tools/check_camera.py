"""Проверка съёмки учебных шкал при разной ориентации экрана и камеры. Нужна сборка для API."""
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from check_browser import (
    DESKTOP, add_meter, button, camera_sample, open_scan, profile, section, temporary_server,
)


# Имя файла, тип шкалы и точное значение в форме. На двух снимках нужен отказ.
SAMPLES = (
    ("water-100", False, "100,000"),
    ("water-110", False, "110,000"),
    ("water-125", False, "125,000"),
    ("water-two-colors", False, "157,827"),
    ("power-dials-1346", True, "1346"),
    ("glare", False, None),
    ("dial-boundary", True, None),
)
# Размеры окна, ширина приборов в кадре (барабаны и стрелки) и разрешение камеры.
# В кадр входят все барабаны либо все циферблаты вместе с ободками.
VIEWS = (
    (390, 844, 470, 370, (1920, 1080)),
    (844, 390, 1460, 1140, (1920, 1080)),
    (320, 620, 528, 412, (1920, 1080)),
    (568, 320, 1600, 1250, (1920, 1080)),
    (390, 844, 836, 658, (1080, 1920)),
    (320, 620, 626, 488, (720, 1280)),
)


def prepare(pw, origin):
    with pw.chromium.launch() as browser:
        page = browser.new_page(viewport=DESKTOP, locale="ru-RU", ignore_https_errors=True)
        page.goto(origin)
        profile(page, "test.viewer", secrets.token_urlsafe(16), "Проверка камеры")
        section(page, "meters")
        add_meter(page, "000337", "Учебный водомер")
        add_meter(page, "000481", "Учебный электросчётчик", dials=True)
        return page.context.storage_state()


def check(pw, directory, origin, storage, view, sample):
    width, height, water_width, dial_width, sensor = view
    key, dial, expected = sample
    video = camera_sample(directory, key + ".jpg", width=dial_width if dial else water_width,
                          dial=dial, sensor=sensor)
    with pw.chromium.launch(args=[
        "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        f"--use-file-for-fake-video-capture={video}",
    ]) as browser:
        page = browser.new_page(
            viewport={"width": width, "height": height}, is_mobile=True, has_touch=True,
            locale="ru-RU", timezone_id="Europe/Moscow", ignore_https_errors=True, storage_state=storage,
        )
        errors = []
        requests = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.on("request", lambda request: requests.append(request.url) if request.url.endswith("/api/recognitions") else None)
        page.set_default_timeout(12000)
        page.goto(origin)
        open_scan(page, "000481" if dial else "000337", camera=True)
        shutter = button(page, "Сделать снимок")
        expect(shutter).to_be_enabled(timeout=15000)
        playback = page.locator("video")
        page.wait_for_function("document.querySelector('video').currentTime > 0.1")
        if key == "water-100":
            # Эмулируем потерю источника после первого кадра. В Chromium при stop()
            # поток сообщает inactive, даже если сама дорожка не посылает ended.
            playback.evaluate("v => v.srcObject.getVideoTracks()[0].stop()")
            expect(page.locator(".camera-error")).to_contain_text("Связь с камерой потеряна")
            expect(shutter).to_have_count(0)
            expect(page.locator(".camera-error input[multiple]")).to_have_count(1)
            assert not requests, "После обрыва камеры на распознавание ушёл пустой кадр"
            button(page, "Включить снова").tap()
            expect(shutter).to_be_enabled(timeout=15000)
            page.wait_for_function("document.querySelector('video').currentTime > 0.1")
        sw, sh, cw, ch = playback.evaluate("v => [v.videoWidth, v.videoHeight, v.clientWidth, v.clientHeight]")
        assert (sw, sh) == sensor, f"Браузер изменил размер потока с {sensor} до {(sw, sh)}"
        track = playback.evaluate_handle("video => video.srcObject.getVideoTracks()[0]")
        frame = page.locator(".camera-frame").bounding_box()
        assert shutter.bounding_box()["y"] >= frame["y"] + frame["height"], "Кнопка закрывает шкалу"
        with page.expect_response("**/api/recognitions", timeout=42000) as response:
            shutter.tap()
        assert response.value.status == 201
        assert len(requests) == 1, "На одно нажатие затвора нужен ровно один запрос OCR"
        page.wait_for_function("track => track.readyState === 'ended'", arg=track)
        size = page.locator(".preview img").evaluate(
            "async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight] }"
        )
        scale = min(sw / cw, sh / ch)
        assert all(abs(n - frame[axis] * scale) <= .51 for n, axis in zip(size, ("width", "height"))), size
        field = page.locator("#reading-value")
        if expected is not None:
            expect(field).to_have_value(expected)
        else:
            expect(page.locator(".result .notice")).to_be_visible()
            expect(field).to_have_value("")
        assert not errors, errors
        print(f"Окно {width} × {height}, камера {sw} × {sh}, JPEG {size[0]} × {size[1]}, "
              f"{key} — {expected or 'ручная проверка'}", flush=True)


def main():
    with TemporaryDirectory(prefix="otschet-camera-") as work, sync_playwright() as pw:
        directory = Path(work)
        # Снимки остаются черновиками. Передач в биллинг быть не должно.
        with temporary_server(directory, expected_receipts=0) as (origin, _):
            storage = prepare(pw, origin)
            for view in VIEWS:
                for sample in SAMPLES:
                    check(pw, directory, origin, storage, view, sample)
    print(f"Проверено кадров — {len(VIEWS) * len(SAMPLES)}. Передач в биллинг нет.")


if __name__ == "__main__":
    main()
