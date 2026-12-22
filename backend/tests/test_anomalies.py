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
