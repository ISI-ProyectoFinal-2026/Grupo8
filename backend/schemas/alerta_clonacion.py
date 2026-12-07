from datetime import date, datetime, timezone
from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, field_serializer, field_validator, model_validator

from models.reserva import EstadoReservaEnum
from models.resolucion_alerta import DecisionAlertaEnum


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
    # Id del ingreso o del conflicto: es lo que se manda para admitir solo uno
    id: UUID
    tipo: Literal["aceptado", "rechazado"]
    # Hora real del escaneo en la PWA (fecha_escaneo, sub-issue 16.4), no la de sincronización
    fecha_escaneo: Optional[datetime]
    # PWA que lo escaneó; None en los ingresos anteriores a que se guardara el dispositivo
    dispositivo_id: Optional[str]
    # Personas que declaraba el escaneo (los datos viejos sin cantidad cuentan como 1)
    personas: int = 1
    # True = cuenta en la ocupación, False = el administrador no lo admitió,
    # None = intento rechazado de un incidente que todavía no se resolvió
    admitido: Optional[bool] = None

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
    # Qué ingresos del incidente se admiten: los dos (o todos), uno solo o ninguno
    decision: DecisionAlertaEnum
    # Con "UNO": id del intento (ingreso o conflicto) que se admite
    intento_id: Optional[UUID] = None
    nota: Optional[str] = Field(default=None, max_length=500)

    @field_validator("nota")
    @classmethod
    def _limpiar_nota(cls, valor: Optional[str]) -> Optional[str]:
        if valor is None:
            return None
        return valor.strip() or None

    @model_validator(mode="after")
    def _intento_solo_con_uno(self) -> "ResolverAlertaIn":
        if self.decision == DecisionAlertaEnum.UNO and self.intento_id is None:
            raise ValueError("Elegí cuál de los ingresos se admite (intento_id).")
        if self.decision != DecisionAlertaEnum.UNO and self.intento_id is not None:
            raise ValueError("intento_id solo se usa cuando se admite uno.")
        return self


class ResolucionAlertaOut(BaseModel):
    reserva_id: UUID
    estado_restaurado: EstadoReservaEnum
    resuelto_por_id: UUID
    resuelto_por_nombre: str
    fecha_resolucion: datetime
    decision: DecisionAlertaEnum
    intento_admitido_id: Optional[UUID] = None
    # Personas que sumaron a la ocupación por lo decidido en este incidente
    personas_admitidas: int = 0


class IncidenteOut(BaseModel):
    """Un incidente de QR duplicado en el historial del panel: pendiente o ya resuelto (30.5)."""
    # Id de la resolución; en un incidente pendiente es el de la reserva
    id: UUID
    estado: Literal["pendiente", "resuelto"]
    reserva_id: UUID
    titular: str
    # Cuándo se detectó (hora de sincronización); None en resoluciones anteriores a que se guardara
    fecha_deteccion: Optional[datetime] = None
    fecha_resolucion: Optional[datetime] = None
    resuelto_por_nombre: Optional[str] = None
    decision: Optional[DecisionAlertaEnum] = None
    nota: Optional[str] = None
    # Los escaneos de este incidente ordenados por hora de escaneo
    intentos: List[IntentoIngresoOut] = Field(default_factory=list)

    @field_serializer("fecha_deteccion", "fecha_resolucion")
    def _serializar_fecha(self, valor: Optional[datetime]) -> Optional[str]:
        return _con_zona(valor)


class IncidentesPaginados(BaseModel):
    total: int
    items: List[IncidenteOut]
