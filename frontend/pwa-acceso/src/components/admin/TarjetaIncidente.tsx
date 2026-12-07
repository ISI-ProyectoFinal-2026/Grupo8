import { useEffect, useRef, useState } from 'react';
import {
  mensajeDeError,
  type AlertaClonacion,
  type DatosResolucion,
  type IntentoIngreso,
} from '@/services/alertasService';
import { ZONA_NEGOCIO } from '@/utils/vigenciaQR';

interface Props {
  alerta: AlertaClonacion;
  onResolver: (alerta: AlertaClonacion, datos: DatosResolucion) => Promise<void>;
}

const formatearFechaHora = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : 'sin fecha registrada';

// La hora de cada escaneo va con segundos y siempre en Buenos Aires y en 24 h: los intentos de un
// clon suelen estar a pocos minutos y el administrador puede abrir el panel desde otra zona
const FORMATO_ESCANEO = new Intl.DateTimeFormat('es-AR', {
  timeZone: ZONA_NEGOCIO,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const FORMATO_HORA = new Intl.DateTimeFormat('es-AR', {
  timeZone: ZONA_NEGOCIO,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

// El tipo se lee en texto, no solo por el orden o el color
const ETIQUETA_INTENTO: Record<IntentoIngreso['tipo'], string> = {
  aceptado: 'Ingreso aceptado',
  rechazado: 'Intento rechazado',
};

// Una opción de "admitir solo uno" describe el intento con los mismos datos que la lista de escaneos
const personasEnTexto = (n: number): string => (n === 1 ? '1 persona' : `${n} personas`);

// El identificador completo es largo: alcanza con el principio para distinguir un celular de otro
const nombreDeDispositivo = (id: string | null): string =>
  id ? `Dispositivo ${id.slice(0, 8)}` : 'Dispositivo desconocido';

// La fecha de ingreso viene sin hora: se da vuelta el texto y no se pasa por Date, para que la zona horaria no la corra un día
const formatearFecha = (iso: string): string => iso.split('-').reverse().join('/');

export function TarjetaIncidente({ alerta, onResolver }: Props) {
  const [confirmando, setConfirmando] = useState(false);
  const [nota, setNota] = useState('');
  // Elección del administrador: "ambos", "ninguno" o el id del intento que se admite solo
  const [eleccion, setEleccion] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idNota = `nota-${alerta.reserva_id}`;
  const idTitulo = `incidente-${alerta.reserva_id}`;
  const idIntentos = `intentos-${alerta.reserva_id}`;
  const nombreOpcion = `decision-${alerta.reserva_id}`;
  // Pueden admitirse los ingresos que hoy cuentan y los intentos sin decidir; los ya descartados quedan solo como historial
  const candidatos = alerta.intentos.filter((i) => i.admitido !== false);

  // "Resolver incidente" se reemplaza por la confirmación: el foco pasa a la nota y, si se
  // cancela, vuelve al botón (27.3). Si se resuelve, la tarjeta sale y Alertas enfoca el aviso
  const refPrimeraOpcion = useRef<HTMLInputElement>(null);
  const refBotonResolver = useRef<HTMLButtonElement>(null);
  const volverAlBoton = useRef(false);

  useEffect(() => {
    if (confirmando) {
      refPrimeraOpcion.current?.focus();
    } else if (volverAlBoton.current) {
      volverAlBoton.current = false;
      refBotonResolver.current?.focus();
    }
  }, [confirmando]);

  const cancelar = () => {
    volverAlBoton.current = true;
    setConfirmando(false);
    setEleccion(null);
    setError(null);
  };

  const confirmar = async (): Promise<void> => {
    if (eleccion === null) return;
    setEnviando(true);
    setError(null);
    const datos: DatosResolucion =
      eleccion === 'ambos' || eleccion === 'ninguno'
        ? { decision: eleccion, nota }
        : { decision: 'uno', intentoId: eleccion, nota };
    try {
      await onResolver(alerta, datos);
      setConfirmando(false);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <article
      aria-labelledby={idTitulo}
      style={{ border: '1px solid #f0ad4e', background: '#fff8e5', borderRadius: 8, padding: 16 }}
    >
      <p id={idTitulo} style={{ margin: 0, fontWeight: 'bold', color: '#8a5a00' }}>
        {`Intento de múltiple ingreso detectado para el titular ${alerta.titular}`}
      </p>
      <p style={{ margin: '8px 0 0', fontSize: 14 }}>
        {`Reserva #${alerta.reserva_id.slice(0, 8)} · ingreso ${formatearFecha(alerta.fecha_ingreso)}`}
      </p>
      <p style={{ margin: '4px 0 0', fontSize: 14 }}>
        {`Detectado el ${formatearFechaHora(alerta.fecha_alerta_clonacion)}`}
      </p>

      <p id={idIntentos} style={{ margin: '12px 0 4px', fontSize: 14, fontWeight: 'bold' }}>
        Escaneos de este QR, por hora de escaneo
      </p>
      {alerta.intentos.length === 0 ? (
        <p style={{ margin: 0, fontSize: 14 }}>No hay escaneos registrados para esta reserva.</p>
      ) : (
        <ol aria-labelledby={idIntentos} style={{ margin: 0, paddingLeft: 20, fontSize: 14 }}>
          {alerta.intentos.map((intento) => (
            <li key={intento.id}>
              <strong>{ETIQUETA_INTENTO[intento.tipo]}</strong>
              {' · '}
              {intento.fecha_escaneo ? (
                <time dateTime={intento.fecha_escaneo}>
                  {FORMATO_ESCANEO.format(new Date(intento.fecha_escaneo))}
                </time>
              ) : (
                'sin hora registrada'
              )}
              {' · '}
              {nombreDeDispositivo(intento.dispositivo_id)}
              {' · '}
              {personasEnTexto(intento.personas)}
              {intento.admitido === false && ' · No admitido'}
            </li>
          ))}
        </ol>
      )}
      <p style={{ margin: '4px 0 0', fontSize: 12, color: '#52525b' }}>
        La hora es la del escaneo en la app del guardia (hora de Buenos Aires), no la de sincronización.
      </p>

      {!confirmando ? (
        <button
          ref={refBotonResolver}
          type="button"
          onClick={() => setConfirmando(true)}
          style={{ marginTop: 12 }}
        >
          Resolver incidente
        </button>
      ) : (
        <div style={{ marginTop: 12 }}>
          <fieldset disabled={enviando} style={{ margin: '0 0 12px', padding: 8 }}>
            <legend>¿A quién se admite?</legend>
            <label style={{ display: 'block', marginBottom: 4 }}>
              <input
                ref={refPrimeraOpcion}
                type="radio"
                name={nombreOpcion}
                checked={eleccion === 'ambos'}
                onChange={() => setEleccion('ambos')}
              />{' '}
              Admitir todos los ingresos
            </label>
            {candidatos.map((intento) => (
              <label key={intento.id} style={{ display: 'block', marginBottom: 4 }}>
                <input
                  type="radio"
                  name={nombreOpcion}
                  checked={eleccion === intento.id}
                  onChange={() => setEleccion(intento.id)}
                />{' '}
                {`Admitir solo: ${ETIQUETA_INTENTO[intento.tipo]} de las ${
                  intento.fecha_escaneo ? FORMATO_HORA.format(new Date(intento.fecha_escaneo)) : 'hora desconocida'
                } · ${nombreDeDispositivo(intento.dispositivo_id)} · ${personasEnTexto(intento.personas)}`}
              </label>
            ))}
            <label style={{ display: 'block' }}>
              <input
                type="radio"
                name={nombreOpcion}
                checked={eleccion === 'ninguno'}
                onChange={() => setEleccion('ninguno')}
              />{' '}
              No admitir a ninguno
            </label>
          </fieldset>
          <p style={{ margin: '0 0 8px', fontSize: 14 }}>
            Confirmá solo si ya verificaste la situación en la puerta. La ocupación se recalcula con las personas admitidas
            y la reserva vuelve a su estado anterior.
          </p>
          <label htmlFor={idNota} style={{ display: 'block', marginBottom: 4 }}>
            Nota (opcional)
          </label>
          <textarea
            id={idNota}
            value={nota}
            maxLength={500}
            disabled={enviando}
            onChange={(e) => setNota(e.target.value)}
            style={{ width: '100%', boxSizing: 'border-box' }}
          />
          {error && <p role="alert" style={{ color: '#b42318' }}>{error}</p>}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" disabled={enviando || eleccion === null} onClick={() => void confirmar()}>
              {enviando ? 'Resolviendo…' : 'Confirmar resolución'}
            </button>
            <button type="button" disabled={enviando} onClick={cancelar}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </article>
  );
}