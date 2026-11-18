"""Immutable, application-scoped park PTS revisions and their frozen inventories.

The workspace stores what an operator submitted, never a derived solve: a save
is an exact JSON document digested with ``canonical_json_sha256``. Freezing
re-reads that document, re-verifies every bound boundary package, rebuilds the
compiler scenario from those verified bindings, and asks the configured One
LCA client for exactly one solve. The stored result keeps both the solve payload
and the independently bound directional inventories that produced it.
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime, timezone
from typing import Any
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..adapters.nebula_lca import NebulaLCAClient
from ..analysis.park_pts_boundary import (
    bind_park_pts_product,
    validate_park_pts_boundary,
)
from ..analysis.park_pts_inventory import solve_park_pts_inventory
from ..database import Database
from ..errors import DomainError
from ..hashing import canonical_json_sha256
from ..models import new_id, utcnow
from ..runtime_models import Entity, ParkPtsRevision
from .runtime_support import require_application

# Pydantic v2 evaluates ``pattern`` with Rust regex, which has no \A/\Z anchors;
# a fullmatch validator below still rejects a trailing newline that ``$`` allows.
_SHA256_PATTERN = r"^[0-9a-f]{64}$"
_SHA256_FULL = re.compile(r"[0-9a-f]{64}")
_ID_MAX_LENGTH = 255
_DOCUMENT_LIMIT = 256
_BINDING_LIMIT = 256
_LINK_LIMIT = 1024
_DEMAND_LIMIT = 256


def _finite(
    value: Any,
    *,
    label: str,
    positive: bool = False,
    non_negative: bool = False,
) -> float:
    """Reject booleans and non-finite numbers, then return a real float."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a finite number")
    try:
        number = float(value)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{label} is outside the finite float range") from exc
    if not math.isfinite(number):
        raise ValueError(f"{label} must be finite")
    if positive and number <= 0.0:
        raise ValueError(f"{label} must be positive")
    if non_negative and number < 0.0:
        raise ValueError(f"{label} must be non-negative")
    return number


def _trimmed(value: str, *, label: str) -> str:
    if not isinstance(value, str) or not value or value != value.strip():
        raise ValueError(f"{label} must be a non-empty trimmed string")
    return value


class _ClosedModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PtsPin(_ClosedModel):
    source_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    project_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    model_version_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    artifact_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    sha256: str = Field(pattern=_SHA256_PATTERN)

    @field_validator("source_id", "project_id", "model_version_id", "artifact_id")
    @classmethod
    def _validated_text(cls, value: str) -> str:
        return _trimmed(value, label="expected_pin field")

    @field_validator("sha256")
    @classmethod
    def _validated_sha256(cls, value: str) -> str:
        if _SHA256_FULL.fullmatch(value) is None:
            raise ValueError("sha256 must be 64 lowercase hex characters")
        return value


class PtsPosition(_ClosedModel):
    x: float
    y: float

    @field_validator("x", "y", mode="before")
    @classmethod
    def _finite_coordinate(cls, value: Any) -> float:
        return _finite(value, label="position coordinate")


class PtsBinding(_ClosedModel):
    activity_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    facility_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    product_port_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    expected_pin: PtsPin

    @field_validator("activity_id", "facility_id", "product_port_id")
    @classmethod
    def _validated_text(cls, value: str) -> str:
        return _trimmed(value, label="binding id")


class PtsLink(_ClosedModel):
    supplier_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    supplier_port_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    consumer_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    input_port_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    share: float

    @field_validator("supplier_id", "supplier_port_id", "consumer_id", "input_port_id")
    @classmethod
    def _validated_text(cls, value: str) -> str:
        return _trimmed(value, label="link id")

    @field_validator("share", mode="before")
    @classmethod
    def _validated_share(cls, value: Any) -> float:
        share = _finite(value, label="link share", positive=True)
        if share > 1.0:
            raise ValueError("link share cannot exceed one")
        return share


class PtsDemandRow(_ClosedModel):
    activity_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    port_id: str = Field(min_length=1, max_length=_ID_MAX_LENGTH)
    amount: float

    @field_validator("activity_id", "port_id")
    @classmethod
    def _validated_text(cls, value: str) -> str:
        return _trimmed(value, label="demand id")

    @field_validator("amount", mode="before")
    @classmethod
    def _validated_amount(cls, value: Any) -> float:
        return _finite(value, label="demand amount", non_negative=True)


class ParkPtsContent(_ClosedModel):
    """The exact closed content document a revision stores."""

    period_start: str
    period_end: str
    documents: list[dict[str, Any]] = Field(max_length=_DOCUMENT_LIMIT)
    bindings: list[PtsBinding] = Field(max_length=_BINDING_LIMIT)
    links: list[PtsLink] = Field(max_length=_LINK_LIMIT)
    demand: list[PtsDemandRow] = Field(max_length=_DEMAND_LIMIT)
    positions: dict[str, PtsPosition]

    @field_validator("period_start", "period_end")
    @classmethod
    def _exact_iso_date(cls, value: str) -> str:
        if not isinstance(value, str) or not value or value != value.strip():
            raise ValueError("period bound must be an exact ISO date")
        try:
            parsed = date.fromisoformat(value)
        except ValueError as exc:
            raise ValueError("period bound must be an exact ISO date (YYYY-MM-DD)") from exc
        if parsed.isoformat() != value:
            raise ValueError("period bound must be an exact ISO date (YYYY-MM-DD)")
        return value

    @model_validator(mode="after")
    def _ordered_period(self) -> "ParkPtsContent":
        if date.fromisoformat(self.period_start) >= date.fromisoformat(self.period_end):
            raise ValueError("period_start must be strictly before period_end")
        return self

    @field_validator("positions")
    @classmethod
    def _validated_position_ids(
        cls, value: dict[str, PtsPosition]
    ) -> dict[str, PtsPosition]:
        for activity_id in value:
            if (
                not isinstance(activity_id, str)
                or not activity_id
                or activity_id != activity_id.strip()
                or len(activity_id) > _ID_MAX_LENGTH
            ):
                raise ValueError("position key must be a non-empty trimmed activity id")
        return value


class ParkPtsSaveRequest(_ClosedModel):
    request_id: UUID
    parent_id: UUID | None = None
    content: ParkPtsContent


def _utc(value: datetime | None) -> datetime | None:
    """SQLite reloads a timezone-aware column without tzinfo; pin it back to UTC."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _summary(revision: ParkPtsRevision) -> dict[str, Any]:
    return {
        "id": revision.id,
        "number": revision.number,
        "parent_id": revision.parent_id,
        "status": revision.status,
        "content_sha256": revision.content_sha256,
        "created_at": _utc(revision.created_at),
        "frozen_at": _utc(revision.frozen_at),
    }


def _detail(revision: ParkPtsRevision) -> dict[str, Any]:
    return {
        **_summary(revision),
        "application_id": revision.application_id,
        "park_id": revision.park_id,
        "content": revision.content,
        "result": revision.result,
    }


class ParkPtsRevisionService:
    def __init__(self, database: Database, client: NebulaLCAClient) -> None:
        self.database = database
        self.client = client

    # -- scope -------------------------------------------------------------
    def _require_park(
        self, db: Session, application_id: str, park_id: str
    ) -> Entity:
        require_application(db, application_id)
        park = db.get(Entity, park_id)
        if (
            park is None
            or park.application_id != application_id
            or park.entity_type != "park"
            or park.status != "active"
        ):
            raise DomainError(
                code="PARK_NOT_FOUND",
                message=f"active park entity not found: {park_id}",
                status_code=404,
            )
        return park

    def _require_facility(
        self, db: Session, application_id: str, park_id: str, facility_id: str
    ) -> Entity:
        facility = db.get(Entity, facility_id)
        if (
            facility is None
            or facility.application_id != application_id
            or facility.entity_type != "facility"
            or facility.status != "active"
        ):
            raise DomainError(
                code="PARK_PTS_FACILITY_NOT_FOUND",
                message=f"active facility entity not found: {facility_id}",
                status_code=422,
                details={"facility_id": facility_id},
            )
        cursor: Entity | None = facility
        visited: set[str] = set()
        while cursor is not None and cursor.id not in visited:
            if cursor.id == park_id:
                return facility
            visited.add(cursor.id)
            cursor = db.get(Entity, cursor.parent_id) if cursor.parent_id else None
        raise DomainError(
            code="PARK_PTS_FACILITY_NOT_DESCENDANT",
            message="facility is not descended from the requested park",
            status_code=422,
            details={"facility_id": facility_id, "park_id": park_id},
        )

    # -- content -----------------------------------------------------------
    @staticmethod
    def _validated_documents(content: dict[str, Any]) -> dict[str, dict]:
        documents: dict[str, dict] = {}
        for document in content["documents"]:
            verified = validate_park_pts_boundary(document)
            sha256 = verified["sha256"]
            if sha256 in documents:
                raise DomainError(
                    code="PARK_PTS_DOCUMENT_DUPLICATE",
                    message="boundary documents must carry unique digests",
                    status_code=422,
                    details={"sha256": sha256},
                )
            documents[sha256] = verified
        return documents

    def _validated_bindings(
        self,
        db: Session,
        application_id: str,
        park_id: str,
        content: dict[str, Any],
        documents: dict[str, dict],
    ) -> list[dict[str, Any]]:
        bound: list[dict[str, Any]] = []
        seen: set[str] = set()
        for binding in content["bindings"]:
            activity_id = binding["activity_id"]
            if activity_id in seen:
                raise DomainError(
                    code="PARK_PTS_ACTIVITY_DUPLICATE",
                    message="binding activity ids must be unique",
                    status_code=422,
                    details={"activity_id": activity_id},
                )
            seen.add(activity_id)
            facility_id = binding["facility_id"]
            self._require_facility(db, application_id, park_id, facility_id)
            pin = binding["expected_pin"]
            document = documents.get(pin["sha256"])
            if document is None:
                raise DomainError(
                    code="PARK_PTS_DOCUMENT_NOT_FOUND",
                    message="expected pin does not select a submitted boundary document",
                    status_code=422,
                    details={
                        "activity_id": activity_id,
                        "sha256": pin["sha256"],
                    },
                )
            product = bind_park_pts_product(
                document,
                expected_pin=pin,
                product_port_id=binding["product_port_id"],
                activity_id=activity_id,
                facility_id=facility_id,
            )
            bound.append({"activity_id": activity_id, **product})
        return bound

    @staticmethod
    def _validated_placements(
        content: dict[str, Any], bound: list[dict[str, Any]]
    ) -> None:
        declared = {item["activity_id"] for item in bound}
        for link in content["links"]:
            for field in ("supplier_id", "consumer_id"):
                if link[field] not in declared:
                    raise DomainError(
                        code="PARK_PTS_UNDECLARED_ACTIVITY",
                        message="link references an undeclared activity",
                        status_code=422,
                        details={"activity_id": link[field]},
                    )
        for row in content["demand"]:
            if row["activity_id"] not in declared:
                raise DomainError(
                    code="PARK_PTS_UNDECLARED_ACTIVITY",
                    message="demand references an undeclared activity",
                    status_code=422,
                    details={"activity_id": row["activity_id"]},
                )
        for activity_id in content["positions"]:
            if activity_id not in declared:
                raise DomainError(
                    code="PARK_PTS_UNDECLARED_ACTIVITY",
                    message="position references an undeclared activity",
                    status_code=422,
                    details={"activity_id": activity_id},
                )

        seen_links: set[tuple[str, str, str, str]] = set()
        for link in content["links"]:
            key = (
                link["supplier_id"],
                link["supplier_port_id"],
                link["consumer_id"],
                link["input_port_id"],
            )
            if key in seen_links:
                raise DomainError(
                    code="PARK_PTS_LINK_DUPLICATE",
                    message="links must be unique",
                    status_code=422,
                )
            seen_links.add(key)

        seen_demand: set[tuple[str, str]] = set()
        for row in content["demand"]:
            key = (row["activity_id"], row["port_id"])
            if key in seen_demand:
                raise DomainError(
                    code="PARK_PTS_DEMAND_DUPLICATE",
                    message="demand rows must be unique",
                    status_code=422,
                )
            seen_demand.add(key)

    def _normalize_content(self, raw: dict[str, Any]) -> dict[str, Any]:
        try:
            return ParkPtsContent.model_validate(raw).model_dump(mode="json")
        except ValidationError as exc:
            raise DomainError(
                code="PARK_PTS_CONTENT_INVALID",
                message="park PTS content is invalid",
                status_code=422,
                details={
                    "errors": exc.errors(
                        include_url=False,
                        include_context=False,
                        include_input=False,
                    )
                },
            ) from exc

    @staticmethod
    def _content_sha256(content: dict[str, Any]) -> str:
        try:
            return canonical_json_sha256(content)
        except (TypeError, ValueError) as exc:
            raise DomainError(
                code="PARK_PTS_CONTENT_NONFINITE",
                message="park PTS content cannot be canonically digested",
                status_code=422,
            ) from exc

    def _validate(
        self,
        db: Session,
        application_id: str,
        park_id: str,
        content: dict[str, Any],
    ) -> list[dict[str, Any]]:
        documents = self._validated_documents(content)
        bound = self._validated_bindings(
            db, application_id, park_id, content, documents
        )
        self._validated_placements(content, bound)
        return bound

    # -- reads -------------------------------------------------------------
    def list_revisions(self, application_id: str, park_id: str) -> list[dict]:
        with self.database.session() as db:
            self._require_park(db, application_id, park_id)
            statement = (
                select(ParkPtsRevision)
                .where(
                    ParkPtsRevision.application_id == application_id,
                    ParkPtsRevision.park_id == park_id,
                )
                .order_by(ParkPtsRevision.number.desc())
            )
            return [_summary(revision) for revision in db.scalars(statement)]

    def get_revision(
        self, application_id: str, park_id: str, revision_id: str
    ) -> dict:
        with self.database.session() as db:
            self._require_park(db, application_id, park_id)
            revision = db.get(ParkPtsRevision, revision_id)
            if (
                revision is None
                or revision.application_id != application_id
                or revision.park_id != park_id
            ):
                raise DomainError(
                    code="PARK_PTS_REVISION_NOT_FOUND",
                    message=f"park PTS revision not found: {revision_id}",
                    status_code=404,
                )
            return _detail(revision)

    # -- writes ------------------------------------------------------------
    def save(
        self,
        application_id: str,
        park_id: str,
        *,
        request_id: str,
        parent_id: str | None,
        content: dict[str, Any],
    ) -> dict:
        normalized = self._normalize_content(content)
        content_sha256 = self._content_sha256(normalized)
        with self.database.session() as db:
            self._require_park(db, application_id, park_id)

            # A replay is recognised before content re-validation and the parent
            # check: the same operator request may be retried long after newer
            # revisions exist, and the stored revision must answer it verbatim.
            existing = db.scalar(
                select(ParkPtsRevision).where(
                    ParkPtsRevision.park_id == park_id,
                    ParkPtsRevision.request_id == request_id,
                )
            )
            if existing is not None:
                return self._replay_or_conflict(
                    existing, parent_id, content_sha256
                )

            self._validate(db, application_id, park_id, normalized)

            latest = self._latest(db, park_id)
            if latest is None:
                if parent_id is not None:
                    raise self._stale_parent(latest)
            elif parent_id != latest.id:
                raise self._stale_parent(latest)

            revision = ParkPtsRevision(
                id=new_id(),
                application_id=application_id,
                park_id=park_id,
                parent_id=parent_id,
                request_id=request_id,
                number=(latest.number + 1) if latest is not None else 1,
                status="draft",
                content_sha256=content_sha256,
                content=normalized,
                result=None,
                created_at=utcnow(),
                frozen_at=None,
            )
            db.add(revision)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                existing = db.scalar(
                    select(ParkPtsRevision).where(
                        ParkPtsRevision.park_id == park_id,
                        ParkPtsRevision.request_id == request_id,
                    )
                )
                if existing is not None:
                    return self._replay_or_conflict(
                        existing, parent_id, content_sha256
                    )
                latest = self._latest(db, park_id)
                raise DomainError(
                    code="PARK_PTS_REVISION_CONFLICT",
                    message="a concurrent save won the park PTS revision slot",
                    status_code=409,
                    details={
                        "latest_revision_id": (
                            latest.id if latest is not None else None
                        )
                    },
                )
            db.refresh(revision)
            return _detail(revision)

    @staticmethod
    def _latest(db: Session, park_id: str) -> ParkPtsRevision | None:
        return db.scalar(
            select(ParkPtsRevision)
            .where(ParkPtsRevision.park_id == park_id)
            .order_by(ParkPtsRevision.number.desc())
            .limit(1)
        )

    @staticmethod
    def _stale_parent(latest: ParkPtsRevision | None) -> DomainError:
        return DomainError(
            code="PARK_PTS_PARENT_STALE",
            message="parent revision is not the latest revision in this park",
            status_code=409,
            details={
                "latest_revision_id": latest.id if latest is not None else None
            },
        )

    @staticmethod
    def _replay_or_conflict(
        existing: ParkPtsRevision,
        parent_id: str | None,
        content_sha256: str,
    ) -> dict:
        if (
            existing.parent_id == parent_id
            and existing.content_sha256 == content_sha256
        ):
            return _detail(existing)
        raise DomainError(
            code="PARK_PTS_REQUEST_CONFLICT",
            message="request_id was already used with a different parent or content",
            status_code=409,
            details={"revision_id": existing.id},
        )

    def freeze(
        self, application_id: str, park_id: str, revision_id: str
    ) -> dict:
        with self.database.session() as db:
            self._require_park(db, application_id, park_id)
            revision = db.get(ParkPtsRevision, revision_id)
            if (
                revision is None
                or revision.application_id != application_id
                or revision.park_id != park_id
            ):
                raise DomainError(
                    code="PARK_PTS_REVISION_NOT_FOUND",
                    message=f"park PTS revision not found: {revision_id}",
                    status_code=404,
                )
            if revision.status == "frozen":
                # A frozen revision is final; never ask the provider again.
                return _detail(revision)

            content = self._normalize_content(revision.content)
            if self._content_sha256(content) != revision.content_sha256:
                raise DomainError(
                    code="PARK_PTS_CONTENT_CORRUPT",
                    message="stored content no longer matches its frozen digest",
                    status_code=409,
                    details={"revision_id": revision.id},
                )
            bound = self._validate(db, application_id, park_id, content)
            scenario = {
                "period_start": content["period_start"],
                "period_end": content["period_end"],
                "activities": [item["activity"] for item in bound],
                "links": content["links"],
                "demand": content["demand"],
            }
            binding_receipt = [
                {
                    "activity_id": item["activity_id"],
                    "label": item["label"],
                    "source": item["source"],
                    "elementary_by_direction": item["elementary_by_direction"],
                }
                for item in sorted(bound, key=lambda entry: entry["activity_id"])
            ]
            source_content_sha256 = revision.content_sha256
            target_id = revision.id

        # The provider call runs outside a database session on purpose: a failed
        # solve must leave the stored draft exactly as it was.
        inventory = solve_park_pts_inventory(scenario, lca=self.client)
        result = {
            "inventory": inventory,
            "bindings": binding_receipt,
            "source_content_sha256": source_content_sha256,
        }

        with self.database.session() as db:
            outcome = db.execute(
                update(ParkPtsRevision)
                .where(
                    ParkPtsRevision.id == target_id,
                    ParkPtsRevision.status == "draft",
                    ParkPtsRevision.frozen_at.is_(None),
                )
                .values(
                    status="frozen",
                    result=result,
                    frozen_at=utcnow(),
                )
            )
            if outcome.rowcount == 1:
                db.commit()
                stored = db.get(ParkPtsRevision, target_id)
                assert stored is not None
                return _detail(stored)
            db.rollback()
            stored = db.get(ParkPtsRevision, target_id)
            if stored is None:
                raise DomainError(
                    code="PARK_PTS_REVISION_NOT_FOUND",
                    message=f"park PTS revision not found: {revision_id}",
                    status_code=404,
                )
            if stored.status == "frozen":
                # A concurrent freeze won; answer with the result it persisted.
                return _detail(stored)
            raise DomainError(
                code="PARK_PTS_FREEZE_CONFLICT",
                message="the park PTS revision changed while it was being frozen",
                status_code=409,
                details={"revision_id": target_id},
            )