"""FE-04/05. Повреждённое фото в очереди и конфликт двух форм на одном приборе."""
import argparse
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

import check_browser as qa

SERIAL = "001301"


def submit(page, expected=201):
    with qa.workspace_refresh(page):
        with page.expect_response(lambda r: r.url.endswith("/api/readings") and r.request.method == "POST") as sent:
            page.locator(".scanner button[type=submit]").click()
    response = sent.value
    assert response.status == expected, response.status
    return response.json(), response.request.post_data_json


def fill(page, value, day, comment):
    page.locator("#reading-date").fill(day)
    page.locator("#reading-value").fill(value)
    page.locator("#reading-comment").fill(comment)
    page.locator("#reading-comment").blur()


def check_fields(page, value, day, comment):
    expect(page.locator("#reading-value")).to_have_value(value)
    expect(page.locator("#reading-date")).to_have_value(day)
    expect(page.locator("#reading-comment")).to_have_value(comment)


def check_queue(owner, work):
    qa.section(owner, "meters")
    qa.add_meter(owner, SERIAL, "Ввод, холодная вода")
    qa.add_meter(owner, "001302", "Ввод, горячая вода")
    qa.open_scan(owner, SERIAL)
    bad = work / "broken.jpg"
    bad.write_bytes(b"Not a meter photograph.")
    statuses = []

    def observe(response):
        if response.url.endswith("/api/recognitions"):
            statuses.append(response.status)

    owner.on("response", observe)
    upload = owner.locator(".scanner input[type=file]")
    upload.set_input_files([qa.PHOTOS / "water-100.jpg", bad, qa.PHOTOS / "water-110.jpg"])
    value = owner.locator("#reading-value")
    expect(value).to_have_value("100,000", timeout=42000)
    owner.locator("#reading-date").fill("2026-01-01")
    qa.button(owner, "Фото 3").click()
    expect(value).to_have_value("110,000", timeout=42000)
    assert statuses == [201, 415, 201], statuses
    third = ("112,000", "2026-01-31", "Третье фото, правка")
    fill(owner, *third)
    qa.section(owner, "meters")
    qa.meter_row(owner, "001302").get_by_label("Снять показания").click()
    owner.get_by_role("link", name="Вернуться к черновику").click()
    expect(owner.locator(".scanner .meter-switch")).to_contain_text(SERIAL)
    qa.button(owner, "Фото 3").click()
    check_fields(owner, *third)
    expect(owner.locator(".original")).to_contain_text("110,000")
    qa.button(owner, "Фото 1").click()
    expect(owner.locator("#reading-date")).to_have_value("2026-01-01")
    first, _ = submit(owner)
    assert first["final_value"] == 100

    # После сохранения первого снимка его место занимает нечитаемый файл.
    qa.button(owner, "Фото 1").click()
    expect(owner.locator(".unreadable-photo")).to_have_text(bad.name)
    expect(owner.locator(".result")).to_contain_text("Не удалось открыть фото")
    expect(owner.locator(".scanner button[type=submit]")).to_be_disabled()
    expect(qa.button(owner, "Увеличить снимок")).to_have_count(0)
    expect(qa.button(owner, "Выделить шкалу")).to_have_count(0)
    qa.snap(owner, "queue-error")
    owner.set_viewport_size(qa.DESKTOP)
    qa.snap(owner, "queue-error-desktop")
    owner.set_viewport_size({"width": 320, "height": 650})
    qa.snap(owner, "queue-error-small")
    owner.set_viewport_size(qa.PHONE)
    owner.locator("#reading-date").fill("2026-01-15")
    owner.locator("#reading-comment").fill("Вторая проверка")
    upload.set_input_files(qa.PHOTOS / "water-100.jpg")
    expect(value).to_have_value("100,000", timeout=42000)
    check_fields(owner, "100,000", "2026-01-15", "Вторая проверка")
    expect(qa.button(owner, "Фото 2")).to_be_visible()
    expect(qa.button(owner, "Увеличить снимок")).to_be_visible()
    expect(owner.locator(".unreadable-photo")).to_have_count(0)
    qa.button(owner, "Убрать снимок").click()
    check_fields(owner, *third)
    assert statuses == [201, 415, 201, 201], statuses
    print("Один файл заменён. Дата, комментарий и соседние показания сохранились.", flush=True)
    return first


def check_conflict(owner, admin, first):
    qa.open_scan(admin, SERIAL)
    admin.locator(".scanner input[type=file]").set_input_files(qa.PHOTOS / "water-125.jpg")
    expect(admin.locator("#reading-value")).to_have_value("125,000", timeout=42000)
    edit = ("126,000", "2026-03-08", "Выезд администратора")
    fill(admin, *edit)
    expect(admin.locator(".prior")).to_contain_text("100,000")
    second, _ = submit(owner)
    assert second["final_value"] == 112 and second["recognized_value"] == 110 and second["is_manual_override"]
    conflict, old = submit(admin, 409)
    assert conflict["error"]["code"] == "stale_previous"
    expect(admin.locator(".prior")).to_contain_text("112,000")
    expect(admin.locator(".prior")).to_contain_text("+14,000")
    check_fields(admin, *edit)
    expect(admin.locator(".original")).to_contain_text("125,000")
    expect(admin.locator(".scanner")).to_contain_text("История изменилась")
    qa.snap(admin, "stale-reading")
    last, new = submit(admin)
    assert last["final_value"] == 126 and last["manual_comment"] == edit[2] and last["consumption_delta"] == 14
    assert old["request_id"] != new["request_id"] and old["recognition_id"] == new["recognition_id"]
    assert old["previous_reading_id"] == first["id"] and new["previous_reading_id"] == second["id"]
    expect(admin.locator(".history-data tbody tr")).to_have_count(3)
    owner.reload()
    expect(owner.locator(".history-data tbody tr")).to_have_count(3)
    print("После конфликта 409 расход пересчитан с 26 до 14 м³. В истории три записи.", flush=True)


def run(browser, origin, password, work, engine):
    errors = []

    def profile_page(mobile=False):
        page = browser.new_page(viewport=qa.PHONE if mobile else qa.DESKTOP, has_touch=mobile,
                                is_mobile=mobile and engine != "firefox", locale="ru-RU",
                                timezone_id="Europe/Moscow", ignore_https_errors=True)
        page.on("pageerror", lambda error: errors.append(str(error)))
        # Камера закрывается сразу. Тест использует только файлы из examples.
        page.add_init_script(qa.simulated_media("webkit"))
        page.goto(origin)
        return page

    owner = profile_page(True)
    qa.profile(owner, "queue.owner", secrets.token_urlsafe(16), "Проверка очереди")
    first = check_queue(owner, work)
    admin = profile_page()
    qa.profile(admin, "admin", password)
    check_conflict(owner, admin, first)
    assert not errors, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", choices=("chromium", "firefox", "webkit"), default="chromium")
    engine = parser.parse_args().browser
    if engine != "chromium":
        qa.OUT = qa.OUT / engine
    qa.OUT.mkdir(exist_ok=True, parents=True)
    expect.set_options(timeout=12000)
    with TemporaryDirectory(prefix="otschet-queue-") as directory, sync_playwright() as pw:
        with qa.temporary_server(Path(directory), expected_receipts=0) as (origin, password):
            with getattr(pw, engine).launch() as browser:
                print(f"{engine} {browser.version}", flush=True)
                run(browser, origin, password, Path(directory), engine)
