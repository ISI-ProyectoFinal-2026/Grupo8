import uuid
import enum
from datetime import datetime
from sqlalchemy import (
    Column, Boolean, DateTime, Enum, ForeignKey,
    Integer, Numeric, String, UniqueConstraint, func, true,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.ext.hybrid import hybrid_property
from sqlalchemy.orm import relationship

from core.database import Base
from core.tiempo import ahora_utc

class TipoIngresoEnum(enum.Enum):
    WEB = "Web"
    ESPONTANEO = "Espontáneo"

# Cómo pagó el visitante en un ingreso manual (29.3). Los ingresos con QR no cobran nada: quedan en NULL
class FormaPagoEnum(enum.Enum):
    EFECTIVO = "Efectivo"
    TRANSFERENCIA = "Transferencia"

class IngresoFisico(Base):
    __tablename__ = "ingresos_fisicos"
    __table_args__ = (UniqueConstraint("jti", name="uq_ingresos_fisicos_jti"),)

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)

    reserva_id = Column(UUID(as_uuid=True), ForeignKey("reservas.id", ondelete="CASCADE"), nullable=True)

    fecha_hora_ingreso = Column(DateTime(timezone=True), default=ahora_utc, index=True, nullable=False)
    tipo_ingreso = Column(Enum(TipoIngresoEnum), nullable=False)
    sincronizado_offline = Column(Boolean, default=False)

    # Ingreso manual en efectivo. Nullable para no romper filas existentes.
    jti = Column(String(64), nullable=True)
    cantidad_personas = Column(Integer, nullable=True)
    monto_cobrado = Column(Numeric(10, 2), nullable=True)
    forma_pago = Column(Enum(FormaPagoEnum, name="formapagoenum"), nullable=True)
    nombre = Column(String(120), nullable=True)
    dni = Column(String(20), nullable=True)
    # Socios marcados en el registro manual que no validan (baja o cuota vencida): texto para el
    # historial del panel. NULL = todo en orden o sin socios (29.5)
    socio_no_valido = Column(String(500), nullable=True)
    # Dispositivo (PWA) que registró el ingreso: permite distinguir un reenvío de un QR clonado
    dispositivo_id = Column(String(64), nullable=True)
    # False cuando el administrador resolvió un incidente de QR clonado sin admitir este ingreso (30.4).
    # La fila se conserva como registro del escaneo, pero ya no suma a la ocupación
    admitido = Column(Boolean, nullable=False, default=True, server_default=true())

    reserva = relationship("Reserva", back_populates="ingresos")

    # Los ingresos anteriores a 16.1 no tienen cantidad guardada: se cuentan como 1 persona.
    # Sirve tanto en Python (ingreso.personas) como en consultas (func.sum(IngresoFisico.personas)).
    @hybrid_property
    def personas(self) -> int:
        return self.cantidad_personas if self.cantidad_personas is not None else 1

    @personas.expression
    def personas(cls):
        return func.coalesce(cls.cantidad_personas, 1)