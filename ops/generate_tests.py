"""Проверки ограничений установщика без сети, реальных моделей и запуска ответов."""
import json
import subprocess
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

import generate
from generate import JOBS, MODELS, Rejected, Unavailable, config_for, response
from generate_checks import check_python
from generate_sandbox import isolated_command


def events(*entries, status=0):
    data = "\n".join(json.dumps(item) for item in entries).encode()
    return subprocess.CompletedProcess(["test"], status, data, b"")


def text(value):
    return {"type": "text", "part": {"text": value}}


def loaded(skill=JOBS[0].skill):
    return {"type": "tool_use", "part": {
        "tool": "skill", "state": {"status": "completed", "input": {"id": skill},
                                   "output": f'<skill_content name="{skill}">body</skill_content>'},
    }}


class Protocol(unittest.TestCase):
    def test_only_checked_cli_versions(self):
        for version in ("2.5.1", "2.6.7"):
            for prefix in ("", "opencode v"):
                stdout = f"{prefix}{version}\n".encode()
                result = subprocess.CompletedProcess(["opencode"], 0, stdout, b"")
                self.assertEqual(generate.checked_version(result), version)
        for status, value in ((1, b"2.6.7"), (0, b"opencode v2.6.70"), (0, b"2.6.7\nother"),
                              (0, b"opencode v1.19.5"), (0, b"2.6.7-beta"), (0, b"")):
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                generate.checked_version(subprocess.CompletedProcess([], status, value, b""))

    def test_only_one_allowed_model_for_all_agents(self):
        for model in MODELS:
            config = config_for(model, JOBS[0].skill)
            self.assertEqual(config["model"], model)
            self.assertTrue(all(entry["model"] == model for entry in config["agents"].values()))
            self.assertEqual(config["share"], "disabled")
            self.assertEqual(config["permissions"], [
                {"action": "*", "resource": "*", "effect": "deny"},
                {"action": "skill", "resource": JOBS[0].skill, "effect": "allow"},
            ])
        with self.assertRaises(ValueError):
            config_for("opencode/other-free", JOBS[0].skill)

    def test_structured_text_excludes_other_events(self):
        stream = events(text("Загружаю навык."), loaded(), {"type": "step_finish", "part": {"reason": "tool-calls"}},
                        text("```python\nnumber = "), text("7\n```"))
        self.assertEqual(response(stream, JOBS[0].skill), "number = 7\n")

    def test_code_fences_are_specific_to_the_job(self):
        for job in JOBS:
            for label in ("python", "Python3", "py", "jsx", "js", "javascript", "html", "sh", ""):
                stream = events(loaded(job.skill), text(f"```{label}\nvalue = 1\n```"))
                with self.subTest(job=job.skill, label=label):
                    allowed = {"python", "Python3", "py"} if job.function else {"jsx", "javascript", "js"}
                    if not label or label in allowed:
                        self.assertEqual(response(stream, job.skill), "value = 1\n")
                    else:
                        with self.assertRaises(Rejected):
                            response(stream, job.skill)

    def test_incomplete_or_unexpected_output(self):
        outputs = [
            events(text("number = 7")),
            events(loaded("different"), text("number = 7")),
            events(loaded(), {"type": "tool_use", "part": {"tool": "shell"}}, text("number = 7")),
            events(loaded(), {"type": "text", "part": None}),
            events(loaded(), text(None)),
            events(loaded(), text("number = 7"), {"type": "step_finish", "part": {"reason": "length"}}),
            events({"type": "error", "error": None}),
            events({"type": "tool_use", "part": {"tool": "skill", "state": None}}),
            events({"type": "tool_use", "part": {"tool": "skill", "state": {
                "status": "completed", "input": {"id": JOBS[0].skill}, "output": "Skill not found",
            }}}, text("number = 7")),
            events(loaded(), text("number = 7"), status=1),
            events(loaded(), text("```python\nnumber = 7")),
            events(loaded(), text("```python\nx = 7\n```\n```python\ny = 8\n```")),
            events(loaded(), text("")),
            events(loaded(), text("x" * 32769)),
        ]
        for stream in outputs:
            with self.subTest(stream=stream.returncode), self.assertRaises(Rejected):
                response(stream, JOBS[0].skill)

    def test_preserve_retry_after_without_forwarding_provider_body(self):
        stream = events({"type": "error", "error": {"status": 429, "retryAfterMs": 1301,
                         "message": "PRIVATE", "response": {"body": "PRIVATE"}}}, status=1)
        with self.assertRaises(Unavailable) as error:
            response(stream, JOBS[0].skill)
        self.assertEqual(error.exception.wait, 2)
        self.assertNotIn("PRIVATE", str(error.exception))

    def test_limit_log_only_reports_explicit_public_codes(self):
        for kind, status, expected in (
            ("provider.free-limit", 429, "HTTP 429, provider.free-limit"),
            ("provider.free-limit", None, "provider.free-limit"),
            ("provider.rate-limit", 429, "HTTP 429, provider.rate-limit"),
            ("provider.rate-limit", None, "provider.rate-limit"),
            ("provider.quota", 429, "HTTP 429, provider.quota"),
            ("provider.PRIVATE", 429, "HTTP 429"),
            (["PRIVATE"], 429, "HTTP 429"),
            (None, 429, "HTTP 429"),
        ):
            error = {"type": kind, "status": status, "message": "PRIVATE", "response": {"body": "PRIVATE"}}
            with self.subTest(kind=kind, status=status):
                limit = generate.quota_error([{"type": "error", "error": error}], interrupted=False)
                self.assertEqual(str(limit), f"OpenCode отклонил запрос ({expected}).")
                self.assertEqual(limit.wait, 60)

    def test_second_explicit_limit_can_change_model_only_after_the_deadline(self):
        for kind in ("provider.rate-limit", "provider.free-limit"):
            for choices in ([MODELS[0]], [MODELS[0], MODELS[2]]):
                calls = []

                def refuse(options, job, model, args):
                    calls.append(model)
                    return events({"type": "error", "error": {"type": kind, "status": 429, "retryAfterMs": 3041}})

                with self.subTest(kind=kind, choices=choices), tempfile.TemporaryDirectory() as work, \
                        patch.object(generate, "cli", side_effect=refuse), \
                        patch.object(generate.time, "sleep", side_effect=calls.append):
                    options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
                    with self.assertRaisesRegex(RuntimeError, "Повторный отказ"):
                        generate.generate(options, JOBS[0], choices.copy(), lambda line: None,
                                          pauses=generate.QuotaPauses(2))
                    self.assertEqual(calls, [MODELS[0], 5, MODELS[0], 5, choices[-1]])

    def test_a_change_of_error_type_does_not_replace_the_model(self):
        types = ("provider.free-limit", "provider.rate-limit", "provider.free-limit", "provider.quota")
        replies = [events({"type": "error", "error": {"status": 429, "type": t}}) for t in types]
        with tempfile.TemporaryDirectory() as work, patch.object(generate.time, "sleep") as pause, \
                patch.object(generate, "cli", side_effect=replies) as request:
            options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
            with self.assertRaisesRegex(RuntimeError, "Все паузы использованы"):
                generate.generate(options, JOBS[0], list(MODELS), lambda line: None,
                                  pauses=generate.QuotaPauses(3))
        self.assertEqual([call.args[2] for call in request.call_args_list], [MODELS[0]] * 4)
        self.assertEqual(pause.call_count, 3)

    def test_terminal_quota_takes_priority_over_invalid_tool_or_incomplete_events(self):
        failed_skill = {"type": "tool_use", "part": {"tool": "skill", "state": {"status": "error"}}}
        stream = events(failed_skill, {"type": "error", "error": {"status": 429, "retryAfterMs": 3851000}}, status=1)
        stream.stdout = b"invalid json\n" + stream.stdout
        with self.assertRaises(Unavailable) as error:
            response(stream, JOBS[0].skill)
        self.assertEqual(error.exception.wait, 3851)

    def test_pending_retry_matters_only_after_interruption(self):
        pending = {"type": "retry", "timestamp": 90000, "nextRetryAt": 103500,
                   "error": {"status": 429, "retryAfterMs": 15000}}
        with patch.object(generate.time, "time", return_value=100):
            with self.assertRaises(Unavailable) as error:
                response(events(pending, status=1), JOBS[0].skill)
            self.assertEqual(error.exception.wait, 5)
            self.assertEqual(response(events(pending, loaded(), text("x=1")), JOBS[0].skill), "x=1\n")
        with patch.object(generate.time, "time", return_value=106):
            self.assertIsNone(generate.quota_error([pending], interrupted=True))

    def test_quota_default_for_invalid_retry_after(self):
        for delay in ("?", None, -100, 0, False):
            stream = events({"type": "error", "error": {"status": 429, "retryAfterMs": delay}}, status=1)
            with self.subTest(delay=delay), self.assertRaises(Unavailable) as error:
                response(stream, JOBS[0].skill)
            self.assertEqual(error.exception.wait, 60)

    def test_catalogue_prioritizes_allowed_names(self):
        options = Namespace()
        catalogue = "\n".join(["opencode/other-free", MODELS[4], MODELS[0]]).encode()
        with patch.object(generate, "cli", return_value=subprocess.CompletedProcess([], 0, catalogue)), \
                patch.dict(generate.os.environ, {"OTCHET_MODEL": ""}):
            self.assertEqual(generate.models_for(options), [MODELS[0], MODELS[4]])
            generate.os.environ["OTCHET_MODEL"] = "opencode/other-free"
            with self.assertRaises(RuntimeError):
                generate.models_for(options)

    def test_quota_waits_once_and_reports_both_reset_times(self):
        quota = events({"type": "error", "error": {"type": "provider.free-limit", "retryAfterMs": 3041}})
        messages = []
        with tempfile.TemporaryDirectory() as work:
            options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
            with patch.object(generate, "cli", return_value=quota) as request, \
                    patch.object(generate.time, "sleep") as pause:
                with self.assertRaises(RuntimeError):
                    generate.generate(options, JOBS[0], list(MODELS), messages.append)
        self.assertEqual([call.args[2] for call in request.call_args_list], [MODELS[0], MODELS[0]])
        pause.assert_called_once_with(5)
        self.assertEqual(sum("Повтор разрешён после" in message for message in messages), 2)

    def test_quota_does_not_spend_a_correction_attempt(self):
        quota = events({"type": "error", "error": {"status": 429, "retryAfterMs": 7200000}}, status=1)
        invalid = events(loaded(), text("invalid module"))
        with tempfile.TemporaryDirectory() as work:
            options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
            for responses in ((quota, invalid, invalid), (invalid, quota, invalid)):
                with self.subTest(first=responses[0].returncode), \
                        patch.object(generate, "cli", side_effect=responses) as calls, \
                        patch.object(generate.time, "sleep") as pause:
                    with self.assertRaisesRegex(RuntimeError, "Две неудачные попытки"):
                        generate.generate(options, JOBS[0], list(MODELS), lambda line: None)
                    pause.assert_called_once_with(7200)
                    self.assertEqual(calls.call_count, 3)
                    self.assertIn("Ошибка синтаксиса", calls.call_args.args[-1][-1])
                    self.assertEqual([call.args[2] for call in calls.call_args_list], [MODELS[0]] * 3)

    def test_quota_over_two_hours_stops_before_another_request(self):
        quota = events({"type": "error", "error": {"status": 429, "retryAfterMs": 7200001}}, status=1)
        with tempfile.TemporaryDirectory() as work:
            options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
            with patch.object(generate, "cli", return_value=quota) as request, \
                    patch.object(generate.time, "sleep") as pause:
                with self.assertRaisesRegex(RuntimeError, "более двух часов"):
                    generate.generate(options, JOBS[0], list(MODELS), lambda line: None)
            request.assert_called_once()
            pause.assert_not_called()

    def test_batch_shares_three_quota_pauses_across_modules(self):
        def quota(ms):
            return events({"type": "error", "error": {"status": 429, "retryAfterMs": ms}}, status=1)

        # На чистой Debian провайдер перенёс срок на первом же задании.
        bad = events(loaded(), text("invalid module"))
        good = events(loaded(), text("def analyze(readings, settings): return []"))
        replies = [quota(3919000), quota(4158000), bad, good, quota(3000), quota(4000)]
        messages = []
        with tempfile.TemporaryDirectory() as work:
            options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
            target = options.build / JOBS[0].target
            target.parent.mkdir(parents=True)
            with patch.object(generate, "cli", side_effect=replies) as request, \
                    patch.object(generate, "check_contract", return_value="10") as tests, \
                    patch.object(generate.time, "sleep") as pause:
                with self.assertRaisesRegex(RuntimeError, "Повторный отказ"):
                    generate.generate_modules(options, list(MODELS), messages.append)
            tests.assert_called_once_with(options.build, JOBS[0])
            self.assertTrue(target.is_file())
            self.assertFalse((options.build / JOBS[1].target).exists())
            self.assertFalse((options.build / JOBS[2].target).exists())
        self.assertEqual([call.args[0] for call in pause.call_args_list], [3920, 4159, 4])
        self.assertEqual([call.args[2] for call in request.call_args_list], [MODELS[0]] * 6)
        self.assertIn("Ошибка синтаксиса", request.call_args_list[3].args[-1][-1])
        self.assertEqual(sum("Повтор разрешён после" in line for line in messages), 4)
        self.assertEqual(sum("попытка 1/2" in line for line in messages), 5)
        self.assertEqual(sum("попытка 2/2" in line for line in messages), 1)

    def test_respect_pending_quota_on_cli_timeout(self):
        partial = events({"type": "retry", "nextRetryAt": 104500, "error": {"type": "provider.free-limit"}})
        timeout = subprocess.TimeoutExpired(["test"], timeout=300, output=partial.stdout)
        with tempfile.TemporaryDirectory() as work:
            options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
            with patch.object(generate, "cli", side_effect=timeout), \
                    patch.object(generate.time, "time", return_value=100), \
                    patch.object(generate.time, "sleep") as pause:
                with self.assertRaisesRegex(RuntimeError, "Повторный отказ"):
                    generate.generate(options, JOBS[0], list(MODELS), lambda line: None)
            pause.assert_called_once_with(6)

    def test_module_removed_before_retry_with_diagnostic(self):
        job = JOBS[0]
        messages = []
        with tempfile.TemporaryDirectory() as work:
            options = Namespace(build=Path(work), source=Path(__file__).resolve().parents[1])
            target = options.build / job.target
            target.parent.mkdir(parents=True)

            def request(*args):
                self.assertFalse(target.exists())
                return events(loaded(), text("def analyze(readings, settings): return []"))

            error = Rejected("Нужна обработка сброса шкалы.")
            with patch.object(generate, "cli", side_effect=request) as calls, \
                    patch.object(generate, "check_contract", side_effect=(error, "10")):
                generate.generate(options, job, [MODELS[0]], messages.append)
            self.assertTrue(target.is_file())
            self.assertEqual(calls.call_count, 2)
            self.assertIn(str(error), calls.call_args.args[-1][-1])
            self.assertIn("SHA-256", messages[-1])

    def test_skipped_tests_are_not_accepted(self):
        result = subprocess.CompletedProcess([], 0, stdout=b"9 passed, 1 skipped")
        with patch.object(generate.subprocess, "run", return_value=result), \
                patch.object(generate, "isolated_command", return_value=[]):
            with self.assertRaises(Rejected):
                generate.check_contract(Path.cwd(), JOBS[0])


class Isolation(unittest.TestCase):
    def test_helpers_and_in_memory_export_are_supported(self):
        check_python("""
from io import BytesIO
from openpyxl import Workbook
def export_history(rows, format):
    def label(value): return str(value)
    with BytesIO() as data:
        book = Workbook()
        book.active.title = label(1)
        book.save(data)
        return data.getvalue()
""", "export_history")

    def test_no_external_input_or_code_execution(self):
        for snippet in ("import os", "import io\nio.open('file')", "from io import open",
                        "import io\nstr = io.open", "eval('7')", "globals()", "obj.__dict__",
                        "a = exec", "f.save('/tmp/x')", "path = 'x'\nf.save(path)"):
            with self.subTest(snippet=snippet), self.assertRaises(Rejected):
                check_python(f"def example(): pass\n{snippet}", "example")

    def test_sandbox_defaults_and_build_exception(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work).resolve()
            (root / "frontend/node_modules").mkdir(parents=True)
            test = isolated_command(root, "frontend", ["npm", "test"])
            self.assertIn("--unshare-all", test)
            self.assertNotIn("--share-net", test)
            self.assertNotIn("--bind", test)
            self.assertIn("--maxWorkers=1", test)
            with self.assertRaises(ValueError):
                isolated_command(root, "frontend", ["npm", "test"], dist_write=True)
            build = isolated_command(root, "frontend", ["npm", "run", "build"], dist_write=True)
            self.assertEqual(build[build.index("--bind") + 1], str(root / "frontend/dist"))
            self.assertEqual(build[build.index("VITE_DEMO") + 1], "false")

    def test_stop_after_two_errors_without_creating_a_target(self):
        job = JOBS[0]
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            options = Namespace(build=root / "copy", source=Path(__file__).resolve().parents[1])
            target = options.build / job.target
            target.parent.mkdir(parents=True)
            before = generate.manifest(options.build)
            messages = []
            with patch.object(generate, "cli", return_value=events(text("PRIVATE"))) as request:
                with self.assertRaises(RuntimeError):
                    generate.generate(options, job, [MODELS[0]], messages.append)
            self.assertEqual(request.call_count, 2)
            self.assertNotIn("PRIVATE", str(request.call_args))
            self.assertNotIn("PRIVATE", "".join(messages))
            self.assertFalse(target.exists())
            self.assertEqual(generate.manifest(options.build), before)


if __name__ == "__main__":
    unittest.main()
