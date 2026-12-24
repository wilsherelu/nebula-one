import copy
import pytest
from nebula_one.analysis.solved_mfa import _split_reference_output


def _make_snapshot(demand=1.0, receipt=True):
    source = {"exchange_id": "a", "flow_uuid": "f", "amount": 2.0, "unit": "kg", "direction": "output", "exchange_type": "technosphere"}
    target = {"exchange_id": "b", "flow_uuid": "f", "amount": 1.0, "unit": "kg", "direction": "input", "exchange_type": "technosphere"}
    snapshot = {"scaled_technosphere_exchanges": [source, target], "boundary_flows": []}
    if receipt:
        snapshot["provider_receipt"] = {"calculation_basis": {"demand": [{"reference_flow_uuid": "f", "amount": demand, "unit": "kg"}]}}
    return snapshot, source, target


def _amount_of(result):
    if isinstance(result, dict):
        return result["amount"]
    return getattr(result, "amount", result)


def test_split_reference_output_ok():
    snapshot, source, target = _make_snapshot()
    before = copy.deepcopy(source)
    result = _split_reference_output(snapshot, source, target, [("a", "b")], 1e-9)
    assert result is not None
    assert _amount_of(result) == pytest.approx(1.0)
    assert source == before


def test_split_reference_output_extra_edge():
    snapshot, source, target = _make_snapshot()
    snapshot["scaled_technosphere_exchanges"].append(
        {"exchange_id": "c", "flow_uuid": "f", "amount": 1.0, "unit": "kg", "direction": "input", "exchange_type": "technosphere"}
    )
    assert _split_reference_output(snapshot, source, target, [("a", "b"), ("a", "c")], 1e-9) is None


def test_split_reference_output_demand_mismatch():
    snapshot, source, target = _make_snapshot(demand=5.0)
    assert _split_reference_output(snapshot, source, target, [("a", "b")], 1e-9) is None


def test_split_reference_output_missing_receipt():
    snapshot, source, target = _make_snapshot(receipt=False)
    assert _split_reference_output(snapshot, source, target, [("a", "b")], 1e-9) is None
