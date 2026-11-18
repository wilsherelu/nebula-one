"""Validate and bind an exact Nebula LCA park PTS boundary package.

The LCA exporter publishes a closed wire document; One treats it as untrusted
content and verifies its shape, identities and digest here. This module performs
no I/O and never consults a provider: the caller must acquire the package through
a trusted channel.
"""

from __future__ import annotations

import copy
import math
import re
from typing import Any, NoReturn

from ..errors import AnalysisError
from ..hashing import canonical_json_sha256

SCHEMA_VERSION = "park-pts-boundary/v1"

_INVALID = "PARK_PTS_BOUNDARY_INVALID"
_HASH_MISMATCH = "PARK_PTS_BOUNDARY_HASH_MISMATCH"
_PIN_MISMATCH = "PARK_PTS_BOUNDARY_PIN_MISMATCH"
_PRODUCT_NOT_FOUND = "PARK_PTS_BOUNDARY_PRODUCT_NOT_FOUND"

_SHA256_LOWER = re.compile(r"\A[0-9a-f]{64}\Z")
_SHA256_ANY = re.compile(r"\A[0-9a-fA-F]{64}\Z")

_DOCUMENT_KEYS = frozenset({"schema_version", "source", "products", "sha256"})
_SOURCE_KEYS = frozenset(
    {
        "source_id",
        "project_id",
        "model_version_id",
        "model_version_number",
        "artifact_id",
        "published_version",
        "version_graph_sha256",
    }
)
_PRODUCT_ENTRY_KEYS = frozenset({"product", "label", "inputs", "elementary"})
_PRODUCT_KEYS = frozenset({"port_id", "flow_id", "unit"})
_INPUT_KEYS = frozenset({"port_id", "flow_id", "unit", "amount"})
_ELEMENTARY_KEYS = frozenset({"flow_id", "unit", "direction", "amount"})
_PIN_KEYS = frozenset(
    {"source_id", "project_id", "model_version_id", "artifact_id", "sha256"}
)
_PIN_FIELDS = ("source_id", "project_id", "model_version_id", "artifact_id", "sha256")
_DIRECTIONS = frozenset({"input", "output"})
_DIGEST_KEYS = ("schema_version", "source", "products")


def _fail(code: str, message: str, **details: Any) -> NoReturn:
    raise AnalysisError(
        code=code,
        message=message,
        status_code=422,
        details=details,
    )


def _mapping(
    value: Any, *, label: str, keys: frozenset[str], code: str = _INVALID
) -> dict[str, Any]:
    if not isinstance(value, dict):
        _fail(code, f"{label} must be an object", label=label)
    actual = set(value.keys())
    if actual != keys:
        _fail(
            code,
            f"{label} has an unexpected schema",
            label=label,
            missing=sorted(keys - actual),
            extra=sorted(str(key) for key in actual - keys),
        )
    return value


def _sequence(value: Any, *, label: str, code: str = _INVALID) -> list[Any]:
    if not isinstance(value, list):
        _fail(code, f"{label} must be a list", label=label)
    return value


def _utf8(value: Any, *, label: str, code: str = _INVALID) -> str:
    if not isinstance(value, str):
        _fail(code, f"{label} must be a string", label=label)
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        _fail(code, f"{label} must be valid UTF-8", label=label)
    return value


def _text(value: Any, *, label: str, code: str = _INVALID) -> str:
    token = _utf8(value, label=label, code=code)
    if not token or token != token.strip():
        _fail(code, f"{label} must be a non-empty trimmed string", label=label)
    return token


def _label(value: Any, *, label: str, code: str = _INVALID) -> str:
    token = _utf8(value, label=label, code=code)
    if not token.strip():
        _fail(code, f"{label} must be non-blank", label=label)
    return token


def _sha256(
    value: Any,
    *,
    label: str,
    allow_uppercase: bool = False,
    code: str = _INVALID,
) -> str:
    token = _text(value, label=label, code=code)
    pattern = _SHA256_ANY if allow_uppercase else _SHA256_LOWER
    if pattern.fullmatch(token) is None:
        expectation = (
            "64 hexadecimal characters"
            if allow_uppercase
            else "64 lowercase hexadecimal characters"
        )
        _fail(code, f"{label} must be {expectation}", label=label)
    return token


def _positive_int(value: Any, *, label: str, code: str = _INVALID) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        _fail(code, f"{label} must be a strict positive integer", label=label)
    return value


def _number(
    value: Any,
    *,
    label: str,
    positive: bool = False,
    non_negative: bool = False,
    code: str = _INVALID,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _fail(code, f"{label} must be a number", label=label)
    try:
        number = float(value)
    except (OverflowError, ValueError):
        _fail(code, f"{label} is outside the finite float range", label=label)
    if not math.isfinite(number):
        _fail(code, f"{label} must be finite", label=label)
    if positive and number <= 0.0:
        _fail(code, f"{label} must be positive", label=label)
    if non_negative and number < 0.0:
        _fail(code, f"{label} must be non-negative", label=label)
    return number


def _validate_source(source: Any) -> None:
    obj = _mapping(source, label="source", keys=_SOURCE_KEYS)
    _text(obj["source_id"], label="source.source_id")
    _text(obj["project_id"], label="source.project_id")
    _text(obj["model_version_id"], label="source.model_version_id")
    _positive_int(
        obj["model_version_number"], label="source.model_version_number"
    )
    _text(obj["artifact_id"], label="source.artifact_id")
    _positive_int(obj["published_version"], label="source.published_version")
    _sha256(
        obj["version_graph_sha256"],
        label="source.version_graph_sha256",
        allow_uppercase=True,
    )


def _validate_products(products: Any) -> None:
    items = _sequence(products, label="products")
    if not items:
        _fail(_INVALID, "at least one product is required", label="products")

    seen_product_ports: set[str] = set()
    for position, item in enumerate(items):
        label = f"products[{position}]"
        entry = _mapping(item, label=label, keys=_PRODUCT_ENTRY_KEYS)

        product = _mapping(
            entry["product"], label=f"{label}.product", keys=_PRODUCT_KEYS
        )
        port_id = _text(product["port_id"], label=f"{label}.product.port_id")
        _text(product["flow_id"], label=f"{label}.product.flow_id")
        _text(product["unit"], label=f"{label}.product.unit")
        if port_id in seen_product_ports:
            _fail(
                _INVALID,
                "duplicate product port id",
                label=label,
                port_id=port_id,
            )
        seen_product_ports.add(port_id)

        _label(entry["label"], label=f"{label}.label")

        seen_input_ports: set[str] = set()
        seen_input_rows: set[tuple[str, str]] = set()
        for input_position, raw_input in enumerate(
            _sequence(entry["inputs"], label=f"{label}.inputs")
        ):
            input_label = f"{label}.inputs[{input_position}]"
            input_obj = _mapping(raw_input, label=input_label, keys=_INPUT_KEYS)

            input_port_id = _text(
                input_obj["port_id"], label=f"{input_label}.port_id"
            )
            if input_port_id == port_id:
                _fail(
                    _INVALID,
                    "input port id collides with the product port",
                    label=input_label,
                    port_id=input_port_id,
                )
            if input_port_id in seen_input_ports:
                _fail(
                    _INVALID,
                    "duplicate input port id within a product",
                    label=input_label,
                    port_id=input_port_id,
                )
            seen_input_ports.add(input_port_id)

            flow_id = _text(
                input_obj["flow_id"], label=f"{input_label}.flow_id"
            )
            unit = _text(input_obj["unit"], label=f"{input_label}.unit")
            row = (flow_id, unit)
            if row in seen_input_rows:
                _fail(
                    _INVALID,
                    "duplicate input flow/unit row within a product",
                    label=input_label,
                    flow_id=flow_id,
                    unit=unit,
                )
            seen_input_rows.add(row)

            _number(
                input_obj["amount"], label=f"{input_label}.amount", positive=True
            )

        seen_elementary: set[tuple[str, str, str]] = set()
        for elementary_position, raw_elementary in enumerate(
            _sequence(entry["elementary"], label=f"{label}.elementary")
        ):
            elementary_label = f"{label}.elementary[{elementary_position}]"
            elementary_obj = _mapping(
                raw_elementary, label=elementary_label, keys=_ELEMENTARY_KEYS
            )

            flow_id = _text(
                elementary_obj["flow_id"], label=f"{elementary_label}.flow_id"
            )
            unit = _text(
                elementary_obj["unit"], label=f"{elementary_label}.unit"
            )
            direction = _text(
                elementary_obj["direction"],
                label=f"{elementary_label}.direction",
            )
            if direction not in _DIRECTIONS:
                _fail(
                    _INVALID,
                    "elementary direction must be input or output",
                    label=elementary_label,
                    direction=direction,
                )

            row = (flow_id, unit, direction)
            if row in seen_elementary:
                _fail(
                    _INVALID,
                    "duplicate elementary flow/unit/direction row within a product",
                    label=elementary_label,
                    flow_id=flow_id,
                    unit=unit,
                    direction=direction,
                )
            seen_elementary.add(row)

            _number(
                elementary_obj["amount"],
                label=f"{elementary_label}.amount",
                non_negative=True,
            )


def _validate_document(document: Any) -> dict[str, Any]:
    obj = _mapping(document, label="document", keys=_DOCUMENT_KEYS)

    schema_version = obj["schema_version"]
    if not isinstance(schema_version, str) or schema_version != SCHEMA_VERSION:
        _fail(
            _INVALID,
            "unsupported boundary schema version",
            label="schema_version",
            schema_version=schema_version,
        )

    _validate_source(obj["source"])
    _validate_products(obj["products"])

    declared = _sha256(obj["sha256"], label="sha256")
    computed = canonical_json_sha256(
        {key: obj[key] for key in _DIGEST_KEYS}
    )
    if computed != declared:
        _fail(
            _HASH_MISMATCH,
            "boundary digest does not match its content",
            declared_sha256=declared,
            computed_sha256=computed,
        )

    return obj


def _validate_expected_pin(expected_pin: Any) -> dict[str, str]:
    obj = _mapping(expected_pin, label="expected_pin", keys=_PIN_KEYS)
    return {
        "source_id": _text(obj["source_id"], label="expected_pin.source_id"),
        "project_id": _text(obj["project_id"], label="expected_pin.project_id"),
        "model_version_id": _text(
            obj["model_version_id"], label="expected_pin.model_version_id"
        ),
        "artifact_id": _text(
            obj["artifact_id"], label="expected_pin.artifact_id"
        ),
        "sha256": _sha256(obj["sha256"], label="expected_pin.sha256"),
    }


def validate_park_pts_boundary(document: dict) -> dict:
    """Verify one LCA boundary package and return a defensive deep copy."""

    verified = _validate_document(document)
    return copy.deepcopy(verified)


def bind_park_pts_product(
    document: dict,
    *,
    expected_pin: dict,
    product_port_id: str,
    activity_id: str,
    facility_id: str,
) -> dict:
    """Bind one exact product column to One's park PTS activity shape."""

    verified = _validate_document(document)
    pin = _validate_expected_pin(expected_pin)

    actual_pin = {
        "source_id": verified["source"]["source_id"],
        "project_id": verified["source"]["project_id"],
        "model_version_id": verified["source"]["model_version_id"],
        "artifact_id": verified["source"]["artifact_id"],
        "sha256": verified["sha256"],
    }
    mismatched = [field for field in _PIN_FIELDS if pin[field] != actual_pin[field]]
    if mismatched:
        _fail(
            _PIN_MISMATCH,
            "expected pin does not match the boundary package",
            mismatched_fields=mismatched,
            expected={field: pin[field] for field in mismatched},
            actual={field: actual_pin[field] for field in mismatched},
        )

    product_port_id = _text(product_port_id, label="product_port_id")
    activity_id = _text(activity_id, label="activity_id")
    facility_id = _text(facility_id, label="facility_id")

    selected = next(
        (
            entry
            for entry in verified["products"]
            if entry["product"]["port_id"] == product_port_id
        ),
        None,
    )
    if selected is None:
        _fail(
            _PRODUCT_NOT_FOUND,
            "product port is not present in the boundary package",
            product_port_id=product_port_id,
            available_product_port_ids=[
                entry["product"]["port_id"] for entry in verified["products"]
            ],
        )

    totals: dict[tuple[str, str], float] = {}
    for entry in selected["elementary"]:
        key = (entry["flow_id"], entry["unit"])
        sign = 1.0 if entry["direction"] == "output" else -1.0
        totals[key] = totals.get(key, 0.0) + sign * float(entry["amount"])

    elementary: list[dict[str, Any]] = []
    for flow_id, unit in sorted(totals):
        amount = totals[(flow_id, unit)]
        if not math.isfinite(amount):
            _fail(
                _INVALID,
                "aggregated elementary amount is not finite",
                product_port_id=product_port_id,
                flow_id=flow_id,
                unit=unit,
            )
        elementary.append(
            {"flow_id": flow_id, "unit": unit, "amount": amount}
        )

    return {
        "activity": {
            "id": activity_id,
            "facility_id": facility_id,
            "pts": dict(actual_pin),
            "product": copy.deepcopy(selected["product"]),
            "inputs": copy.deepcopy(selected["inputs"]),
            "elementary": elementary,
        },
        "label": selected["label"],
        "source": copy.deepcopy(verified["source"]),
        "elementary_by_direction": copy.deepcopy(selected["elementary"]),
    }
