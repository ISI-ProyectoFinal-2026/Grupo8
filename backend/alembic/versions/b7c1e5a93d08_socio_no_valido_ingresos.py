"""ingresos manuales: señalar los socios que no validan al sincronizar

Revision ID: b7c1e5a93d08
Revises: f8b3d1a6c427
"""
from alembic import op
import sqlalchemy as sa

revision = "b7c1e5a93d08"
down_revision = "f8b3d1a6c427"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nulo = todo en orden (o ingreso sin socios): los ingresos anteriores quedan así
    op.add_column("ingresos_fisicos", sa.Column("socio_no_valido", sa.String(500), nullable=True))


def downgrade() -> None:
    op.drop_column("ingresos_fisicos", "socio_no_valido")
