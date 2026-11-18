"""Persist application-scoped park PTS revisions and their frozen results."""
from alembic import op
import sqlalchemy as sa

revision = "20261119_19"
down_revision = "20261028_18"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "park_pts_revisions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "application_id",
            sa.String(36),
            sa.ForeignKey("applications.id"),
            nullable=False,
        ),
        sa.Column(
            "park_id", sa.String(36), sa.ForeignKey("entities.id"), nullable=False
        ),
        sa.Column(
            "parent_id",
            sa.String(36),
            sa.ForeignKey("park_pts_revisions.id"),
            nullable=True,
        ),
        sa.Column("request_id", sa.String(36), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.Column("result", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("frozen_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint(
            "park_id", "number", name="uq_park_pts_revision_number"
        ),
        sa.UniqueConstraint(
            "park_id", "request_id", name="uq_park_pts_revision_request"
        ),
    )
    op.create_index(
        "ix_park_pts_revisions_application_id",
        "park_pts_revisions",
        ["application_id"],
    )
    op.create_index(
        "ix_park_pts_revisions_park_id", "park_pts_revisions", ["park_id"]
    )
    op.create_index(
        "ix_park_pts_revisions_parent_id", "park_pts_revisions", ["parent_id"]
    )


def downgrade():
    op.drop_index(
        "ix_park_pts_revisions_parent_id", table_name="park_pts_revisions"
    )
    op.drop_index(
        "ix_park_pts_revisions_park_id", table_name="park_pts_revisions"
    )
    op.drop_index(
        "ix_park_pts_revisions_application_id", table_name="park_pts_revisions"
    )
    op.drop_table("park_pts_revisions")