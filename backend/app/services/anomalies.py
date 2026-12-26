"""Локальная реализация контракта BE-05 для разработки без установщика."""
from decimal import Decimal


def _number(value):
    text = f"{value:f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text.replace(".", ",")


def analyze(readings, settings):
    results = []
    previous = prior_delta = None
    low, high = settings["min_interval_days"], settings["max_interval_days"]
    threshold = Decimal(str(settings["max_growth_percent"]))
    for reading in readings:
        marks = []
        delta = None
        if previous is not None:
            days = (reading["reading_date"] - previous["reading_date"]).days
            if days < low or days > high:
                short = days < low
                marks.append({
                    "anomaly_type": "period_too_short" if short else "period_too_long",
                    "severity": "warning",
                    "message": f"Между замерами {days} дн. Допустимо от {low} до {high} дн.",
                    "details": {"interval_days": days, "min_interval_days": low, "max_interval_days": high},
                })
            value, old = reading["final_value"], previous["final_value"]
            if value < old:
                if not reading["allow_decrease"]:
                    raise ValueError("Снижение показания не подтверждено")
                marks.append({
                    "anomaly_type": "decreasing_value", "severity": "critical",
                    "message": f"Показание снизилось с {_number(old)} до {_number(value)}. Расход не вычислен.",
                    "details": {"previous_value": float(old), "final_value": float(value)},
                })
            else:
                delta = value - old
                if prior_delta and prior_delta > 0 and 100 * (delta - prior_delta) > threshold * prior_delta:
                    growth = 100 * (delta - prior_delta) / prior_delta
                    marks.append({
                        "anomaly_type": "consumption_spike", "severity": "critical",
                        "message": (f"Расход вырос с {_number(prior_delta)} до {_number(delta)}. "
                                    f"Порог роста {_number(threshold)}%."),
                        "details": {"previous_delta": float(prior_delta), "current_delta": float(delta),
                                    "growth_percent": float(growth), "max_growth_percent": float(threshold)},
                    })
        results.append({"reading_id": reading["id"], "consumption_delta": delta, "anomalies": marks})
        previous, prior_delta = reading, delta
    return results
