import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AUTH_EXPIRED_EVENT, useAuth } from '@/context/AuthContext';
import { hoyEnArgentina } from '@/lib/cobros';
import {
  ETIQUETA_INTENTO,
  FORMATO_ESCANEO,
  FORMATO_FECHA_HORA,
  TEXTO_DECISION,
  nombreDeDispositivo,
  personasEnTexto,
} from '@/lib/incidentes';
import { numeroReserva, textoPaginacion, totalPaginas } from '@/lib/reservasAdmin';
import {
  AlertasApiError,
  mensajeDeError,
  obtenerHistorialIncidentes,
  type ConsultaIncidentes,
  type Incidente,
  type IncidentesPaginados,
} from '@/services/alertasService';

const CLASE_SELECT =
  'flex h-9 w-44 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

const ETIQUETA_ESTADO: Record<Incidente['estado'], string> = {
  pendiente: 'Pendiente',
  resuelto: 'Resuelto',
};

interface Pedido extends ConsultaIncidentes {
  // Cambia en cada pedido, así "Filtrar" o "Reintentar" con los mismos datos vuelven a pedir
  numero: number;
}

const SIN_FILTROS: ConsultaIncidentes = { estado: '', desde: '', hasta: '', pagina: 0 };

const fechaHora = (iso: string | null): string =>
  iso ? FORMATO_FECHA_HORA.format(new Date(iso)) : 'sin fecha registrada';

/**
 * Historial de incidentes de QR duplicado (30.5): los pendientes y los ya resueltos, con la fecha,
 * la reserva, los escaneos de cada uno y lo que decidió el administrador. Se filtra por estado y
 * por el día (de Buenos Aires) en que se detectó el incidente.
 */
export default function HistorialIncidentes() {
  const { token } = useAuth();
  const [hoy] = useState(() => hoyEnArgentina());
  const [estado, setEstado] = useState<ConsultaIncidentes['estado']>('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [pedido, setPedido] = useState<Pedido>({ ...SIN_FILTROS, numero: 0 });

  const [datos, setDatos] = useState<IncidentesPaginados | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorRango, setErrorRango] = useState<string | null>(null);

  useEffect(() => {
    const control = new AbortController();
    setCargando(true);
    obtenerHistorialIncidentes(token, pedido, control.signal)
      .then((respuesta) => {
        if (control.signal.aborted) return;
        setDatos(respuesta);
        setError(null);
      })
      .catch((e: unknown) => {
        if (control.signal.aborted) return;
        if (e instanceof AlertasApiError && e.status === 401) {
          window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
        }
        setError(mensajeDeError(e));
      })
      .finally(() => {
        if (!control.signal.aborted) setCargando(false);
      });
    return () => control.abort();
  }, [token, pedido]);

  const filtrar = (e: FormEvent) => {
    e.preventDefault();
    // Las fechas AAAA-MM-DD se pueden comparar como texto; cada una es opcional
    const problema = desde && hasta && desde > hasta ? 'La fecha "desde" no puede ser posterior a "hasta".' : null;
    setErrorRango(problema);
    if (problema) return;
    setPedido((anterior) => ({ estado, desde, hasta, pagina: 0, numero: anterior.numero + 1 }));
  };

  const limpiar = () => {
    setEstado('');
    setDesde('');
    setHasta('');
    setErrorRango(null);
    setPedido((anterior) => ({ ...SIN_FILTROS, numero: anterior.numero + 1 }));
  };

  const irAPagina = (pagina: number) =>
    setPedido((anterior) => ({ ...anterior, pagina, numero: anterior.numero + 1 }));

  const hayFiltros = pedido.estado !== '' || pedido.desde !== '' || pedido.hasta !== '';

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-zinc-900">Historial de incidentes</h1>

      <form onSubmit={filtrar} noValidate aria-label="Filtros del historial de incidentes" className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="incidentes-estado">Estado</Label>
          <select
            id="incidentes-estado"
            className={CLASE_SELECT}
            value={estado}
            onChange={(e) => setEstado(e.target.value as ConsultaIncidentes['estado'])}
          >
            <option value="">Todos</option>
            <option value="pendiente">Pendientes</option>
            <option value="resuelto">Resueltos</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="incidentes-desde">Detectado desde</Label>
          <Input
            id="incidentes-desde"
            type="date"
            value={desde}
            max={hoy}
            onChange={(e) => setDesde(e.target.value)}
            className="w-44"
            aria-describedby={errorRango ? 'incidentes-error-rango' : undefined}
            aria-invalid={errorRango ? true : undefined}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="incidentes-hasta">Detectado hasta</Label>
          <Input
            id="incidentes-hasta"
            type="date"
            value={hasta}
            max={hoy}
            onChange={(e) => setHasta(e.target.value)}
            className="w-44"
            aria-describedby={errorRango ? 'incidentes-error-rango' : undefined}
            aria-invalid={errorRango ? true : undefined}
          />
        </div>
        <Button type="submit" disabled={cargando}>
          Filtrar
        </Button>
        <Button type="button" variant="outline" onClick={limpiar} disabled={cargando}>
          Limpiar filtros
        </Button>
      </form>

      {errorRango && (
        <p id="incidentes-error-rango" role="alert" className="text-sm text-destructive">
          {errorRango}
        </p>
      )}

      <div>
        {cargando && datos && (
          <p role="status" className="mb-2 text-xs text-zinc-600">
            Actualizando…
          </p>
        )}
        {cargando && !datos ? (
          <p role="status" className="text-zinc-600">
            Cargando incidentes…
          </p>
        ) : error ? (
          <div className="space-y-3">
            <p role="alert" className="text-red-700">
              {`No se pudo consultar el historial. ${error}`}
            </p>
            <Button variant="outline" onClick={() => irAPagina(pedido.pagina)}>
              Reintentar
            </Button>
          </div>
        ) : datos && datos.items.length === 0 ? (
          <p role="status" className="text-zinc-600">
            {hayFiltros ? 'No hay incidentes con esos filtros.' : 'Todavía no hubo incidentes de QR duplicado.'}
          </p>
        ) : datos ? (
          <>
            <p role="status" className="mb-3 text-sm text-zinc-600">
              {datos.total === 1 ? '1 incidente' : `${datos.total} incidentes`}
            </p>
            <ul className="grid list-none gap-3 p-0">
              {datos.items.map((incidente) => (
                <li key={incidente.id}>
                  <TarjetaHistorial incidente={incidente} />
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>

      {!error && datos && datos.items.length > 0 && (
        <nav aria-label="Paginación del historial de incidentes" className="flex items-center justify-between gap-3">
          <p className="text-sm text-zinc-600">{textoPaginacion(pedido.pagina, datos.items.length, datos.total)}</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={pedido.pagina === 0 || cargando} onClick={() => irAPagina(pedido.pagina - 1)}>
              Anterior
            </Button>
            <span className="text-sm text-zinc-600">{`Página ${pedido.pagina + 1} de ${totalPaginas(datos.total)}`}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={pedido.pagina + 1 >= totalPaginas(datos.total) || cargando}
              onClick={() => irAPagina(pedido.pagina + 1)}
            >
              Siguiente
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}

function TarjetaHistorial({ incidente }: { incidente: Incidente }) {
  const idTitulo = `incidente-historial-${incidente.id}`;
  const idIntentos = `intentos-historial-${incidente.id}`;
  const resuelto = incidente.estado === 'resuelto';

  return (
    <article
      aria-labelledby={idTitulo}
      className={`rounded-lg border p-4 ${resuelto ? 'border-zinc-300 bg-white' : 'border-amber-400 bg-amber-50'}`}
    >
      <h2 id={idTitulo} className="text-base font-bold text-zinc-900">
        {`Reserva ${numeroReserva(incidente.reserva_id)} · ${incidente.titular}`}
      </h2>
      {/* El estado va en texto, no solo en el color del borde */}
      <p className="mt-1 text-sm">
        <strong>Estado:</strong> {ETIQUETA_ESTADO[incidente.estado]}
      </p>

      <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="font-medium">Detectado</dt>
        <dd>{fechaHora(incidente.fecha_deteccion)}</dd>
        {resuelto && (
          <>
            <dt className="font-medium">Resuelto</dt>
            <dd>
              {`${fechaHora(incidente.fecha_resolucion)}${incidente.resuelto_por_nombre ? ` por ${incidente.resuelto_por_nombre}` : ''}`}
            </dd>
            <dt className="font-medium">Decisión</dt>
            <dd>{incidente.decision ? TEXTO_DECISION[incidente.decision] : 'No registrada (resuelto antes de guardar la decisión)'}</dd>
            {incidente.nota && (
              <>
                <dt className="font-medium">Nota</dt>
                <dd>{incidente.nota}</dd>
              </>
            )}
          </>
        )}
      </dl>

      <p id={idIntentos} className="mb-1 mt-3 text-sm font-bold">
        Escaneos de este incidente, por hora de escaneo
      </p>
      {incidente.intentos.length === 0 ? (
        <p className="text-sm">No hay escaneos registrados para este incidente.</p>
      ) : (
        <ol aria-labelledby={idIntentos} className="m-0 list-decimal pl-5 text-sm">
          {incidente.intentos.map((intento) => (
            <li key={intento.id}>
              <strong>{ETIQUETA_INTENTO[intento.tipo]}</strong>
              {' · '}
              {intento.fecha_escaneo ? (
                <time dateTime={intento.fecha_escaneo}>{FORMATO_ESCANEO.format(new Date(intento.fecha_escaneo))}</time>
              ) : (
                'sin hora registrada'
              )}
              {' · '}
              {nombreDeDispositivo(intento.dispositivo_id)}
              {' · '}
              {personasEnTexto(intento.personas)}
              {/* El resultado de cada escaneo en texto: admitido o no (en un pendiente todavía no se decidió) */}
              {intento.admitido === true && resuelto && ' · Admitido'}
              {intento.admitido === false && ' · No admitido'}
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}
