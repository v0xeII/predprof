# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

React 19 + Vite 6 + Tailwind CSS v4 + Radix UI + Recharts + Lucide (served as a static bundle from FastAPI on the same origin; runs standalone with local demo fallback when backend is absent).

## Users

- **Обходчик (field inspector):** Works on both smartphone browsers in stairwells/basements (one-handed photo capture, quick numeric verification) and desktop browsers (history review, export, meter directory management).
- **Администратор (utility administrator):** Works primarily on desktop to manage user accounts and roles, inspect meters across all users, tune anomaly detection thresholds, and generate/export summary reports.

## Product Purpose

Eliminate manual paper transcription of analog water and electricity meter dials by digitizing readings from photographs, preserving complete audit trails for manual corrections, storing per-meter reading history, and automatically flagging consumption spikes and irregular reading intervals.

## Positioning

Combines on-device browser camera capture and OpenCV/OCR recognition (supporting both drum/roller digit windows and circular multi-dial pointer gauges) with preserved raw-vs-corrected audit history, configurable anomaly detection, and billing webhook integration — designed to run autonomously on a modest 2 vCPU / 4 GB RAM Debian 13 host.

## Operating Context

- Used during monthly utility meter inspection rounds in Moscow apartment buildings (low-light stairwells, water meter hatches, electrical panels, and bright outdoor daylight).
- Also evaluated by Olympiad jury members via autonomous installation (`install.sh` with `opencode`) and a recorded video walkthrough covering desktop and mobile browsers.
- Domain notation uses Russian utility terms: `м³` (water: ХВС/ГВС), `кВт·ч` (electricity), `№` serial numbers, `разрядность шкалы` (integer + decimal drums, e.g., `5+3`, `5+1`).

## Capabilities and Constraints

- Role-based access: `user` (обходчик) and `admin` (администратор), plus `is_blocked` account suspension.
- Meter directory CRUD: type (`water`/`electricity`), serial number, installation location, scale digits, decimal digits, display mode (`drum`/`multi_dial`).
- Single and batch photo upload plus mobile browser camera capture (`MediaDevices.getUserMedia` with native `capture="environment"` file-input fallback over plain HTTP).
- Manual correction of recognized readings preserving original `recognized_value`, `final_value`, `is_manual_override`, and comment.
- Reading history table + consumption dynamics chart per meter.
- Automated anomaly detection: consumption spike (`max_growth_percent`), reading interval violation (`min_interval_days`..`max_interval_days`), and exceptional cases (unrecognizable dial photo, reading lower than previous).
- CSV (UTF-8 BOM) and Excel (`.xlsx`) export for individual meters and admin summary reports.
- Notifications for detected anomalies (in-app + optional SMTP email) and billing integration (webhook or built-in mock receiver).
- `MetersPage.jsx` must preserve clean API/UI contracts (`data-testid` hooks) for automated `opencode` generation and Vitest verification during `install.sh`.
- Inferred delegation: User asked the agent to choose and execute the frontend design direction using the full `impeccable` workflow directly.

## Evidence on Hand

- Source specification PDF: Moscow Pre-Professional Olympiad 2026/2027 case «Оцифровка показаний аналоговых счётчиков» (8 pages, extracted in session).
- Demonstration meter records, consumption histories, and synthetic meter previews are **illustrative synthetic data** (clearly labeled as demo data inside the frontend fallback mode).
- Real backend foundation exists partially in `backend/app/` (`config.py`, `database.py`, `models.py`, `schemas.py`, `auth.py`, `notifications.py`, `billing.py`).

## Product Principles

- **Audit honesty over magic:** Always show what OCR actually read next to the corrected value, and make manual overrides unmistakable.
- **Fast field flow, dense desk flow:** Photo capture and value verification must feel effortless with one thumb on a phone; tables, threshold tuning, and reports must stay sharp and scannable on desktop.
- **Explicit errors with recovery:** Unrecognizable photos and values lower than previous readings must state the exact cause and recovery action (retake photo, enter manually, confirm meter replacement).
- **Zero-dependency visual resilience:** Every chart, dial preview, and UI asset renders cleanly offline on a Debian 13 target host.
