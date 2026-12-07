"""historial de incidentes: cada intento rechazado queda vinculado a la resolución que lo decidió

Revision ID: d5e9b3a72c16
Revises: c4d8a2f61b95
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "d5e9b3a72c16"
down_revision = "c4d8a2f61b95"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "conflictos_sincronizacion",
        sa.Column(
            "resolucion_id", postgresql.UUID(as_uuid=True),
            sa.ForeignKey("resoluciones_alerta.id", ondelete="SET NULL"), nullable=True,
        ),
    )
    op.create_index("ix_conflictos_sincronizacion_resolucion_id", "conflictos_sincronizacion", ["resolucion_id"])

    # Los incidentes ya resueltos: cada intento de QR clonado se vincula a la primera resolución de su
    # reserva posterior a su escaneo. Es una aproximación (los datos anteriores no guardaron el vínculo
    # exacto); desde ahora el vínculo se guarda al resolver
    op.execute(
        """
        UPDATE conflictos_sincronizacion c
        SET resolucion_id = (
            SELECT ra.id FROM resoluciones_alerta ra
            WHERE ra.reserva_id = c.reserva_id AND ra.fecha_resolucion >= c.fecha_registro
            ORDER BY ra.fecha_resolucion
            LIMIT 1
        )
        WHERE c.motivo LIKE 'QR clonado%' AND c.admitido IS NOT NULL
        """
    )


def downgrade() -> None:
    op.drop_index("ix_conflictos_sincronizacion_resolucion_id", table_name="conflictos_sincronizacion")
    op.drop_column("conflictos_sincronizacion", "resolucion_id")
