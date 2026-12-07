from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Dict, List, Literal, Optional, Sequence, Tuple
from uuid import UUID

from sqlalchemy.orm import Session

from core.tiempo import limites_dias_negocio
from models.reserva import EstadoReservaEnum, Reserva
from models.user import User

from models.conflictos import ConflictosSincronizacion
from models.ingreso_fisico import IngresoFisico, TipoIngresoEnum
from models.resolucion_alerta import DecisionAlertaEnum, ResolucionAlerta
from schemas.alerta_clonacion import IncidenteOut, IncidentesPaginados, IntentoIngresoOut

# Un intento sin hora (dato muy viejo) va al final de la lista
_SIN_HORA = datetime.max.replace(tzinfo=timezone.utc)


def _con_zona(valor: Optional[datetime]) -> datetime:
    if valor is None:
        return _SIN_HORA
    return valor if valor.tzinfo is not None else valor.replace(tzinfo=timezone.utc)


def intentos_por_reserva(db: Session, reserva_ids: Sequence[UUID]) -> Dict[UUID, List[IntentoIngresoOut]]:
    """
    Escaneos de cada reserva: el ingreso aceptado y los intentos rechazados por QR clonado.

    La hora de cada uno es la del escaneo en la PWA (`fecha_hora_ingreso` en los aceptados y
    `fecha_registro` en los conflictos, donde se guarda `fecha_escaneo`), no la de sincronización.
    Quedan ordenados por esa hora: un clon escaneado antes que el ingreso aceptado aparece primero,
    porque el aceptado es el primero que llegó al servidor y no necesariamente el primero en escanearse.
    En un empate, el aceptado va antes. Incluye todos los intentos guardados de la reserva, también
    los de incidentes que ya se resolvieron (el historial se conserva).
    """
    if not reserva_ids:
        return {}

    ingresos = db.query(IngresoFisico).filter(IngresoFisico.reserva_id.in_(reserva_ids)).all()
    # Un intento admitido ya figura como ingreso (el que se creó al admitirlo): no se lista dos veces
    conflictos = db.query(ConflictosSincronizacion).filter(
        ConflictosSincronizacion.reserva_id.in_(reserva_ids),
        ConflictosSincronizacion.ingreso_creado_id.is_(None),
    ).all()

    # (hora, 0 si fue aceptado y 1 si fue rechazado, intento): la tupla se usa solo para ordenar
    juntos: Dict[UUID, List[tuple]] = defaultdict(list)
    for ingreso in ingresos:
        juntos[ingreso.reserva_id].append((
            _con_zona(ingreso.fecha_hora_ingreso), 0,
            IntentoIngresoOut(
                id=ingreso.id, tipo="aceptado", fecha_escaneo=ingreso.fecha_hora_ingreso,
                dispositivo_id=ingreso.dispositivo_id, personas=ingreso.personas, admitido=ingreso.admitido,
            ),
        ))
    for conflicto in conflictos:
        juntos[conflicto.reserva_id].append((
            _con_zona(conflicto.fecha_registro), 1,
            IntentoIngresoOut(
                id=conflicto.id, tipo="rechazado", fecha_escaneo=conflicto.fecha_registro,
                dispositivo_id=conflicto.dispositivo_id, personas=_personas_de_conflicto(conflicto),
                admitido=conflicto.admitido,
            ),
        ))

    return {
        reserva_id: [intento for _, _, intento in sorted(lista, key=lambda t: (t[0], t[1]))]
        for reserva_id, lista in juntos.items()
    }


class IntentoInvalidoError(Exception):
    """El intento elegido para admitir no pertenece al incidente de la reserva."""


@dataclass(frozen=True)
class ResultadoDecision:
    intento_admitido_id: Optional[UUID]
    personas_admitidas: int


def _personas_de_conflicto(conflicto: ConflictosSincronizacion) -> int:
    # Los conflictos anteriores a 30.4 no guardaron la cantidad: se admiten como 1 persona
    return conflicto.cantidad_personas if conflicto.cantidad_personas is not None else 1


def aplicar_decision(
    db: Session,
    reserva_id: UUID,
    decision: DecisionAlertaEnum,
    intento_id: Optional[UUID],
    resolucion_id: UUID,
) -> ResultadoDecision:
    """
    Aplica lo que decidió el administrador sobre los escaneos del incidente (30.4).

    Los candidatos son los ingresos de la reserva que hoy cuentan (admitido=True) y los intentos
    rechazados sin decidir (admitido NULL). Los intentos de incidentes anteriores ya tienen su decisión
    y no se vuelven a tocar.
      - AMBOS: cada intento rechazado pasa a ser un ingreso real; el ingreso que ya estaba sigue.
      - UNO: solo el elegido cuenta. Si es un intento rechazado se crea su ingreso; los demás
        quedan sin admitir.
      - NINGUNO: nadie suma. Los ingresos se conservan con admitido=False y los intentos quedan
        rechazados, para no perder el rastro de lo que se escaneó.
    Un intento admitido se guarda como ingreso nuevo sin jti: el jti del QR ya lo tiene el ingreso original.
    Cada intento decidido queda vinculado a `resolucion_id` (la fila de auditoría, que ya tiene que existir)
    para poder mostrarlo en el historial del incidente (30.5).
    No hace commit: lo hace quien la llama junto con la auditoría.
    """
    ingresos = (
        db.query(IngresoFisico)
        .filter(IngresoFisico.reserva_id == reserva_id, IngresoFisico.admitido.is_(True))
        .all()
    )
    pendientes = (
        db.query(ConflictosSincronizacion)
        .filter(ConflictosSincronizacion.reserva_id == reserva_id, ConflictosSincronizacion.admitido.is_(None))
        .all()
    )

    if decision == DecisionAlertaEnum.UNO:
        ids_validos = {i.id for i in ingresos} | {c.id for c in pendientes}
        if intento_id not in ids_validos:
            raise IntentoInvalidoError("El ingreso elegido no pertenece a este incidente.")

    def _admitir(conflicto: ConflictosSincronizacion) -> IngresoFisico:
        ingreso = IngresoFisico(
            reserva_id=reserva_id,
            jti=None,
            dispositivo_id=conflicto.dispositivo_id,
            fecha_hora_ingreso=conflicto.fecha_registro,
            tipo_ingreso=TipoIngresoEnum.WEB,
            cantidad_personas=_personas_de_conflicto(conflicto),
            sincronizado_offline=True,
            admitido=True,
        )
        db.add(ingreso)
        db.flush()
        conflicto.admitido = True
        conflicto.ingreso_creado_id = ingreso.id
        return ingreso

    for conflicto in pendientes:
        conflicto.resolucion_id = resolucion_id

    personas_admitidas = 0
    for ingreso in ingresos:
        admitir = decision == DecisionAlertaEnum.AMBOS or (
            decision == DecisionAlertaEnum.UNO and ingreso.id == intento_id
        )
        ingreso.admitido = admitir
        if admitir:
            personas_admitidas += ingreso.personas
    for conflicto in pendientes:
        admitir = decision == DecisionAlertaEnum.AMBOS or (
            decision == DecisionAlertaEnum.UNO and conflicto.id == intento_id
        )
        if admitir:
            personas_admitidas += _admitir(conflicto).personas
        else:
            conflicto.admitido = False

    return ResultadoDecision(
        intento_admitido_id=intento_id if decision == DecisionAlertaEnum.UNO else None,
        personas_admitidas=personas_admitidas,
    )


# ---------- Historial de incidentes (30.5) ----------

def _en_utc_sin_zona(instante: datetime) -> datetime:
    # fecha_alerta_clonacion y fecha_deteccion son columnas sin zona que guardan UTC
    return instante.astimezone(timezone.utc).replace(tzinfo=None)


def _intentos_del_incidente(
    conflictos: Sequence[ConflictosSincronizacion], ingresos_por_jti: Dict[str, IngresoFisico],
) -> List[IntentoIngresoOut]:
    """
    Escaneos de un incidente: los intentos rechazados y el ingreso original de cada uno (el que tiene el
    mismo jti), ordenados por hora de escaneo. Un intento que se admitió figura como el intento rechazado
    con admitido=True, no como el ingreso que se creó, para no listarlo dos veces.
    """
    juntos: List[tuple] = []
    for conflicto in conflictos:
        juntos.append((
            _con_zona(conflicto.fecha_registro), 1,
            IntentoIngresoOut(
                id=conflicto.id, tipo="rechazado", fecha_escaneo=conflicto.fecha_registro,
                dispositivo_id=conflicto.dispositivo_id, personas=_personas_de_conflicto(conflicto),
                admitido=conflicto.admitido,
            ),
        ))
    for jti in {c.jti_involucrado for c in conflictos}:
        ingreso = ingresos_por_jti.get(jti)
        if ingreso is None:
            continue
        juntos.append((
            _con_zona(ingreso.fecha_hora_ingreso), 0,
            IntentoIngresoOut(
                id=ingreso.id, tipo="aceptado", fecha_escaneo=ingreso.fecha_hora_ingreso,
                dispositivo_id=ingreso.dispositivo_id, personas=ingreso.personas, admitido=ingreso.admitido,
            ),
        ))
    return [intento for _, _, intento in sorted(juntos, key=lambda t: (t[0], t[1]))]


def listar_incidentes(
    db: Session,
    estado: Optional[Literal["pendiente", "resuelto"]],
    desde: Optional[date],
    hasta: Optional[date],
    skip: int,
    limit: int,
) -> IncidentesPaginados:
    """
    Todos los incidentes de QR duplicado, pendientes y resueltos, del más nuevo al más viejo.

    Un incidente pendiente es una reserva en alerta; uno resuelto es una fila de resoluciones_alerta.
    El filtro de fechas usa el día de Buenos Aires en que se detectó el incidente (límites incluidos);
    las resoluciones anteriores a que se guardara la detección no tienen ese dato y quedan fuera cuando
    hay un filtro de fechas. Se ordena por detección y, si falta, por resolución.
    """
    inicio = _en_utc_sin_zona(limites_dias_negocio(desde, desde)[0]) if desde else None
    fin = _en_utc_sin_zona(limites_dias_negocio(hasta, hasta)[1]) if hasta else None

    def _en_rango(columna):
        condiciones = []
        if inicio is not None:
            condiciones.append(columna >= inicio)
        if fin is not None:
            condiciones.append(columna < fin)
        return condiciones

    # (orden, tipo, id, reserva_id): lo justo para ordenar y paginar antes de traer el detalle
    filas: List[Tuple[datetime, str, UUID]] = []
    if estado in (None, "pendiente"):
        pendientes = db.query(Reserva.id, Reserva.fecha_alerta_clonacion).filter(
            Reserva.estado_reserva == EstadoReservaEnum.ALERTA_CLONACION, *_en_rango(Reserva.fecha_alerta_clonacion),
        ).all()
        filas += [(_con_zona(f), "pendiente", rid) for rid, f in pendientes]
    if estado in (None, "resuelto"):
        resueltas = db.query(
            ResolucionAlerta.id, ResolucionAlerta.fecha_deteccion, ResolucionAlerta.fecha_resolucion
        ).filter(*_en_rango(ResolucionAlerta.fecha_deteccion)).all()
        filas += [(_con_zona(det or res), "resuelto", rid) for rid, det, res in resueltas]

    # El más nuevo primero; el id desempata para que la paginación sea estable
    filas.sort(key=lambda t: (t[0], str(t[2])), reverse=True)
    pagina = filas[skip:skip + limit]

    ids_pendientes = [i for _, tipo, i in pagina if tipo == "pendiente"]
    ids_resueltos = [i for _, tipo, i in pagina if tipo == "resuelto"]

    reservas = {
        r.id: r for r in db.query(Reserva).filter(Reserva.id.in_(ids_pendientes)).all()
    } if ids_pendientes else {}
    resoluciones = {}
    if ids_resueltos:
        for resolucion, titular, admin in (
            db.query(ResolucionAlerta, Reserva.titular, User.nombre)
            .join(Reserva, Reserva.id == ResolucionAlerta.reserva_id)
            .join(User, User.id == ResolucionAlerta.resuelto_por_id)
            .filter(ResolucionAlerta.id.in_(ids_resueltos))
            .all()
        ):
            resoluciones[resolucion.id] = (resolucion, titular, admin)

    # Los intentos de toda la página, en dos consultas
    conflictos_por_incidente: Dict[UUID, List[ConflictosSincronizacion]] = defaultdict(list)
    if ids_resueltos:
        for c in db.query(ConflictosSincronizacion).filter(ConflictosSincronizacion.resolucion_id.in_(ids_resueltos)):
            conflictos_por_incidente[c.resolucion_id].append(c)
    if ids_pendientes:
        for c in db.query(ConflictosSincronizacion).filter(
            ConflictosSincronizacion.reserva_id.in_(ids_pendientes),
            ConflictosSincronizacion.admitido.is_(None),
        ):
            conflictos_por_incidente[c.reserva_id].append(c)
    jtis = {c.jti_involucrado for lista in conflictos_por_incidente.values() for c in lista}
    ingresos_por_jti = (
        {i.jti: i for i in db.query(IngresoFisico).filter(IngresoFisico.jti.in_(jtis))} if jtis else {}
    )

    items: List[IncidenteOut] = []
    for _, tipo, incidente_id in pagina:
        conflictos = conflictos_por_incidente.get(incidente_id, [])
        if tipo == "pendiente":
            reserva = reservas[incidente_id]
            items.append(IncidenteOut(
                id=reserva.id, estado="pendiente", reserva_id=reserva.id, titular=reserva.titular,
                fecha_deteccion=reserva.fecha_alerta_clonacion,
                intentos=_intentos_del_incidente(conflictos, ingresos_por_jti),
            ))
        else:
            resolucion, titular, admin = resoluciones[incidente_id]
            items.append(IncidenteOut(
                id=resolucion.id, estado="resuelto", reserva_id=resolucion.reserva_id, titular=titular,
                fecha_deteccion=resolucion.fecha_deteccion, fecha_resolucion=resolucion.fecha_resolucion,
                resuelto_por_nombre=admin, decision=resolucion.decision, nota=resolucion.nota,
                intentos=_intentos_del_incidente(conflictos, ingresos_por_jti),
            ))
    return IncidentesPaginados(total=len(filas), items=items)
