import enum
from datetime import date, datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel

from schemas.reserva import TipoClienteEnum


class TipoIngresoAdmin(str, enum.Enum):
    # "web": escaneo del QR de una reserva hecha en la web | "manual": registro manual del guardia
    web = "web"
    manual = "manual"


class FormaPagoAdmin(str, enum.Enum):
    efectivo = "efectivo"
    transferencia = "transferencia"


class IngresoAdmin(BaseModel):
    """Una fila del historial de ingresos del panel."""

    id: UUID
    # Instante en UTC. El panel lo muestra en hora de Buenos Aires
    fecha_hora_ingreso: datetime
    # None en los ingresos manuales: el panel muestra "Manual"
    reserva_id: Optional[UUID]
    personas: int
    tipo_cliente: TipoClienteEnum
    tipo_ingreso: TipoIngresoAdmin
    # None en los ingresos con QR: no cobran nada
    forma_pago: Optional[FormaPagoAdmin] = None
    # Socios del ingreso manual que no validaron al sincronizar (29.5); None si todo estaba en orden
    socio_no_valido: Optional[str] = None
    # Quién ingresó (30.6): el titular de la reserva en un ingreso web, el nombre que cargó el guardia en uno manual.
    # None en los ingresos manuales anteriores al registro del nombre
    titular: Optional[str] = None
    # Ingreso manual: el DNI que cargó el guardia. Ingreso web: el DNI del titular, si la reserva lo guardó
    dni: Optional[str] = None
    # Nombre del tipo de la reserva (carpa, cabaña...). None en un ingreso manual (no tiene reserva) y en las
    # reservas anteriores a los tipos de reserva
    tipo_reserva: Optional[str] = None
    # Ingreso manual: lo que cobró el guardia. Ingreso web: lo cobrado por Mercado Pago de la reserva, sin lo
    # devuelto (el mismo criterio que el resumen de cobros). None si no hay cobro registrado
    monto_cobrado: Optional[float] = None
    # Dispositivo (PWA) que registró el ingreso
    dispositivo_id: Optional[str] = None
    # False si el administrador resolvió un incidente de QR clonado sin admitir este ingreso (30.4):
    # sigue en el historial como registro, pero no cuenta en la ocupación
    admitido: bool = True


class IngresosPaginados(BaseModel):
    """Respuesta de GET /api/v1/admin/ingresos: la página pedida, el total y los días que se consultaron."""

    desde: date
    hasta: date
    total: int
    items: List[IngresoAdmin]
