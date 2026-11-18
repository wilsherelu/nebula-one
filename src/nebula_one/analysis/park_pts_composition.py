"""Compile a frozen, park-local PTS inventory basis from explicit product links.

This is the pure first stage of the One park workspace: it validates exact enterprise
product pins and port identities, budgets each input across explicit supplier shares,
and emits the matrices and canonical digest the production solver consumes later. It
performs no I/O, never consults a provider, and deliberately allows a singular ``G``.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from typing import Any, NoReturn

from ..errors import AnalysisError
from ..hashing import canonical_json_sha256

VERSION = "park-pts-composition/v1"

_INVALID = "PARK_PTS_INVALID"
_PORT_MISMATCH = "PARK_PTS_PORT_MISMATCH"
_SHARE_EXCEEDED = "PARK_PTS_SHARE_EXCEEDED"

# Shares that merely close a budget are accepted; anything beyond this is over-allocation.
_SHARE_TOLERANCE = 1e-12
_SHA256_HEX = re.compile(r"\A[0-9a-f]{64}\Z")

_SCENARIO_KEYS = frozenset({"period_start", "period_end", "activities", "links", "demand"})
_ACTIVITY_KEYS = frozenset({"id", "facility_id", "pts", "product", "inputs", "elementary"})
_PTS_KEYS = frozenset(
    {"source_id", "project_id", "model_version_id", "artifact_id", "sha256"}
)
_PRODUCT_KEYS = frozenset({"port_id", "flow_id", "unit"})
_INPUT_KEYS = frozenset({"port_id", "flow_id", "unit", "amount"})
_ELEMENTARY_KEYS = frozenset({"flow_id", "unit", "amount"})
_LINK_KEYS = frozenset(
    {"supplier_id", "supplier_port_id", "consumer_id", "input_port_id", "share"}
)
_DEMAND_KEYS = frozenset({"activity_id", "port_id", "amount"})


def _fail(code: str, message: str, **details: Any) -> NoReturn:
    raise AnalysisError(
        code=code,
        message=message,
        status_code=422,
        details=details,
    )


def _mapping(value: Any, *, label: str, keys: frozenset[str]) -> dict[str, Any]:
    if not isinstance(value, dict):
        _fail(_INVALID, f"{label} must be an object")
    actual = set(value.keys())
    if actual != keys:
        _fail(
            _INVALID,
            f"{label} has an unexpected schema",
            missing=sorted(keys - actual),
            extra=sorted(str(key) for key in actual - keys),
        )
    return value


def _sequence(value: Any, *, label: str) -> list[Any]:
    if not isinstance(value, list):
        _fail(_INVALID, f"{label} must be a list")
    return value


def _text(value: Any, *, label: str) -> str:
    if not isinstance(value, str):
        _fail(_INVALID, f"{label} must be a string")
    if not value or value != value.strip():
        _fail(_INVALID, f"{label} must be a non-empty trimmed string")
    return value


def _sha256(value: Any, *, label: str) -> str:
    token = _text(value, label=label)
    if _SHA256_HEX.fullmatch(token) is None:
        _fail(_INVALID, f"{label} must be 64 lowercase hexadecimal characters")
    return token


def _number(
    value: Any,
    *,
    label: str,
    positive: bool = False,
    non_negative: bool = False,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _fail(_INVALID, f"{label} must be a number")
    try:
        number = float(value)
    except (OverflowError, ValueError):
        _fail(_INVALID, f"{label} is outside the finite float range")
    if not math.isfinite(number):
        _fail(_INVALID, f"{label} must be finite")
    if positive and number <= 0.0:
        _fail(_INVALID, f"{label} must be positive")
    if non_negative and number < 0.0:
        _fail(_INVALID, f"{label} must be non-negative")
    return number


def _iso_date(value: Any, *, label: str) -> date:
    if not isinstance(value, str) or not value or value != value.strip():
        _fail(_INVALID, f"{label} must be an ISO date string")
    try:
        return date.fromisoformat(value)
    except ValueError:
        _fail(_INVALID, f"{label} must be an ISO date (YYYY-MM-DD)")


@dataclass(frozen=True, slots=True)
class _Input:
    port_id: str
    flow_id: str
    unit: str
    amount: float


@dataclass(frozen=True, slots=True)
class _Elementary:
    flow_id: str
    unit: str
    amount: float


@dataclass(frozen=True, slots=True)
class _Activity:
    id: str
    facility_id: str
    pts: dict[str, str]
    product_port_id: str
    product_flow_id: str
    product_unit: str
    inputs: dict[str, _Input]
    elementary: tuple[_Elementary, ...]


@dataclass(frozen=True, slots=True)
class _Link:
    supplier_id: str
    supplier_port_id: str
    consumer_id: str
    input_port_id: str
    share: float
    amount: float


def _parse_activities(raw: Any) -> dict[str, _Activity]:
    items = _sequence(raw, label="activities")
    if not items:
        _fail(_INVALID, "at least one activity is required")

    activities: dict[str, _Activity] = {}
    for position, item in enumerate(items):
        label = f"activities[{position}]"
        obj = _mapping(item, label=label, keys=_ACTIVITY_KEYS)

        activity_id = _text(obj["id"], label=f"{label}.id")
        if activity_id in activities:
            _fail(_INVALID, "duplicate activity id", activity_id=activity_id)
        facility_id = _text(obj["facility_id"], label=f"{label}.facility_id")

        pts_obj = _mapping(obj["pts"], label=f"{label}.pts", keys=_PTS_KEYS)
        pts = {
            "source_id": _text(pts_obj["source_id"], label=f"{label}.pts.source_id"),
            "project_id": _text(pts_obj["project_id"], label=f"{label}.pts.project_id"),
            "model_version_id": _text(
                pts_obj["model_version_id"], label=f"{label}.pts.model_version_id"
            ),
            "artifact_id": _text(
                pts_obj["artifact_id"], label=f"{label}.pts.artifact_id"
            ),
            "sha256": _sha256(pts_obj["sha256"], label=f"{label}.pts.sha256"),
        }

        product_obj = _mapping(
            obj["product"], label=f"{label}.product", keys=_PRODUCT_KEYS
        )
        product_port_id = _text(
            product_obj["port_id"], label=f"{label}.product.port_id"
        )
        product_flow_id = _text(
            product_obj["flow_id"], label=f"{label}.product.flow_id"
        )
        product_unit = _text(product_obj["unit"], label=f"{label}.product.unit")

        inputs: dict[str, _Input] = {}
        for input_position, raw_input in enumerate(
            _sequence(obj["inputs"], label=f"{label}.inputs")
        ):
            input_label = f"{label}.inputs[{input_position}]"
            input_obj = _mapping(raw_input, label=input_label, keys=_INPUT_KEYS)
            port_id = _text(input_obj["port_id"], label=f"{input_label}.port_id")
            if port_id in inputs:
                _fail(
                    _INVALID,
                    "duplicate input port id within an activity",
                    activity_id=activity_id,
                    port_id=port_id,
                )
            if port_id == product_port_id:
                _fail(
                    _INVALID,
                    "input port id collides with the activity product port",
                    activity_id=activity_id,
                    port_id=port_id,
                )
            inputs[port_id] = _Input(
                port_id=port_id,
                flow_id=_text(input_obj["flow_id"], label=f"{input_label}.flow_id"),
                unit=_text(input_obj["unit"], label=f"{input_label}.unit"),
                amount=_number(
                    input_obj["amount"], label=f"{input_label}.amount", positive=True
                ),
            )

        elementary: list[_Elementary] = []
        seen_elementary: set[tuple[str, str]] = set()
        for elementary_position, raw_elementary in enumerate(
            _sequence(obj["elementary"], label=f"{label}.elementary")
        ):
            elementary_label = f"{label}.elementary[{elementary_position}]"
            elementary_obj = _mapping(
                raw_elementary, label=elementary_label, keys=_ELEMENTARY_KEYS
            )
            flow_id = _text(
                elementary_obj["flow_id"], label=f"{elementary_label}.flow_id"
            )
            unit = _text(elementary_obj["unit"], label=f"{elementary_label}.unit")
            key = (flow_id, unit)
            if key in seen_elementary:
                _fail(
                    _INVALID,
                    "duplicate elementary flow/unit row",
                    activity_id=activity_id,
                    flow_id=flow_id,
                    unit=unit,
                )
            seen_elementary.add(key)
            elementary.append(
                _Elementary(
                    flow_id=flow_id,
                    unit=unit,
                    amount=_number(
                        elementary_obj["amount"], label=f"{elementary_label}.amount"
                    ),
                )
            )

        activities[activity_id] = _Activity(
            id=activity_id,
            facility_id=facility_id,
            pts=pts,
            product_port_id=product_port_id,
            product_flow_id=product_flow_id,
            product_unit=product_unit,
            inputs=inputs,
            elementary=tuple(elementary),
        )

    return activities


def _parse_links(
    raw: Any, activities: dict[str, _Activity]
) -> list[_Link]:
    items = _sequence(raw, label="links")
    links: list[_Link] = []
    seen: set[tuple[str, str, str, str]] = set()

    for position, item in enumerate(items):
        label = f"links[{position}]"
        obj = _mapping(item, label=label, keys=_LINK_KEYS)

        supplier_id = _text(obj["supplier_id"], label=f"{label}.supplier_id")
        supplier_port_id = _text(
            obj["supplier_port_id"], label=f"{label}.supplier_port_id"
        )
        consumer_id = _text(obj["consumer_id"], label=f"{label}.consumer_id")
        input_port_id = _text(
            obj["input_port_id"], label=f"{label}.input_port_id"
        )

        supplier = activities.get(supplier_id)
        if supplier is None:
            _fail(
                _INVALID,
                "link references an unknown supplier activity",
                supplier_id=supplier_id,
            )
        consumer = activities.get(consumer_id)
        if consumer is None:
            _fail(
                _INVALID,
                "link references an unknown consumer activity",
                consumer_id=consumer_id,
            )

        if supplier_port_id != supplier.product_port_id:
            _fail(
                _PORT_MISMATCH,
                "link supplier port is not the supplier product port",
                supplier_id=supplier_id,
                supplier_port_id=supplier_port_id,
                expected_port_id=supplier.product_port_id,
            )
        consumer_input = consumer.inputs.get(input_port_id)
        if consumer_input is None:
            _fail(
                _PORT_MISMATCH,
                "link target is not an input port of the consumer activity",
                consumer_id=consumer_id,
                input_port_id=input_port_id,
            )
        if (
            supplier.product_flow_id != consumer_input.flow_id
            or supplier.product_unit != consumer_input.unit
        ):
            _fail(
                _PORT_MISMATCH,
                "link ports do not share the same flow identity and unit",
                supplier_id=supplier_id,
                supplier_port_id=supplier_port_id,
                consumer_id=consumer_id,
                input_port_id=input_port_id,
            )

        share = _number(obj["share"], label=f"{label}.share", positive=True)
        if share > 1.0:
            _fail(
                _SHARE_EXCEEDED,
                "link share exceeds one",
                supplier_id=supplier_id,
                consumer_id=consumer_id,
                input_port_id=input_port_id,
                share=share,
            )

        key = (supplier_id, supplier_port_id, consumer_id, input_port_id)
        if key in seen:
            _fail(
                _INVALID,
                "duplicate link",
                supplier_id=supplier_id,
                supplier_port_id=supplier_port_id,
                consumer_id=consumer_id,
                input_port_id=input_port_id,
            )
        seen.add(key)

        links.append(
            _Link(
                supplier_id=supplier_id,
                supplier_port_id=supplier_port_id,
                consumer_id=consumer_id,
                input_port_id=input_port_id,
                share=share,
                amount=consumer_input.amount,
            )
        )

    links.sort(
        key=lambda link: (
            link.supplier_id,
            link.supplier_port_id,
            link.consumer_id,
            link.input_port_id,
        )
    )
    return links


def _parse_demand(
    raw: Any, activities: dict[str, _Activity]
) -> list[tuple[str, str, float]]:
    items = _sequence(raw, label="demand")
    rows: list[tuple[str, str, float]] = []
    seen: set[tuple[str, str]] = set()
    positive = False

    for position, item in enumerate(items):
        label = f"demand[{position}]"
        obj = _mapping(item, label=label, keys=_DEMAND_KEYS)

        activity_id = _text(obj["activity_id"], label=f"{label}.activity_id")
        port_id = _text(obj["port_id"], label=f"{label}.port_id")
        activity = activities.get(activity_id)
        if activity is None:
            _fail(
                _INVALID,
                "demand references an unknown activity",
                activity_id=activity_id,
            )
        if port_id != activity.product_port_id:
            _fail(
                _PORT_MISMATCH,
                "demand is not at the activity product port",
                activity_id=activity_id,
                port_id=port_id,
                expected_port_id=activity.product_port_id,
            )

        amount = _number(obj["amount"], label=f"{label}.amount", non_negative=True)
        key = (activity_id, port_id)
        if key in seen:
            _fail(
                _INVALID,
                "duplicate demand row",
                activity_id=activity_id,
                port_id=port_id,
            )
        seen.add(key)
        positive = positive or amount > 0.0
        rows.append((activity_id, port_id, amount))

    if not positive:
        _fail(_INVALID, "at least one positive final demand is required")

    rows.sort(key=lambda row: (row[0], row[1]))
    return rows


def compile_park_pts(scenario: dict) -> dict:
    """Validate one park scenario and compile its frozen PTS inventory basis."""

    obj = _mapping(scenario, label="scenario", keys=_SCENARIO_KEYS)

    period_start = _iso_date(obj["period_start"], label="period_start")
    period_end = _iso_date(obj["period_end"], label="period_end")
    if period_start >= period_end:
        _fail(
            _INVALID,
            "period_start must be strictly before period_end",
            period_start=period_start.isoformat(),
            period_end=period_end.isoformat(),
        )

    activities = _parse_activities(obj["activities"])
    links = _parse_links(obj["links"], activities)
    demand_rows = _parse_demand(obj["demand"], activities)

    activity_ids = sorted(activities)
    column = {activity_id: index for index, activity_id in enumerate(activity_ids)}
    size = len(activity_ids)

    # Budget each consumer input across its explicit suppliers. Link order is already
    # canonical, so summation and normalization are independent of input order.
    groups: dict[tuple[str, str], list[int]] = defaultdict(list)
    for index, link in enumerate(links):
        groups[(link.consumer_id, link.input_port_id)].append(index)

    effective_share = [0.0] * len(links)
    external_remainder: dict[tuple[str, str], float] = {}
    for key, indices in groups.items():
        total = 0.0
        for index in indices:
            total += links[index].share
        if total > 1.0 + _SHARE_TOLERANCE:
            _fail(
                _SHARE_EXCEEDED,
                "link shares materially exceed the input budget",
                activity_id=key[0],
                input_port_id=key[1],
                total_share=total,
            )
        if total >= 1.0 - _SHARE_TOLERANCE:
            # A budget that closes to roundoff is normalized to exactly balance.
            for index in indices:
                effective_share[index] = links[index].share / total
            external_remainder[key] = 0.0
        else:
            for index in indices:
                effective_share[index] = links[index].share
            external_remainder[key] = 1.0 - total

    # G is the identity scaling operator minus every explicit supply contribution.
    G: list[list[float]] = [
        [1.0 if row == column_index else 0.0 for column_index in range(size)]
        for row in range(size)
    ]
    internal_links: list[dict[str, Any]] = []
    for index, link in enumerate(links):
        supplier = column[link.supplier_id]
        consumer = column[link.consumer_id]
        share = float(effective_share[index])
        coefficient = float(link.amount * share)
        if not math.isfinite(coefficient):
            _fail(
                _INVALID,
                "link coefficient is not finite",
                supplier_id=link.supplier_id,
                consumer_id=link.consumer_id,
                input_port_id=link.input_port_id,
            )
        G[supplier][consumer] -= coefficient
        internal_links.append(
            {
                "supplier_id": link.supplier_id,
                "supplier_port_id": link.supplier_port_id,
                "consumer_id": link.consumer_id,
                "input_port_id": link.input_port_id,
                "share": share,
                "coefficient": coefficient,
            }
        )

    for row in G:
        for value in row:
            if not math.isfinite(value):
                _fail(_INVALID, "G overflowed the finite float range")

    # Elementary rows are the sorted global union of every signed inventory key.
    elementary_keys = sorted(
        {
            (entry.flow_id, entry.unit)
            for activity in activities.values()
            for entry in activity.elementary
        }
    )
    elementary_row = {
        key: index for index, key in enumerate(elementary_keys)
    }
    B: list[list[float]] = [[0.0] * size for _ in elementary_keys]
    for column_index, activity_id in enumerate(activity_ids):
        for entry in activities[activity_id].elementary:
            B[elementary_row[(entry.flow_id, entry.unit)]][column_index] = float(
                entry.amount
            )

    # E holds the externally sourced remainder of each partially covered input port.
    external_rows: list[dict[str, str]] = []
    external_basis: list[dict[str, Any]] = []
    E: list[list[float]] = []
    for activity_id in activity_ids:
        activity = activities[activity_id]
        for port_id in sorted(activity.inputs):
            input_port = activity.inputs[port_id]
            remainder = external_remainder.get((activity_id, port_id), 1.0)
            if remainder <= 0.0:
                continue
            coefficient = float(input_port.amount * remainder)
            if not math.isfinite(coefficient):
                _fail(
                    _INVALID,
                    "external remainder coefficient is not finite",
                    activity_id=activity_id,
                    port_id=port_id,
                )
            row = [0.0] * size
            row[column[activity_id]] = coefficient
            E.append(row)
            row_identity = {
                "activity_id": activity_id,
                "port_id": port_id,
                "flow_id": input_port.flow_id,
                "unit": input_port.unit,
            }
            external_rows.append(row_identity)
            external_basis.append({**row_identity, "coefficient": coefficient})

    d = [0.0] * size
    for activity_id, _port_id, amount in demand_rows:
        d[column[activity_id]] = float(amount)

    basis_activities = []
    for activity_id in activity_ids:
        activity = activities[activity_id]
        basis_activities.append(
            {
                "id": activity.id,
                "facility_id": activity.facility_id,
                "pts": {
                    "source_id": activity.pts["source_id"],
                    "project_id": activity.pts["project_id"],
                    "model_version_id": activity.pts["model_version_id"],
                    "artifact_id": activity.pts["artifact_id"],
                    "sha256": activity.pts["sha256"],
                },
                "product": {
                    "port_id": activity.product_port_id,
                    "flow_id": activity.product_flow_id,
                    "unit": activity.product_unit,
                },
                "inputs": [
                    {
                        "port_id": input_port.port_id,
                        "flow_id": input_port.flow_id,
                        "unit": input_port.unit,
                        "amount": input_port.amount,
                    }
                    for _port_id, input_port in sorted(activity.inputs.items())
                ],
                "elementary": [
                    {
                        "flow_id": entry.flow_id,
                        "unit": entry.unit,
                        "amount": entry.amount,
                    }
                    for entry in sorted(
                        activity.elementary, key=lambda item: (item.flow_id, item.unit)
                    )
                ],
            }
        )

    basis_payload = {
        "version": VERSION,
        "period": {
            "start": period_start.isoformat(),
            "end": period_end.isoformat(),
        },
        "activities": basis_activities,
        "links": internal_links,
        "external": external_basis,
        "demand": [
            {"activity_id": activity_id, "port_id": port_id, "amount": amount}
            for activity_id, port_id, amount in demand_rows
        ],
    }

    return {
        "version": VERSION,
        "basis_sha256": canonical_json_sha256(basis_payload),
        "activity_ids": activity_ids,
        "G": G,
        "B": B,
        "E": E,
        "d": d,
        "elementary_rows": [
            {"flow_id": flow_id, "unit": unit} for flow_id, unit in elementary_keys
        ],
        "external_rows": external_rows,
        "internal_links": internal_links,
    }
