"""Freeze the foreground park PTS inventory from one validated activity solve.

The composition stage has already turned verified package bindings into the
technology matrix ``G`` and the final-demand vector ``d``. This stage asks the
provider for one scaled activity vector, re-checks that vector against ``G``
independently of the residual the provider reports, and projects it onto the
compiled elementary, external and internal rows. It states a foreground net
inventory only: it is not a full LCIA result and not a certified footprint.
"""

from __future__ import annotations

import math
from typing import TYPE_CHECKING, Any, NoReturn

from ..errors import AnalysisError, UpstreamError
from .park_pts_composition import compile_park_pts

if TYPE_CHECKING:
    from ..adapters.nebula_lca import NebulaLCAClient

SOLVE_RESULT_SCHEMA_VERSION = "park-activity-solve-result/v1"
INVENTORY_SCHEMA_VERSION = "park-pts-inventory/v1"

_RELATIVE_TOLERANCE = 1e-10
_MAX_CONDITION_NUMBER = 1e10

_RESULT_KEYS = frozenset(
    {
        "schema_version",
        "basis_sha256",
        "activity_ids",
        "activity",
        "condition_number",
        "max_relative_residual",
        "engine",
    }
)
_ENGINE_KEYS = frozenset({"version", "commit"})

_INVALID_RESPONSE = "PARK_PTS_SOLVE_RESPONSE_INVALID"
_RESULT_NONFINITE = "PARK_PTS_RESULT_NONFINITE"


def _reject(message: str, **details: Any) -> NoReturn:
    raise UpstreamError(
        code=_INVALID_RESPONSE,
        message=message,
        status_code=502,
        details=details,
    )


def _nonfinite(message: str, **details: Any) -> NoReturn:
    raise AnalysisError(
        code=_RESULT_NONFINITE,
        message=message,
        status_code=422,
        details=details,
    )


def _finite_number(value: Any, *, field: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _reject("solve result field must be a number", field=field)
    try:
        number = float(value)
    except (OverflowError, ValueError):
        _reject("solve result field is outside the finite float range", field=field)
    if not math.isfinite(number):
        _reject("solve result field must be finite", field=field)
    return number


def _validate_engine(raw: Any) -> None:
    if not isinstance(raw, dict) or set(raw) != _ENGINE_KEYS:
        _reject("solve result engine identity is invalid")
    version = raw["version"]
    if not isinstance(version, str) or not version.strip():
        _reject("solve result engine version is blank")
    commit = raw["commit"]
    if commit is not None and (not isinstance(commit, str) or not commit.strip()):
        _reject("solve result engine commit is neither non-blank text nor null")


def _validate_solve_result(payload: Any, compiled: dict[str, Any]) -> list[float]:
    if not isinstance(payload, dict):
        _reject("solve result is not an object")
    actual_keys = set(payload)
    if actual_keys != _RESULT_KEYS:
        _reject(
            "solve result has an unexpected schema",
            missing=sorted(_RESULT_KEYS - actual_keys),
            extra=sorted(str(key) for key in actual_keys - _RESULT_KEYS),
        )
    if payload["schema_version"] != SOLVE_RESULT_SCHEMA_VERSION:
        _reject(
            "solve result has an unsupported schema version",
            schema_version=payload["schema_version"],
        )
    expected_basis = compiled["basis_sha256"]
    if payload["basis_sha256"] != expected_basis:
        _reject(
            "solve result answers a different compiled basis",
            expected_basis_sha256=expected_basis,
            actual_basis_sha256=payload["basis_sha256"],
        )
    expected_ids = compiled["activity_ids"]
    if payload["activity_ids"] != expected_ids:
        _reject(
            "solve result activity identities differ from the compiled basis",
            expected_activity_ids=expected_ids,
            actual_activity_ids=payload["activity_ids"],
        )
    raw_activity = payload["activity"]
    if not isinstance(raw_activity, list) or len(raw_activity) != len(expected_ids):
        _reject(
            "solve result activity vector is not aligned with the activity identities",
            expected_length=len(expected_ids),
            actual_length=len(raw_activity) if isinstance(raw_activity, list) else None,
        )
    activity: list[float] = []
    for index, value in enumerate(raw_activity):
        number = _finite_number(value, field=f"activity[{index}]")
        if number < 0.0:
            _reject(
                "solve result activity vector contains a negative amount",
                activity_id=expected_ids[index],
            )
        activity.append(number)
    condition_number = _finite_number(
        payload["condition_number"], field="condition_number"
    )
    if not 1.0 <= condition_number <= _MAX_CONDITION_NUMBER:
        _reject(
            "solve result condition number is outside the accepted range",
            condition_number=condition_number,
        )
    max_relative_residual = _finite_number(
        payload["max_relative_residual"], field="max_relative_residual"
    )
    if not 0.0 <= max_relative_residual <= _RELATIVE_TOLERANCE:
        _reject(
            "solve result reported residual is outside the accepted range",
            max_relative_residual=max_relative_residual,
        )
    _validate_engine(payload["engine"])
    return activity


def _confirm_balance(compiled: dict[str, Any], activity: list[float]) -> None:
    """Re-solve ``G x = d`` here instead of trusting the asserted residual.

    Each row is judged against its own ``|G| @ |x| + |d|`` scale so a tiny
    absolute residual on a large row cannot hide a real imbalance.
    """
    matrix = compiled["G"]
    demand = compiled["d"]
    if len(matrix) != len(activity) or len(demand) != len(activity):
        _reject("compiled balance dimensions do not match the solved activity vector")
    for row_index, (row, target) in enumerate(zip(matrix, demand)):
        target = float(target)
        if len(row) != len(activity):
            _reject(
                "compiled balance row is not aligned with the activity vector",
                row=row_index,
            )
        total = 0.0
        scale = abs(target)
        for column_index, (coefficient, amount) in enumerate(zip(row, activity)):
            term = float(coefficient) * amount
            if not math.isfinite(term):
                _reject(
                    "independent balance arithmetic is not finite",
                    row=row_index,
                    column=column_index,
                )
            total += term
            scale += abs(term)
            if not math.isfinite(total) or not math.isfinite(scale):
                _reject(
                    "independent balance arithmetic is not finite",
                    row=row_index,
                    column=column_index,
                )
        residual = abs(total - target)
        if not math.isfinite(residual):
            _reject("independent balance residual is not finite", row=row_index)
        if residual > _RELATIVE_TOLERANCE * scale:
            _reject(
                "solve result does not satisfy the compiled G x = d balance",
                row=row_index,
                activity_id=compiled["activity_ids"][row_index],
                absolute_residual=residual,
                row_scale=scale,
            )


def _dot_row(
    row: list[float],
    activity: list[float],
    *,
    row_index: int,
    kind: str,
) -> float:
    total = 0.0
    for column_index, (coefficient, amount) in enumerate(zip(row, activity)):
        term = float(coefficient) * amount
        if not math.isfinite(term):
            _nonfinite(
                "inventory projection overflowed the finite float range",
                kind=kind,
                row_index=row_index,
                column_index=column_index,
            )
        total += term
        if not math.isfinite(total):
            _nonfinite(
                "inventory projection overflowed the finite float range",
                kind=kind,
                row_index=row_index,
                column_index=column_index,
            )
    return total


def _project(
    compiled: dict[str, Any], activity: list[float]
) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
]:
    activity_ids = compiled["activity_ids"]
    column = {activity_id: index for index, activity_id in enumerate(activity_ids)}

    activities = [
        {"activity_id": activity_id, "amount": activity[index]}
        for index, activity_id in enumerate(activity_ids)
    ]

    # Every compiled row is emitted, including an exact zero: a zero row is a real
    # inventory statement here, not a gap in coverage.
    elementary_inventory = []
    for row_index, row in enumerate(compiled["elementary_rows"]):
        amount = _dot_row(
            compiled["B"][row_index],
            activity,
            row_index=row_index,
            kind="elementary_inventory",
        )
        elementary_inventory.append({**row, "amount": amount})

    external_inputs = []
    for row_index, row in enumerate(compiled["external_rows"]):
        amount = _dot_row(
            compiled["E"][row_index],
            activity,
            row_index=row_index,
            kind="external_inputs",
        )
        external_inputs.append({**row, "amount": amount})

    internal_exchanges = []
    for link_index, link in enumerate(compiled["internal_links"]):
        consumer_amount = activity[column[link["consumer_id"]]]
        amount = consumer_amount * float(link["coefficient"])
        if not math.isfinite(amount):
            _nonfinite(
                "internal exchange amount overflowed the finite float range",
                link_index=link_index,
            )
        internal_exchanges.append({**link, "amount": amount})

    return activities, elementary_inventory, external_inputs, internal_exchanges


def solve_park_pts_inventory(
    scenario: dict, *, lca: NebulaLCAClient
) -> dict:
    """Solve one compiled park scenario and freeze its foreground inventory.

    The caller has already built ``scenario`` from verified package bindings;
    this function compiles it, performs exactly one provider solve, validates
    and independently balances the answer, and then applies it to the compiled
    rows.
    """
    compiled = compile_park_pts(scenario)
    response = lca.solve_park_activity(compiled)
    receipt = response.payload
    activity = _validate_solve_result(receipt, compiled)
    _confirm_balance(compiled, activity)
    activities, elementary_inventory, external_inputs, internal_exchanges = _project(
        compiled, activity
    )

    background = (
        "unresolved"
        if any(item["amount"] > 0.0 for item in external_inputs)
        else "not_required"
    )
    coverage = {"scope": "foreground_inventory", "background": background}

    return {
        "schema_version": INVENTORY_SCHEMA_VERSION,
        "basis_sha256": compiled["basis_sha256"],
        "activities": activities,
        "elementary_inventory": elementary_inventory,
        "external_inputs": external_inputs,
        "internal_exchanges": internal_exchanges,
        "coverage": coverage,
        "solve_receipt": receipt,
    }
