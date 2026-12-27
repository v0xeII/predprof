"""Проверки отчёта INS-01 на вымышленных журналах во временном каталоге."""
import hashlib
import os
import sys
import tempfile
import unittest
from pathlib import Path

import check_installation as proof

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import generate


class ContractChecks(unittest.TestCase):
    def test_contract_matches_dispatcher(self):
        self.assertEqual(set(proof.MODELS), set(generate.MODELS))
        self.assertEqual(list(proof.JOBS), [(j.skill, j.target, j.test) for j in generate.JOBS])


class InstallationChecks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.logs = self.base / "logs"
        self.logs.mkdir()
        self.installer = self.logs / "install-20261227T110000Z-000001.log"
        self.rev = "abcdef01" * 5
        self.build = self.base / "releases" / (self.rev[:12] + "-00000001")
        self.build.mkdir(parents=True)
        try:
            (self.base / "current").symlink_to(self.build, target_is_directory=True)
        except OSError:
            self.skipTest("Создание ссылок недоступно. Запустите тест в Linux.")
        (self.build / "REVISION").write_text(self.rev)
        (self.build / ".activated").touch()
        page = self.build / "frontend/dist/index.html"
        page.parent.mkdir(parents=True)
        page.write_text("test page")
        self.gen = self.logs / f"generation-{self.build.name}.log"
        self.stamp = "[2026-12-27T11:00:00+00:00] "
        self.model = generate.MODELS[0]
        events = ["OpenCode 2.5.1 запущен в изолированном профиле."]
        files = []
        for job in generate.JOBS:
            path = self.build / job.target
            path.parent.mkdir(parents=True, exist_ok=True)
            data = b"unit test fixture " + job.skill.encode()
            path.write_bytes(data)
            digest = hashlib.sha256(data).hexdigest()
            files.append(f"{digest}  {path}")
            events += [
                f"{job.skill} → {job.target}, попытка 1/2, модель {self.model}",
                f"Навык {job.skill} загружен, ответ получен за 1.0 с.",
                f"{job.test} пройдено тестов 4. SHA-256 {digest}",
            ]
        events += ["Все три модуля прошли проверки. Можно начинать полную сборку."]
        self.log = "\n".join(self.stamp + msg for msg in events) + "\n"
        self.gen.write_text(self.log, encoding="utf-8")
        steps = [f"{self.stamp}{n}/8  Стадия" for n in range(1, 9)]
        self.start = "\n".join([
            steps[0], "Debian 13.7, amd64. Ядер 2. ОЗУ 3670 МиБ. Свободно 12666 МиБ.",
            steps[1], steps[2], f"Ревизия {self.rev}", steps[3], steps[4],
            "opencode v2.5.1", steps[5],
        ]) + "\n"
        self.end = "\n".join([
            *files, steps[6], "100 passed, 1 warning in 12.2s", "  Tests  30 passed (30)",
            "✓ built in 1.26s", steps[7], "Работают HTTPS, API, авторизация и статические файлы.",
            "В локальной сети https://10.12.13.14:8443", "Пароль /home/local/.admin_password PRIVATE",
            self.stamp + "Установка завершена за 95 с. Журнал /tmp/private.log",
        ]) + "\n"
        self.installer.write_text(self.start + self.log + self.end, encoding="utf-8")

    def check_result(self, expected):
        lines = []
        self.assertEqual(proof.inspect(self.base, lines.append), expected, lines)
        text = "\n".join(lines)
        for hidden in [str(self.base), "10.12.13.14", "/home/", "PRIVATE", ".admin_password", "/tmp/"]:
            self.assertNotIn(hidden, text)
        return text

    def change_events(self, log):
        self.gen.write_text(log, encoding="utf-8")
        self.installer.write_text(self.start + log + self.end, encoding="utf-8")

    def test_complete_run_without_private_values(self):
        result = self.check_result(True)
        self.assertIn(self.rev, result)
        self.assertIn(self.model, result)
        self.assertIn("100", result)
        self.assertIn("30", result)
        for job in generate.JOBS:
            self.assertIn(job.skill, result)

    def test_cli_version_must_match_between_installer_and_dispatcher(self):
        self.start = self.start.replace("opencode v2.5.1", "opencode v2.6.7")
        self.change_events(self.log)
        self.check_result(False)
        self.change_events(self.log.replace("OpenCode 2.5.1", "OpenCode 2.6.7"))
        self.check_result(True)

    def test_changed_file_or_path_to_another_file(self):
        target = self.build / generate.JOBS[1].target
        foreign = self.base / "outside"
        target.rename(foreign)
        target.symlink_to(foreign)
        self.check_result(False)
        target.unlink()
        target.write_bytes(b"edited")
        self.check_result(False)

    def test_wrong_version_or_unpublished_build(self):
        (self.build / "REVISION").write_text("f" * 40)
        self.check_result(False)
        (self.build / "REVISION").write_text(self.rev)
        (self.build / ".activated").unlink()
        self.check_result(False)

    def test_latest_failure_does_not_report_previous_success(self):
        second = self.logs / "install-20261227T111000Z-000002.log"
        second.write_text(self.start + self.stamp + "OpenCode исчерпал квоту бесплатных запросов (HTTP 429).\n"
                          + self.stamp + "Повтор разрешён после 2026-12-27T12:31:00+00:00.\n"
                          + "Сбой на этапе «6/8». Код 1. Журнал /home/local/PRIVATE\n", encoding="utf-8")
        os.utime(self.installer, (1, 1))
        result = self.check_result(False)
        self.assertIn("429", result)
        self.assertIn("12:31:00", result)

    def test_unrelated_log_or_missing_tests(self):
        self.gen.write_text(self.log + "PRIVATE\n", encoding="utf-8")
        self.check_result(False)
        self.gen.write_text(self.log, encoding="utf-8")
        for marker in ["100 passed", "30 passed", "Установка завершена", "7/8", "Работают HTTPS"]:
            with self.subTest(marker=marker):
                self.installer.write_text(self.start + self.log + self.end.replace(marker, "PRIVATE"), encoding="utf-8")
                self.check_result(False)

    def test_checksum_missing_in_install_log_or_build_missing(self):
        path = self.build / generate.JOBS[-1].target
        edited = self.end.replace(str(path), "PRIVATE")
        self.installer.write_text(self.start + self.log + edited, encoding="utf-8")
        self.check_result(False)
        self.installer.write_text(self.start + self.log + self.end, encoding="utf-8")
        (self.build / "frontend/dist/index.html").unlink()
        self.check_result(False)

    def test_incomplete_install_reports_stage_without_reading_a_previous_release(self):
        self.installer.write_text(self.start + "PRIVATE\n", encoding="utf-8")
        self.assertIn("6/8", self.check_result(False))
        self.installer.write_text("", encoding="utf-8")
        self.check_result(False)

    def test_unsupported_model_wrong_skill_or_missing_proof(self):
        for before, after in [
            (self.model, "opencode/other-free"),
            ("Навык meter-exports", "Навык meter-anomalies"),
            ("пройдено тестов 4", "пройдено тестов 0"),
            ("SHA-256", "PRIVATE"),
            ("модуля прошли проверки", "модуля не готовы"),
        ]:
            with self.subTest(marker=before):
                self.change_events(self.log.replace(before, after, 1))
                self.check_result(False)

    def test_retry_uses_the_model_of_the_accepted_attempt(self):
        interrupt = self.stamp + "Не удалось получить ответ.\n"
        second = self.stamp + f"meter-anomalies → {generate.JOBS[0].target}, попытка 2/2, модель {generate.MODELS[1]}\n"
        self.change_events(self.log.replace(self.stamp + "Навык", interrupt + second + self.stamp + "Навык", 1))
        self.assertIn(generate.MODELS[1], self.check_result(True))

    def test_no_access_to_files_outside_release(self):
        (self.base / "current").unlink()
        (self.base / "current").symlink_to(self.base, target_is_directory=True)
        self.check_result(False)
        self.installer.unlink()
        self.check_result(False)


if __name__ == "__main__":
    unittest.main()
