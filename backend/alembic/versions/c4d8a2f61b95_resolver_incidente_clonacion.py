"""resolver incidentes de QR clonado: admitir ambos, uno o ninguno

Revision ID: c4d8a2f61b95
Revises: b7c1e5a93d08
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "c4d8a2f61b95"
down_revision = "b7c1e5a93d08"
branch_labels = None
depends_on = None

decision_enum = postgresql.ENUM("AMBOS", "UNO", "NINGUNO", name="decisionalertaenum", create_type=False)


def upgrade() -> None:
    # Los ingresos existentes se admitieron todos: solo cambian si un administrador decide lo contrario
    op.add_column(
        "ingresos_fisicos",
        sa.Column("admitido", sa.Boolean(), nullable=False, server_default=sa.true()),
    )

    # Un intento rechazado necesita guardar cuántas personas declaraba para poder admitirse después
    op.add_column("conflictos_sincronizacion", sa.Column("cantidad_personas", sa.Integer(), nullable=True))
    op.add_column("conflictos_sincronizacion", sa.Column("admitido", sa.Boolean(), nullable=True))
    op.add_column(
        "conflictos_sincronizacion",
        sa.Column(
            "ingreso_creado_id", postgresql.UUID(as_uuid=True),
            sa.ForeignKey("ingresos_fisicos.id", ondelete="SET NULL"), nullable=True,
        ),
    )

    # Los conflictos que ya existen son historia: nunca sumaron a la ocupación. Solo quedan
    # sin decidir (NULL) los de reservas que hoy siguen en alerta y no se resolvieron después
    op.execute(
        """
        UPDATE conflictos_sincronizacion c
        SET admitido = FALSE
        WHERE NOT EXISTS (
            SELECT 1 FROM reservas r
            WHERE r.id = c.reserva_id AND r.estado_reserva = 'ALERTA_CLONACION'
        )
        OR EXISTS (
            SELECT 1 FROM resoluciones_alerta ra
            WHERE ra.reserva_id = c.reserva_id AND ra.fecha_resolucion >= c.fecha_registro
        )
        """
    )

    decision_enum.create(op.get_bind(), checkfirst=True)
    op.add_column("resoluciones_alerta", sa.Column("decision", decision_enum, nullable=True))
    op.add_column(
        "resoluciones_alerta", sa.Column("intento_admitido_id", postgresql.UUID(as_uuid=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("resoluciones_alerta", "intento_admitido_id")
    op.drop_column("resoluciones_alerta", "decision")
    decision_enum.drop(op.get_bind(), checkfirst=True)

    op.drop_column("conflictos_sincronizacion", "ingreso_creado_id")
    op.drop_column("conflictos_sincronizacion", "admitido")
    op.drop_column("conflictos_sincronizacion", "cantidad_personas")
    op.drop_column("ingresos_fisicos", "admitido")
