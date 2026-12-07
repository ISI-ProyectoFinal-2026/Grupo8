import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import UUID

from core.database import Base
from core.tiempo import ahora_utc


class ConflictosSincronizacion(Base):
    __tablename__ = "conflictos_sincronizacion"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    reserva_id = Column(UUID(as_uuid=True), nullable=False, index=True)
    jti_involucrado = Column(String, nullable=False)
    motivo = Column(String, nullable=False)
    fecha_registro = Column(DateTime(timezone=True), default=ahora_utc)
    # Dispositivo que mandó el intento rechazado
    dispositivo_id = Column(String(64), nullable=True)
    # Personas que declaraba el intento: se usan si el administrador lo admite (30.4).
    # Los conflictos anteriores no la guardaron y se admiten como 1 persona
    cantidad_personas = Column(Integer, nullable=True)
    # Decisión del administrador sobre este intento: NULL = incidente sin resolver,
    # True = lo admitió (se creó un ingreso), False = no lo admitió
    admitido = Column(Boolean, nullable=True)
    # Ingreso que se creó al admitir el intento (el QR repetido no puede reutilizar el jti del original)
    ingreso_creado_id = Column(
        UUID(as_uuid=True), ForeignKey("ingresos_fisicos.id", ondelete="SET NULL"), nullable=True
    )
    # Resolución que decidió este intento (30.5). NULL mientras el incidente está pendiente
    # y en los conflictos que no abren incidente
    resolucion_id = Column(
        UUID(as_uuid=True), ForeignKey("resoluciones_alerta.id", ondelete="SET NULL"), nullable=True, index=True
    )
