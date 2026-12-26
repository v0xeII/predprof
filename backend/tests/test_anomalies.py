import json
from copy import deepcopy
from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.services.anomalies import analyze


@pytest.mark.parametrize("values,intervals,delta,types", [
    ([100], [], None, set()),
    ([100, 110, 125], [20, 35], 15, set()),
    ([100, 110, 126], [30, 36], 16, {"period_too_long", "consumption_spike"}),
    ([100, 100, 103], [30, 19], 3, {"period_too_short"}),
    ([110, 8], [30], None, {"decreasing_value"}),
    ([110, 8, 12], [30, 30], 4, set()),
    (["0.0000", "0.0002", "0.0005"], [20, 35], Decimal("0.0003"), set()),
    (["0.0000", "0.0002", "0.0006"], [20, 35], Decimal("0.0004"), {"consumption_spike"}),
])
def test_analyze(values, intervals, delta, types):
    rows = []
    current = date(2026, 1, 1)
    for i, value in enumerate(values):
        if i:
            current += timedelta(days=intervals[i-1])
        rows.append(dict(id=i+1, reading_date=current, final_value=Decimal(value),
                         allow_decrease=bool(i and Decimal(value) < rows[-1]["final_value"])))
    results = analyze(rows, dict(max_growth_percent=50, min_interval_days=20, max_interval_days=35))
    assert [r["reading_id"] for r in results] == [r["id"] for r in rows]
    assert results[-1]["consumption_delta"] == delta
    assert {mark["anomaly_type"] for mark in results[-1]["anomalies"]} == types
    for mark in results[-1]["anomalies"]:
        assert mark["message"] and isinstance(mark["details"], dict)
        assert mark["severity"] == ("warning" if mark["anomaly_type"].startswith("period") else "critical")


RULES = dict(max_growth_percent=50.0, min_interval_days=20, max_interval_days=35)


def reading(number, day, value, reset=False):
    return dict(id=number, reading_date=date(2026, 1, 1) + timedelta(days=day),
                final_value=Decimal(value), allow_decrease=reset)


def test_reset_and_same_day_are_independent():
    rows = [reading(9, 0, "100"), reading(12, 30, "110"), reading(21, 30, "8")]
    assert analyze([], RULES) == []
    with pytest.raises(ValueError):
        analyze(rows, RULES)
    rows[-1]["allow_decrease"] = True
    rows += [reading(23, 50, "78"), reading(31, 75, "78"), reading(53, 105, "288")]
    before = deepcopy(rows)
    result = analyze(rows, RULES)
    assert rows == before
    assert [r["reading_id"] for r in result] == [9, 12, 21, 23, 31, 53]
    assert [r["consumption_delta"] for r in result] == [None, 10, None, 70, 0, 210]
    marks = {m["anomaly_type"]: m["details"] for m in result[2]["anomalies"]}
    assert marks == {
        "decreasing_value": {"previous_value": 110, "final_value": 8},
        "period_too_short": {"interval_days": 0, "min_interval_days": 20, "max_interval_days": 35},
    }
    assert all(not row["anomalies"] for i, row in enumerate(result) if i != 2)
    json.dumps(marks, allow_nan=False)


def test_growth_percent_is_exact_and_details_are_json_ready():
    rows = [reading(5, 0, "9999999997.0000"), reading(3, 35, "9999999997.8000"),
            reading(22, 71, "9999999999.0800")]
    values = analyze(rows, RULES)
    assert isinstance(values[-1]["consumption_delta"], Decimal)
    assert values[-1]["consumption_delta"] == Decimal("1.2800")
    marks = {m["anomaly_type"]: m["details"] for m in values[-1]["anomalies"]}
    assert marks["consumption_spike"] == {
        "previous_delta": 0.8, "current_delta": 1.28, "growth_percent": 60, "max_growth_percent": 50,
    }
    assert marks["period_too_long"] == {"interval_days": 36, "min_interval_days": 20, "max_interval_days": 35}
    json.dumps(marks, allow_nan=False)
    updated = analyze(rows, RULES | {"max_growth_percent": 60.0})
    assert [m["anomaly_type"] for m in updated[-1]["anomalies"]] == ["period_too_long"]
