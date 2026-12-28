"""Проверка правил INS-01 на коротких локальных примерах, без запуска CLI."""
import sys
import unittest
from pathlib import Path

import check_skills as check

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import generate


class SkillChecks(unittest.TestCase):
    def setUp(self):
        self.skill = generate.JOBS[0].skill
        self.model = generate.MODELS[0]
        self.config = generate.config_for(self.model, self.skill)
        self.agents = [
            {"id": agent, "model": {"providerID": "opencode", "id": self.model.split("/")[1]},
             "permissions": self.config["permissions"].copy()}
            for agent in ("build", "title", "summary", "compaction")
        ]
        self.source = f"---\nname: {self.skill}\n---\n\nПроверка показаний.\n"
        self.catalog = {"location": {"directory": "/workspace"}, "data": [
            {"id": "opencode"}, {"id": self.skill, "content": "Проверка показаний.\n"}
        ]}

    def test_exact_skill_and_agent_configuration(self):
        check.verify_agents(self.skill, self.model, self.agents)
        check.verify_catalog(self.skill, self.source, self.catalog)

    def test_no_project_skill_or_extra_skill(self):
        self.catalog["data"].append({"id": generate.JOBS[1].skill})
        with self.assertRaises(check.Mismatch):
            check.verify_catalog(self.skill, self.source, self.catalog)
        self.catalog["data"] = self.catalog["data"][:1]
        with self.assertRaises(check.Mismatch):
            check.verify_catalog(self.skill, self.source, self.catalog)

    def test_wrong_content_or_empty_file(self):
        for source in (self.source + "Другое условие", "", "---\nname: test\n---\n"):
            with self.subTest(source=source), self.assertRaises(check.Mismatch):
                check.verify_catalog(self.skill, source, self.catalog)

    def test_another_workspace(self):
        self.catalog["location"]["directory"] = "/tmp"
        with self.assertRaises(check.Mismatch):
            check.verify_catalog(self.skill, self.source, self.catalog)

    def test_missing_agent_or_different_model(self):
        with self.assertRaises(check.Mismatch):
            check.verify_agents(self.skill, self.model, self.agents[:3])
        self.agents[2]["model"]["id"] = generate.MODELS[1].split("/")[1]
        with self.assertRaises(check.Mismatch):
            check.verify_agents(self.skill, self.model, self.agents)

    def test_missing_deny_extra_access_or_revoked_skill(self):
        deny, allow = self.config["permissions"]
        extra = {"action": "edit", "effect": "allow", "resource": "*"}
        revoked = dict(allow, effect="deny")
        for rules in ([allow], [deny], [deny, allow, extra], [deny, allow, revoked], [deny, allow, deny]):
            with self.subTest(rules=rules), self.assertRaises(check.Mismatch):
                self.agents[0]["permissions"] = rules
                check.verify_agents(self.skill, self.model, self.agents)


if __name__ == "__main__":
    unittest.main()
