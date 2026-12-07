import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Ban, CheckCircle2, Loader2, ScanLine, XCircle } from 'lucide-react';
import { ScannerQR } from '../components/ScannerQR';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useCapacidad } from '../hooks/useCapacidad';
import { useConexion } from '../hooks/useConexion';
import { EVENTO_OCUPACION_ACTUALIZADA } from '../lib/eventosSync';
import { validarAccesoQR } from '../services/accessValidationService';
import { dbService } from '../services/dbService';
import type { IJwtPayload } from '../types/security';
import { MENSAJE_QR_FUERA_DE_FECHA } from '../utils/vigenciaQR';

interface ResultadoValidacion {
  exito: boolean;
  mensaje: string;
  payload?: IJwtPayload | any;
}

/**
 * Escáner de la app del guardia (/acceso). El registro manual tiene su propia pantalla
 * (RegistroManual, 26.4) y la sincronización de fondo la arranca LayoutAcceso.
 */
export default function ControlAcceso() {
  const { capacidadMaxima, estado: estadoCapacidad } = useCapacidad();
  const { enLinea } = useConexion();
  const [ocupacion, setOcupacion] = useState<number>(0);
  const [escaneando, setEscaneando] = useState<boolean>(false);
  const [resultadoValidacion, setResultadoValidacion] = useState<ResultadoValidacion | null>(null);

  const [syncStatus, setSyncStatus] = useState<{ estado: string; mensaje: string } | null>(null);

  // Foco al abrir y cerrar el escáner (27.4). "Escanear QR" desaparece al abrirlo y el lector
  // desaparece al leer un código: sin esto el foco se pierde. Al abrir va al título y no al
  // campo del token, para que en el celular no aparezca el teclado tapando la cámara
  const refTituloEscaneo = useRef<HTMLHeadingElement>(null);
  const refBotonEscanear = useRef<HTMLButtonElement>(null);
  const escaneoAbierto = useRef(false);

  useEffect(() => {
    if (escaneando) {
      escaneoAbierto.current = true;
      refTituloEscaneo.current?.focus();
    } else if (escaneoAbierto.current) {
      // Vuelve a "Escanear QR", listo para el próximo visitante. El resultado se anuncia
      // solo (role="alert")
      escaneoAbierto.current = false;
      refBotonEscanear.current?.focus();
    }
  }, [escaneando]);

  useEffect(() => {
    const inicializarDB = async () => {
      try {
        await dbService.guardarConfiguracion('version_app', '1.0.0');
        const ocupacionActual = await dbService.obtenerOcupacion();
        setOcupacion(ocupacionActual);
      } catch (error) {
        console.error('Error al inicializar IndexedDB:', error);
      }
    };
    inicializarDB();
  }, []);

  // Al sincronizar, el contador de este celular se reemplaza por la ocupación real del servidor (30.2)
  useEffect(() => {
    const releerOcupacion = () => {
      dbService.obtenerOcupacion().then(setOcupacion).catch((error) => {
        console.error('No se pudo leer la ocupación guardada:', error);
      });
    };
    window.addEventListener(EVENTO_OCUPACION_ACTUALIZADA, releerOcupacion);
    return () => window.removeEventListener(EVENTO_OCUPACION_ACTUALIZADA, releerOcupacion);
  }, []);

  useEffect(() => {
    const handleSyncEvent = (e: any) => {
      const { estado, detalles } = e.detail;
      if (estado === 'iniciando' || estado === 'reintentando') {
        setSyncStatus({ estado: 'warning', mensaje: `Sincronizando ${detalles.cantidad} registros pendientes...` });
      } else if (estado === 'completado') {
        // Con 0 enviados solo se actualizó la ocupación (botón "Sincronizar ahora" sin pendientes)
        setSyncStatus({
          estado: 'success',
          mensaje: detalles.cantidad === 0 ? '¡Ocupación actualizada!' : `¡Datos Actualizados! (${detalles.cantidad} enviados)`,
        });
        setTimeout(() => setSyncStatus(null), 4000);
      } else if (estado === 'error') {
        setSyncStatus({ estado: 'error', mensaje: detalles.mensaje });
        setTimeout(() => setSyncStatus(null), 5000);
      }
    };
    window.addEventListener('sync-status', handleSyncEvent);
    return () => window.removeEventListener('sync-status', handleSyncEvent);
  }, []);

  const procesarQR = async (token: string) => {
    navigator.vibrate?.(200);
    setEscaneando(false);
    try {
      // Firma, vigencia (día de hoy dentro de la estadía) y revocación, todo con lo guardado en el dispositivo
      const validacion = await validarAccesoQR(token);
      if (validacion.status === 'INVALID_TOKEN') {
        setResultadoValidacion({ exito: false, mensaje: 'Acceso Denegado: Código QR inválido.' });
        return;
      }
      if (validacion.status === 'FUERA_DE_FECHA') {
        setResultadoValidacion({ exito: false, mensaje: MENSAJE_QR_FUERA_DE_FECHA });
        return;
      }
      if (validacion.status === 'REVOKED') {
        setResultadoValidacion({ exito: false, mensaje: 'Reserva Cancelada / Acceso Revocado' });
        return;
      }

      const { payload } = validacion;
      await dbService.registrarIngresoOffline(payload.jti, payload);
      setOcupacion(prev => prev + payload.cantidad_personas);
      setResultadoValidacion({
        exito: true,
        mensaje: `INGRESO CONFIRMADO (${payload.typ.toUpperCase()})`,
        payload: payload
      });
    } catch (error: any) {
      setResultadoValidacion({ exito: false, mensaje: `Acceso Denegado: ${error.message}` });
    }
  };

  // Con la capacidad desconocida no hay cupo que calcular ni nada que bloquear
  const lugaresDisponibles = capacidadMaxima === null ? null : capacidadMaxima - ocupacion;
  const campingLleno = lugaresDisponibles !== null && lugaresDisponibles <= 0;
  const porcentajeOcupacion = capacidadMaxima === null ? null : (ocupacion / capacidadMaxima) * 100;

  // Estilo del aviso de sincronización y del resultado: color, ícono y texto, no solo color
  const AVISO_SYNC: Record<string, { clase: string; Icono: typeof CheckCircle2 }> = {
    warning: { clase: 'border-amber-300 bg-amber-50 text-amber-900', Icono: Loader2 },
    success: { clase: 'border-bosque-200 bg-bosque-50 text-bosque-800', Icono: CheckCircle2 },
    error: { clase: 'border-red-200 bg-red-50 text-red-800', Icono: AlertTriangle },
  };
  const avisoSync = syncStatus ? AVISO_SYNC[syncStatus.estado] ?? AVISO_SYNC.error : null;

  return (
    <div className="mx-auto max-w-xl space-y-5 px-4 py-6">
      <h1 className="text-center text-2xl font-semibold text-foreground">Control de acceso</h1>

      {syncStatus && avisoSync && (
        <div
          // "Sincronizando…" ya lo anuncia la barra superior (26.1): acá solo se anuncia el resultado
          role={syncStatus.estado === 'warning' ? undefined : 'status'}
          className={cn('flex items-center justify-center gap-2 rounded-2xl border px-4 py-3 text-center font-semibold', avisoSync.clase)}
        >
          <avisoSync.Icono
            className={cn('h-5 w-5 shrink-0', syncStatus.estado === 'warning' && 'motion-safe:animate-spin')}
            aria-hidden="true"
          />
          {syncStatus.mensaje}
        </div>
      )}

      {!enLinea ? (
        // Sin internet la cuenta de este celular no es la ocupación real: no se muestra ningún número
        <div role="status" className="rounded-3xl border border-amber-300 bg-amber-50 px-5 py-4 text-amber-900">
          <p className="text-sm font-medium">Ocupación</p>
          <strong className="mt-1 block text-2xl">Sin conexión</strong>
          <p className="mt-2 text-sm">
            Sin internet no se puede mostrar la ocupación. Podés seguir registrando ingresos.
          </p>
          {estadoCapacidad === 'sin_dato' && (
            <p className="mt-2 text-sm">
              Este dispositivo todavía no descargó la capacidad máxima, así que no hay control de cupo.
              Conectate a internet una vez para descargarla.
            </p>
          )}
        </div>
      ) : lugaresDisponibles !== null && capacidadMaxima !== null && porcentajeOcupacion !== null ? (
        <div className="flex items-center justify-between rounded-3xl border border-tierra-200/70 bg-white px-5 py-4 shadow-sm">
          <div>
            <p className="text-sm font-medium text-muted-foreground">Capacidad Disponible</p>
            <h2 className={cn('mt-1 text-3xl font-bold', lugaresDisponibles < 20 ? 'text-destructive' : 'text-primary')}>
              {lugaresDisponibles} <span className="text-base font-medium text-muted-foreground">/ {capacidadMaxima}</span>
            </h2>
          </div>
          <div className="text-right">
            <p className="text-sm font-medium text-muted-foreground">Ocupación</p>
            <p className="mt-1 text-2xl font-bold text-foreground">{porcentajeOcupacion.toFixed(1)}%</p>
          </div>
        </div>
      ) : (
        <div role="status" className="rounded-3xl border border-amber-300 bg-amber-50 px-5 py-4 text-amber-900">
          <strong>
            {estadoCapacidad === 'cargando' ? 'Consultando la capacidad del camping…' : 'Capacidad no disponible'}
          </strong>
          {estadoCapacidad === 'sin_dato' && (
            <p className="mt-2">
              Este dispositivo todavía no descargó la capacidad máxima. Podés seguir registrando ingresos,
              pero sin control de cupo. Conectate a internet una vez para descargarla.
            </p>
          )}
          <p className="mt-2 text-sm">Ocupación registrada: {ocupacion} personas</p>
        </div>
      )}

      {!escaneando ? (
        <div className="flex flex-col gap-3">
          <Button
            ref={refBotonEscanear}
            onClick={() => { setResultadoValidacion(null); setEscaneando(true); }}
            disabled={campingLleno}
            className="h-16 w-full text-lg font-semibold"
          >
            {campingLleno ? <Ban className="!size-6" aria-hidden="true" /> : <ScanLine className="!size-6" aria-hidden="true" />}
            {campingLleno ? 'CAMPING LLENO' : 'Escanear QR'}
          </Button>
        </div>
      ) : (
        <div className="space-y-4 text-center">
          <h2 ref={refTituloEscaneo} tabIndex={-1} className="text-lg font-semibold text-foreground focus:outline-none">
            Apunte al código del visitante
          </h2>
          <ScannerQR onScanSuccess={procesarQR} />
          <Button variant="outline" onClick={() => setEscaneando(false)} className="h-12 w-full text-base">
            Cancelar
          </Button>
        </div>
      )}

      {resultadoValidacion && (
        <div
          role="alert"
          className={cn(
            'rounded-3xl border-2 bg-white p-5 text-center shadow-sm',
            resultadoValidacion.exito ? 'border-bosque-600 text-bosque-800' : 'border-destructive text-red-800'
          )}
        >
          {resultadoValidacion.exito ? (
            <CheckCircle2 className="mx-auto mb-2 h-12 w-12 text-primary" aria-hidden="true" />
          ) : (
            <XCircle className="mx-auto mb-2 h-12 w-12 text-destructive" aria-hidden="true" />
          )}
          <h2 className="text-xl font-bold">{resultadoValidacion.mensaje}</h2>
          {resultadoValidacion.exito && resultadoValidacion.payload && (
            <div className="mt-4 inline-block space-y-1 rounded-2xl bg-tierra-50 px-4 py-3 text-left text-base text-foreground">
              {resultadoValidacion.payload.dni && <p><strong>DNI/ID:</strong> {resultadoValidacion.payload.dni}</p>}
              {resultadoValidacion.payload.nombre && <p><strong>Nombre:</strong> {resultadoValidacion.payload.nombre}</p>}
              <p><strong>Personas Ingresadas:</strong> {resultadoValidacion.payload.cantidad_personas}</p>
              {resultadoValidacion.payload.monto_cobrado !== undefined && (
                <p><strong>Monto cobrado:</strong> ${Number(resultadoValidacion.payload.monto_cobrado).toFixed(2)}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
