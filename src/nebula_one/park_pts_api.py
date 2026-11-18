"""Application-scoped park PTS revision endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request

from .container import Container
from .services.park_pts_revisions import ParkPtsRevisionService, ParkPtsSaveRequest

router = APIRouter(
    prefix="/api/v1/applications/{application_id}/parks/{park_id}/pts-revisions"
)


def _container(request: Request) -> Container:
    return request.app.state.container


def _service(request: Request) -> ParkPtsRevisionService:
    container = _container(request)
    return ParkPtsRevisionService(container.database, container.client)


@router.get("")
def list_park_pts_revisions(
    application_id: str, park_id: str, request: Request
) -> list[dict[str, Any]]:
    return _service(request).list_revisions(application_id, park_id)


@router.get("/{revision_id}")
def get_park_pts_revision(
    application_id: str, park_id: str, revision_id: str, request: Request
) -> dict[str, Any]:
    return _service(request).get_revision(application_id, park_id, revision_id)


@router.post("", status_code=201)
def save_park_pts_revision(
    application_id: str,
    park_id: str,
    payload: ParkPtsSaveRequest,
    request: Request,
) -> dict[str, Any]:
    return _service(request).save(
        application_id,
        park_id,
        request_id=str(payload.request_id),
        parent_id=(
            str(payload.parent_id) if payload.parent_id is not None else None
        ),
        content=payload.content.model_dump(mode="json"),
    )


@router.post("/{revision_id}/freeze")
def freeze_park_pts_revision(
    application_id: str, park_id: str, revision_id: str, request: Request
) -> dict[str, Any]:
    return _service(request).freeze(application_id, park_id, revision_id)