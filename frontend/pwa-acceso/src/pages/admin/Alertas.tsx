import { useEnfocarAviso } from '@/hooks/useFocoDeFormulario';
import { useState } from 'react';
import { TarjetaIncidente } from '@/components/admin/TarjetaIncidente';
import { useAlertas } from '@/hooks/useAlertas';
import {
  AlertasApiError,
  type AlertaClonacion,
  type DatosResolucion,
  type DecisionIncidente,
} from '@/services/alertasService';

const RESULTADO: Record<DecisionIncidente, string> = {
  ambos: 'se admitieron todos los ingresos.',
  uno: 'se admitió un solo ingreso.',
  ninguno: 'no se admitió ningún ingreso.',
};

export function Alertas() {
  const { alertas, estado, error, actualizando, recargar, resolver } = useAlertas();
  const [aviso, setAviso] = useState<string | null>(null);
  // Al resolver, la tarjeta sale del listado: el foco pasa al aviso (27.3)
  const refAviso = useEnfocarAviso<HTMLParagraphElement>(aviso ?? '');

  const manejarResolver = async (alerta: AlertaClonacion, datos: DatosResolucion): Promise<void> => {
    try {
      await resolver(alerta.reserva_id, datos);
      setAviso(`Incidente de ${alerta.titular} resuelto: ${RESULTADO[datos.decision]}`);
    } catch (e) {
      if (e instanceof AlertasApiError && e.status === 409) {
        setAviso('Ese incidente ya había sido resuelto por otro administrador. Se actualizó el listado.');
        return;
      }
      throw e; // el resto de los errores los muestra la tarjeta
    }
  };

  return (
    <section aria-labelledby="titulo-alertas" style={{ padding: 20, maxWidth: 800 }}>
      <h1 id="titulo-alertas">Alertas de acceso</h1>

      {aviso && (
        <p ref={refAviso} role="status" tabIndex={-1} style={{ color: '#2b6b2b' }}>
          {aviso}
        </p>
      )}
      {actualizando && estado !== 'cargando' && (
        <p role="status" style={{ fontSize: 13, color: '#52525b' }}>Actualizando…</p>
      )}

      {estado === 'cargando' && <p role="status">Cargando alertas…</p>}

      {estado === 'error' && (
        <div role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => void recargar()}>Reintentar</button>
        </div>
      )}

      {estado === 'vacio' && (
        <p style={{ color: '#2b6b2b' }}>No hay incidentes pendientes. Todos los accesos están en orden.</p>
      )}

      {estado === 'listo' && (
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 12 }}>
          {alertas.map((alerta) => (
            <li key={alerta.reserva_id}>
              <TarjetaIncidente alerta={alerta} onResolver={manejarResolver} />
            </li>
          ))}
        </ul>
      )}

      {/* Si el listado ya estaba cargado y falla una actualización, no se tira lo que se ve */}
      {(estado === 'listo' || estado === 'vacio') && error && (
        <p role="alert" style={{ color: '#b42318' }}>{`No se pudo actualizar el listado: ${error}`}</p>
      )}
    </section>
  );
}