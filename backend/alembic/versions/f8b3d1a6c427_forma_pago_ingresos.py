"""ingresos manuales: forma de pago (efectivo o transferencia)

Revision ID: f8b3d1a6c427
Revises: e4a7c2d91f56
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "f8b3d1a6c427"
down_revision = "e4a7c2d91f56"
branch_labels = None
depends_on = None

forma_pago_enum = postgresql.ENUM("EFECTIVO", "TRANSFERENCIA", name="formapagoenum", create_type=False)


def upgrade() -> None:
    forma_pago_enum.create(op.get_bind(), checkfirst=True)
    # Nulo en los ingresos con QR: solo los manuales cobran
    op.add_column("ingresos_fisicos", sa.Column("forma_pago", forma_pago_enum, nullable=True))
    # Hasta ahora todo ingreso manual se cobraba en efectivo
    op.execute("UPDATE ingresos_fisicos SET forma_pago = 'EFECTIVO' WHERE tipo_ingreso = 'ESPONTANEO'")


def downgrade() -> None:
    op.drop_column("ingresos_fisicos", "forma_pago")
    forma_pago_enum.drop(op.get_bind(), checkfirst=True)
