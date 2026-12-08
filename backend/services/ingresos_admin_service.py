"""
Historial de ingresos del panel (26.6): solo lectura de ingresos_fisicos.

Lo que hay en ingresos_fisicos es lo que el servidor aceptó. Los intentos rechazados por QR
clonado o duplicado se guardan aparte, en conflictos_sincronizacion (ver api/ingresos.py),
así que no hace falta filtrarlos: nunca llegan a esta tabla. Un ingreso que un administrador
dejó sin admitir al resolver un incidente (30.4) sí está, marcado con admitido=False.

Cada fila trae quién ingresó, el tipo de reserva y lo cobrado (30.6).
"""
from datetime import date
from decimal import Decimal
from typing import Dict, List, Tuple
from uuid import UUID

from sqlalchemy import case, exists, func
from sqlalchemy.orm import Session

from core.tiempo import limites_dias_negocio
from models.ingreso_fisico import FormaPagoEnum, IngresoFisico, TipoIngresoEnum
from models.pago import DEVOLUCION_REALIZADA, Pago
from models.reserva import Reserva
from models.tipo_reserva import TipoReserva
from models.user import User
from schemas.ingresos_admin import FormaPagoAdmin, IngresoAdmin, TipoIngresoAdmin
from schemas.reserva import TipoClienteEnum
from services.cobros_service import ESTADO_APROBADO
from services.reservas_admin_service import es_reserva_de_socio

# Rango máximo que se puede consultar de una vez (un trimestre, igual que cobros)
MAX_DIAS_RANGO = 92

_TIPO_INGRESO = {
    TipoIngresoEnum.WEB: TipoIngresoAdmin.web,
    TipoIngresoEnum.ESPONTANEO: TipoIngresoAdmin.manual,
}

_FORMA_PAGO = {
    FormaPagoEnum.EFECTIVO: FormaPagoAdmin.efectivo,
    FormaPagoEnum.TRANSFERENCIA: FormaPagoAdmin.transferencia,
}


def _es_socio():
    """
    Ingreso con reserva: la misma regla que Gestión de reservas (la hizo un socio con la sesión
    iniciada o el titular se cargó como socio). Ingreso manual: el DNI es de un socio activo.
    """
    dni_de_socio = exists().where(
        User.dni == IngresoFisico.dni,
        User.is_socio.is_(True),
        User.activo.is_(True),
    )
    return case(
        (IngresoFisico.reserva_id.isnot(None), es_reserva_de_socio()),
        else_=dni_de_socio,
    )


def listar_ingresos(
    db: Session, desde: date, hasta: date, skip: int = 0, limit: int = 20
) -> Tuple[int, List[IngresoAdmin]]:
    """
    Ingresos aceptados entre los días `desde` y `hasta` de Buenos Aires (ambos incluidos):
    el total y la página pedida, del más nuevo al más viejo.
    """
    inicio, fin = limites_dias_negocio(desde, hasta)
    en_rango = (
        IngresoFisico.fecha_hora_ingreso >= inicio,
        IngresoFisico.fecha_hora_ingreso < fin,
    )

    # El total no necesita la reserva: se cuenta sobre la tabla sola
    total = db.query(func.count(IngresoFisico.id)).filter(*en_rango).scalar() or 0

    filas = (
        db.query(
            IngresoFisico,
            _es_socio().label("es_socio"),
            Reserva.titular,
            Reserva.dni_titular,
            TipoReserva.nombre,
        )
        .outerjoin(Reserva, Reserva.id == IngresoFisico.reserva_id)
        .outerjoin(TipoReserva, TipoReserva.id == Reserva.tipo_reserva_id)
        .filter(*en_rango)
        # El id desempata los ingresos del mismo instante, así una página no repite ni saltea filas
        .order_by(IngresoFisico.fecha_hora_ingreso.desc(), IngresoFisico.id)
        .offset(skip)
        .limit(limit)
        .all()
    )

    cobrado_por_reserva = _cobrado_por_mercado_pago(db, {f[0].reserva_id for f in filas if f[0].reserva_id})

    items = []
    for ingreso, es_socio, titular_reserva, dni_titular, tipo_reserva in filas:
        if ingreso.reserva_id is not None:
            titular, dni = titular_reserva, dni_titular
            monto = cobrado_por_reserva.get(ingreso.reserva_id)
        else:
            titular, dni = ingreso.nombre, ingreso.dni
            monto = ingreso.monto_cobrado
        items.append(IngresoAdmin(
            id=ingreso.id,
            fecha_hora_ingreso=ingreso.fecha_hora_ingreso,
            reserva_id=ingreso.reserva_id,
            personas=ingreso.personas,
            tipo_cliente=TipoClienteEnum.socio if es_socio else TipoClienteEnum.visitante,
            tipo_ingreso=_TIPO_INGRESO[ingreso.tipo_ingreso],
            forma_pago=_FORMA_PAGO.get(ingreso.forma_pago),
            socio_no_valido=ingreso.socio_no_valido,
            titular=titular,
            dni=dni,
            tipo_reserva=tipo_reserva,
            monto_cobrado=float(monto) if monto is not None else None,
            dispositivo_id=ingreso.dispositivo_id,
            admitido=ingreso.admitido,
        ))
    return total, items


def _cobrado_por_mercado_pago(db: Session, reserva_ids) -> Dict[UUID, Decimal]:
    """
    Lo que Mercado Pago cobró de cada reserva: pagos aprobados menos lo devuelto, igual que el resumen
    de cobros. Las reservas sin pagos aprobados no aparecen en el resultado.
    """
    if not reserva_ids:
        return {}
    devuelto = case(
        (Pago.devolucion_estado == DEVOLUCION_REALIZADA, func.coalesce(Pago.monto_devuelto, 0)),
        else_=0,
    )
    filas = (
        db.query(Pago.reserva_id, func.sum(Pago.monto - devuelto))
        .filter(Pago.reserva_id.in_(reserva_ids), Pago.estado == ESTADO_APROBADO, Pago.monto.isnot(None))
        .group_by(Pago.reserva_id)
        .all()
    )
    return {reserva_id: total for reserva_id, total in filas}
