from datetime import date, datetime, timezone
from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, field_serializer, field_validator

from models.reserva import EstadoReservaEnum


def _con_zona(valor: Optional[datetime]) -> Optional[str]:
    # La base guarda algunas fechas en UTC sin zona. Se envían con la zona para que el
    # navegador las muestre en la hora local correcta y no corridas tres horas.
    if valor is None:
        return None
    if valor.tzinfo is None:
        valor = valor.replace(tzinfo=timezone.utc)
    return valor.isoformat()


class IntentoIngresoOut(BaseModel):
    """Un escaneo del QR de una reserva en alerta: el ingreso aceptado o un intento rechazado."""
    tipo: Literal["aceptado", "rechazado"]
    # Hora real del escaneo en la PWA (fecha_escaneo, sub-issue 16.4), no la de sincronización
    fecha_escaneo: Optional[datetime]
    # PWA que lo escaneó; None en los ingresos anteriores a que se guardara el dispositivo
    dispositivo_id: Optional[str]

    @field_serializer("fecha_escaneo")
    def _serializar_fecha(self, valor: Optional[datetime]) -> Optional[str]:
        return _con_zona(valor)


class AlertaClonacionOut(BaseModel):
    reserva_id: UUID
    titular: str
    fecha_ingreso: date
    fecha_alerta_clonacion: Optional[datetime]
    # Escaneos de la reserva ordenados por hora real: primero el más antiguo
    intentos: List[IntentoIngresoOut] = Field(default_factory=list)

    @field_serializer("fecha_alerta_clonacion")
    def _serializar_fecha(self, valor: Optional[datetime]) -> Optional[str]:
        return _con_zona(valor)


class ResolverAlertaIn(BaseModel):
    nota: Optional[str] = Field(default=None, max_length=500)

    @field_validator("nota")
    @classmethod
    def _limpiar_nota(cls, valor: Optional[str]) -> Optional[str]:
        if valor is None:
            return None
        return valor.strip() or None


class ResolucionAlertaOut(BaseModel):
    reserva_id: UUID
    estado_restaurado: EstadoReservaEnum
    resuelto_por_id: UUID
    resuelto_por_nombre: str
    fecha_resolucion: datetime