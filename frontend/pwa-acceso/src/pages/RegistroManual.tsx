import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Ban, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useConexion } from '@/hooks/useConexion';
import { MontoInput } from '@/components/MontoInput';
import { numeroAMontoVisual, parsearMontoNumerico } from '@/utils/formatoMonto';
import {
  ETIQUETA_FORMA_PAGO,
  FORMA_PAGO_POR_DEFECTO,
  normalizarFormaPago,
  type FormaPago,
} from '@/lib/formaPago';
import { formatearMonto } from '@/lib/cotizacion';
import {
  describirPrecio,
  esPorUnidad,
  validarCantidadParaTipo,
  validarNochesParaTipo,
} from '@/lib/tiposReserva';
import { formatearFecha } from '@/lib/fechas';
import {
  formatearFechaHora,
  padronPuedeEstarDesactualizado,
  verificarSocio,
  type EstadoSocio,
} from '@/lib/padronSocios';
import { MAX_NOCHES, validarDni } from '@/lib/validaciones';
import { validarAccesoQR } from '@/services/accessValidationService';
import { MENSAJE_QR_FUERA_DE_FECHA } from '@/utils/vigenciaQR';
import { dbService } from '@/services/dbService';
import {
  calcularMontoManual,
  calcularMontoManualConDescuentos,
  calcularMontoUnidadConDescuento,
  type PersonaMonto,
} from '@/utils/montoManual';

/** Lo que muestra la confirmación (pantalla 4 del documento). */
interface IngresoRegistrado {
  idLocal: string;
  personas: number;
  monto: number;
  formaPago: FormaPago;
}

const TIPO_ESPONTANEO = 'Espontaneo';
const TIPO_CON_RESERVA = 'Manual con Reserva';

/**
 * Lo que se carga de cada persona marcada como socio (29.5): la primera es el titular y las
 * demás son acompañantes que el guardia agrega con "Agregar socio". Quien no es socio no se carga:
 * se cuenta por tramo de edad.
 */
interface PersonaForm {
  esSocio: boolean;
  dni: string; // solo de los acompañantes: el DNI del titular es el del formulario
  aplicarIgual: boolean; // el guardia aplica el descuento aunque el padrón no lo confirme
}

const PERSONA_VACIA: PersonaForm = {
  esSocio: false,
  dni: '',
  aplicarIgual: false,
};

const FORMULARIO_VACIO = {
  dni: '',
  nombre: '',
  acompanantes: 0,
  tipo: TIPO_ESPONTANEO,
  codigo: '', // texto del QR de la reserva; solo se pide en "Manual con Reserva"
  tipoReservaId: '', // tipo de reserva elegido; solo sin reserva y con los tipos ya descargados (29.2)
  noches: '0',
  personas: [] as PersonaForm[], // el titular y los acompañantes que son socios; solo si hay descuento de socio (29.5)
  tramos: {} as Record<string, string>, // personas por tramo de edad (código del descuento → cantidad); solo si hay descuentos por edad (29.4)
  monto: '', // texto que ve el guardia ("12.500,5"); el número se calcula al guardar (28.5)
  formaPago: FORMA_PAGO_POR_DEFECTO, // cómo pagó el visitante (29.3)
  montoEditado: false, // el guardia cambió el monto a mano: deja de recalcularse solo
};

// Si cambia alguno de estos, el monto calculado se vuelve a mostrar
const CAMPOS_QUE_CAMBIAN_EL_MONTO: string[] = [
  'tipo',
  'tipoReservaId',
  'noches',
  'acompanantes',
  'personas',
  'tramos',
];

const etiquetaPersona = (indice: number) =>
  indice === 0 ? 'titular' : `socio acompañante ${indice}`;

const soloDigitos = (valor: string) => valor.replace(/\D/g, '');

const textoRevision = (
  revision: EstadoSocio | { estado: 'SIN_DNI' }
): string => {
  switch (revision.estado) {
    case 'VIGENTE':
      return `Socio vigente (cuota hasta el ${formatearFecha(revision.vence)}).`;
    case 'VENCIDA':
      return revision.vence
        ? `Socio con la cuota vencida el ${formatearFecha(revision.vence)}: no se aplica el descuento.`
        : 'Socio con la cuota vencida: no se aplica el descuento.';
    case 'NO_FIGURA':
      return 'No figura en el padrón guardado: no se aplica el descuento.';
    case 'SIN_PADRON':
      return 'Este dispositivo todavía no descargó el padrón de socios: no se puede verificar.';
    default:
      return 'Ingresá el DNI para verificar al socio.';
  }
};

/**
 * Registro manual de la app del guardia (/acceso/manual), con cobro en efectivo.
 * Con "Manual con Reserva" se pide el código del QR: se verifica con la clave pública del
 * dispositivo (sirve sin conexión) y el ingreso queda vinculado a esa reserva (29.1).
 * Sin reserva se elige el tipo y las noches, y el monto se calcula solo con los precios
 * guardados en el dispositivo; el guardia lo puede corregir (29.2).
 * Tiene dos vistas en el mismo componente: el formulario y, al guardar, la confirmación
 * con el ID local. No es otra ruta a propósito: si se recarga o se vuelve atrás, aparece
 * el formulario vacío y no una confirmación de un ingreso que ya quedó guardado.
 */
export default function RegistroManual() {
  const navigate = useNavigate();
  const { enLinea } = useConexion();
  const [form, setForm] = useState(FORMULARIO_VACIO);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [registrado, setRegistrado] = useState<IngresoRegistrado | null>(null);
  const tituloConfirmacion = useRef<HTMLHeadingElement>(null);

  // Cupo con lo guardado en el dispositivo: sirve igual sin conexión. dbService lo vuelve a controlar al guardar
  const cupo = useLiveQuery(async () => {
    const [capacidad, ocupacion] = await Promise.all([
      dbService.obtenerCapacidadMaxima(),
      dbService.obtenerOcupacion(),
    ]);
    return { capacidad, ocupacion };
  }, []);
  const campingLleno =
    cupo?.capacidad != null && cupo.ocupacion >= cupo.capacidad;
  const conReserva = form.tipo === TIPO_CON_RESERVA;

  // Tipos de reserva guardados en el dispositivo. undefined = todavía leyendo; vacío = nunca se descargaron
  const tipos = useLiveQuery(() => dbService.obtenerTiposReserva(), []);
  const hayTipos = (tipos?.length ?? 0) > 0;
  const sinTiposDescargados = tipos !== undefined && tipos.length === 0;
  const usaTipos = !conReserva && hayTipos;
  const tipoElegido = usaTipos
    ? tipos?.find((tipo) => tipo.id === form.tipoReservaId)
    : undefined;
  const personasSinReserva = form.acompanantes + 1;

  // Descuentos activos guardados en el dispositivo (29.4). lista = null: nunca se descargaron
  const descuentosGuardados = useLiveQuery(
    async () => ({ lista: await dbService.obtenerDescuentosActivos() }),
    []
  );
  const descuentos = descuentosGuardados?.lista ?? [];
  // Por persona (carpa, espontáneo) los descuentos se cuentan por persona; por unidad (cabaña, casa)
  // solo cuenta si el titular es socio
  const porPersona = usaTipos && !!tipoElegido && !esPorUnidad(tipoElegido);
  const porUnidad = usaTipos && !!tipoElegido && esPorUnidad(tipoElegido);
  const tramosEdad = porPersona
    ? descuentos.filter((d) => d.aplica_a === 'edad')
    : [];
  const pedirEdades = tramosEdad.length > 0;
  const sinDescuentosDescargados =
    (porPersona || porUnidad) &&
    descuentosGuardados !== undefined &&
    descuentosGuardados.lista === null;
  const hayDescuentoSocio = descuentos.some((d) => d.aplica_a === 'socio');
  const pedirSocios = (porPersona || porUnidad) && hayDescuentoSocio;
  const pedirPersonas = pedirEdades || pedirSocios;

  // Titular y acompañantes socios: la lista solo tiene a quienes se marcaron
  const titularForm = pedirSocios
    ? (form.personas[0] ?? PERSONA_VACIA)
    : PERSONA_VACIA;
  const sociosAcompanantes =
    pedirSocios && porPersona
      ? form.personas.slice(1, 1 + form.acompanantes)
      : [];
  const personasForm: PersonaForm[] = [titularForm, ...sociosAcompanantes];
  const cantidadSocios =
    (titularForm.esSocio ? 1 : 0) + sociosAcompanantes.length;
  // Las demás personas no se cargan una por una: se cuentan por tramo de edad
  const sinSocio = Math.max(personasSinReserva - cantidadSocios, 0);
  const cantidadEnTramo = (codigo: string) =>
    Math.max(parseInt(form.tramos[codigo] ?? '', 10) || 0, 0);
  const enTramos = tramosEdad.reduce(
    (suma, d) => suma + cantidadEnTramo(d.codigo),
    0
  );
  const tramosExcedidos = pedirEdades && enTramos > sinSocio;

  // Padrón de socios guardado en el dispositivo (29.5). padron = null: nunca se descargó
  const padronGuardado = useLiveQuery(
    async () => ({ padron: await dbService.obtenerPadronSocios() }),
    []
  );
  const padron = padronGuardado?.padron ?? null;
  const dniDe = (indice: number) =>
    (indice === 0 ? form.dni : personasForm[indice].dni).trim();
  // Lo que dice el padrón de cada persona marcada como socio; null si no se marcó
  const revisiones: Array<EstadoSocio | { estado: 'SIN_DNI' } | null> =
    personasForm.map((persona, i) => {
      if (!pedirSocios || !persona.esSocio) return null;
      return dniDe(i)
        ? verificarSocio(padron, dniDe(i))
        : { estado: 'SIN_DNI' };
    });
  // El descuento de socio se aplica si el padrón lo confirma o si el guardia decidió aplicarlo igual
  const aplicaSocio = (indice: number) => {
    const revision = revisiones[indice];
    if (!revision) return false;
    if (revision.estado === 'VIGENTE') return true;
    return revision.estado !== 'SIN_DNI' && personasForm[indice].aplicarIgual;
  };

  const cambiarPersona = (indice: number, cambios: Partial<PersonaForm>) =>
    cambiar(
      'personas',
      personasForm.map((persona, i) =>
        i === indice ? { ...persona, ...cambios } : persona
      )
    );
  const agregarSocio = () =>
    cambiar('personas', [...personasForm, { ...PERSONA_VACIA, esSocio: true }]);
  const quitarSocio = (indice: number) =>
    cambiar(
      'personas',
      personasForm.filter((_, i) => i !== indice)
    );
  // Un tramo no puede tener más personas que las que quedan sin contar a los socios y a los otros tramos
  const cambiarTramo = (codigo: string, valor: string) => {
    const disponibles = sinSocio - (enTramos - cantidadEnTramo(codigo));
    const cantidad = Math.min(
      Math.max(parseInt(valor, 10) || 0, 0),
      Math.max(disponibles, 0)
    );
    cambiar('tramos', {
      ...form.tramos,
      [codigo]: valor === '' ? '' : String(cantidad),
    });
  };
  // Con socios marcados, se avisa que el padrón puede no estar al día (sin conexión o de hace más de un día)
  const avisoPadron =
    padron &&
    revisiones.some((revision) => revision !== null) &&
    padronPuedeEstarDesactualizado(padron, enLinea)
      ? `Padrón guardado el ${formatearFechaHora(padron.descargado_en)}. Puede estar desactualizado: si el visitante dice ser socio y no figura, revisalo con el listado de socios del panel.`
      : null;

  const nochesValidas =
    !!tipoElegido && validarNochesParaTipo(form.noches, tipoElegido) === null;
  const personasMonto: PersonaMonto[] = [
    ...personasForm.flatMap((persona, i) =>
      persona.esSocio ? [{ edad: null, socio: aplicaSocio(i) }] : []
    ),
    ...tramosEdad.flatMap((d) =>
      Array.from({ length: cantidadEnTramo(d.codigo) }, () => ({
        edad: null,
        socio: false,
        porcentajeEdad: d.porcentaje,
      }))
    ),
  ];
  // El resto de las personas paga el precio completo
  while (personasMonto.length < personasSinReserva)
    personasMonto.push({ edad: null, socio: false });
  const conDescuentos =
    tipoElegido && pedirPersonas && nochesValidas && !tramosExcedidos
      ? porUnidad
        ? calcularMontoUnidadConDescuento(
            tipoElegido,
            Number(form.noches),
            aplicaSocio(0),
            descuentos
          )
        : calcularMontoManualConDescuentos(
            tipoElegido,
            personasMonto,
            Number(form.noches),
            descuentos
          )
      : null;
  const montoCalculado =
    conDescuentos?.total ??
    (tipoElegido && nochesValidas && !pedirPersonas
      ? calcularMontoManual(
          tipoElegido,
          personasSinReserva,
          Number(form.noches)
        )
      : null);
  // Mientras el guardia no lo toque, el monto es el calculado (con el mismo formato del campo)
  const montoMostrado =
    !form.montoEditado && montoCalculado !== null
      ? numeroAMontoVisual(montoCalculado)
      : form.monto;

  // Al cambiar de vista, el foco va al título de la confirmación: el lector la anuncia
  // y el foco no queda perdido en el botón "Guardar ingreso", que ya no existe
  useEffect(() => {
    if (registrado) tituloConfirmacion.current?.focus();
  }, [registrado]);

  const cambiar = <K extends keyof typeof FORMULARIO_VACIO>(
    campo: K,
    valor: (typeof FORMULARIO_VACIO)[K]
  ) =>
    setForm((actual) => ({
      ...actual,
      [campo]: valor,
      ...(CAMPOS_QUE_CAMBIAN_EL_MONTO.includes(campo)
        ? { montoEditado: false }
        : {}),
    }));

  // Una cabaña se reserva por al menos una noche: al elegirla, las noches no pueden quedar en 0
  const elegirTipoReserva = (id: string) => {
    const tipo = tipos?.find((t) => t.id === id);
    setForm((actual) => ({
      ...actual,
      tipoReservaId: id,
      montoEditado: false,
      noches:
        tipo && esPorUnidad(tipo) && Number(actual.noches) < 1
          ? '1'
          : actual.noches,
    }));
  };

  const guardar = async (evento: FormEvent) => {
    evento.preventDefault();
    setError(null);

    if (!form.nombre.trim()) {
      setError('Completá el nombre del visitante.');
      return;
    }
    // Sin socios marcados el DNI es opcional; con reserva sí hace falta para vincular el ingreso
    if (conReserva && !form.dni.trim()) {
      setError('Completá el DNI y el nombre del visitante.');
      return;
    }
    if (usaTipos) {
      if (!tipoElegido) {
        setError('Elegí el tipo de reserva.');
        return;
      }
      const errorTipo =
        validarNochesParaTipo(form.noches, tipoElegido) ??
        validarCantidadParaTipo(String(personasSinReserva), tipoElegido);
      if (errorTipo) {
        setError(errorTipo);
        return;
      }
      if (pedirEdades) {
        if (tramosExcedidos) {
          setError(
            'Los tramos de edad suman más personas de las que hay sin contar a los socios.'
          );
          return;
        }
      }
      if (pedirSocios) {
        // Cada persona marcada como socio necesita su DNI para verificarla
        const indiceSinDni = personasForm.findIndex(
          (persona, i) => persona.esSocio && validarDni(dniDe(i)) !== null
        );
        if (indiceSinDni !== -1) {
          setError(
            `Ingresá el DNI del ${etiquetaPersona(indiceSinDni)} (7 u 8 dígitos).`
          );
          return;
        }
        // Dos personas no pueden tener el mismo DNI: sería un error de carga
        const dnis = personasForm
          .map((persona, i) => (persona.esSocio ? dniDe(i) : null))
          .filter((dni): dni is string => dni !== null);
        const repetido = dnis.find((dni, i) => dnis.indexOf(dni) !== i);
        if (repetido) {
          setError(
            `El DNI ${repetido} está cargado en más de una persona: cada socio tiene el suyo.`
          );
          return;
        }
      }
    }

    const monto = parsearMontoNumerico(montoMostrado);
    if (monto === null) {
      setError('Ingresá el monto cobrado (0 si no se cobró nada).');
      return;
    }

    if (conReserva && !form.codigo.trim()) {
      setError('Ingresá el código de la reserva (el texto del QR).');
      return;
    }

    setGuardando(true);
    try {
      let idLocal: string;
      let personas = form.acompanantes + 1;

      if (conReserva) {
        // El código se verifica contra la firma y la lista de cancelaciones guardadas en el dispositivo
        const validacion = await validarAccesoQR(form.codigo.trim());
        if (validacion.status === 'INVALID_TOKEN') {
          setError(
            'Código inválido: no corresponde a ninguna reserva, fue modificado o está vencido.'
          );
          return;
        }
        if (validacion.status === 'FUERA_DE_FECHA') {
          setError(MENSAJE_QR_FUERA_DE_FECHA);
          return;
        }
        if (validacion.status === 'REVOKED') {
          setError('Reserva cancelada: no se puede registrar el ingreso.');
          return;
        }
        idLocal = await dbService.registrarIngresoManualConReserva(
          form.dni.trim(),
          form.nombre.trim(),
          validacion.payload,
          monto,
          form.formaPago
        );
        // La cantidad de personas la define la reserva
        personas = validacion.payload.cantidad_personas;
      } else {
        idLocal = await dbService.registrarIngresoManual(
          // Sin reserva el DNI solo se guarda si el titular se marcó como socio
          titularForm.esSocio ? form.dni.trim() : '',
          form.nombre.trim(),
          form.acompanantes,
          form.tipo,
          monto,
          form.formaPago,
          // Los socios a los que se les aplicó el descuento: el servidor los revisa al sincronizar
          personasForm
            .map((_, i) => i)
            .filter(aplicaSocio)
            .map(dniDe)
        );
      }

      setRegistrado({ idLocal, personas, monto, formaPago: form.formaPago });
      setForm(FORMULARIO_VACIO);
    } catch (e) {
      const mensaje = e instanceof Error ? e.message : String(e);
      // El mismo QR (jti) o la misma reserva ya registrados en este dispositivo
      if (
        mensaje.startsWith('QR_DUPLICADO') ||
        mensaje.startsWith('RESERVA_YA_INGRESADA')
      ) {
        setError('Esta reserva ya ingresó: el código ya fue registrado.');
      } else {
        setError(`No se pudo registrar el ingreso: ${mensaje}`);
      }
    } finally {
      setGuardando(false);
    }
  };

  if (registrado) {
    return (
      <div className="mx-auto max-w-xl space-y-5 px-4 py-6">
        <section
          aria-labelledby="titulo-ingreso-registrado"
          className="space-y-4 rounded-3xl border-2 border-bosque-600 bg-white p-6 text-center shadow-sm"
        >
          <CheckCircle2
            className="mx-auto h-14 w-14 text-primary"
            aria-hidden="true"
          />
          <h1
            id="titulo-ingreso-registrado"
            ref={tituloConfirmacion}
            tabIndex={-1}
            className="text-2xl font-bold text-bosque-800 focus:outline-none"
          >
            Ingreso registrado
          </h1>
          <dl className="mx-auto max-w-sm space-y-2 rounded-2xl bg-tierra-50 px-4 py-3 text-left text-base">
            <div>
              <dt className="text-sm text-muted-foreground">ID local</dt>
              <dd className="break-all font-mono text-sm font-semibold text-foreground">
                {registrado.idLocal}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Personas</dt>
              <dd className="font-semibold text-foreground">
                {registrado.personas}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Monto cobrado</dt>
              <dd className="font-semibold text-foreground">
                ${registrado.monto.toFixed(2)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Forma de pago</dt>
              <dd className="font-semibold text-foreground">
                {ETIQUETA_FORMA_PAGO[registrado.formaPago]}
              </dd>
            </div>
          </dl>
          <p className="text-base text-muted-foreground">
            {enLinea
              ? 'Se envía al servidor en la próxima sincronización.'
              : 'Se sincronizará cuando regrese Internet.'}
          </p>
          <Button
            onClick={() => navigate('/acceso')}
            className="h-14 w-full text-base font-semibold"
          >
            Aceptar
          </Button>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-5 px-4 py-6">
      <h1 className="text-center text-2xl font-semibold text-foreground">
        Registro manual
      </h1>

      <form
        onSubmit={guardar}
        noValidate
        aria-describedby={error ? 'error-registro-manual' : undefined}
        className="space-y-4 rounded-3xl border border-tierra-200/70 bg-white p-5 shadow-sm"
      >
        {campingLleno && (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 font-semibold text-red-800"
          >
            <Ban className="h-5 w-5 shrink-0" aria-hidden="true" />
            CAMPING LLENO: no se pueden registrar más ingresos.
          </p>
        )}
        {/* Sin reserva el DNI solo se pide si el titular es socio (abajo, con los descuentos) */}
        {conReserva && (
          <div className="space-y-2">
            <Label htmlFor="manual-dni" className="text-base">
              DNI / Pasaporte
            </Label>
            <Input
              id="manual-dni"
              type="text"
              value={form.dni}
              onChange={(e) => cambiar('dni', e.target.value)}
              className="h-12 text-base"
              required
            />
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="manual-nombre" className="text-base">
            Nombre completo
          </Label>
          <Input
            id="manual-nombre"
            type="text"
            value={form.nombre}
            onChange={(e) => cambiar('nombre', e.target.value)}
            className="h-12 text-base"
            required
          />
        </div>
        <div className={conReserva ? 'grid gap-3' : 'grid grid-cols-2 gap-3'}>
          {/* Con reserva, la cantidad de personas viene en el QR */}
          {!conReserva && (
            <div className="space-y-2">
              <Label htmlFor="manual-acompanantes" className="text-base">
                Acompañantes
              </Label>
              <Input
                id="manual-acompanantes"
                type="number"
                min="0"
                value={form.acompanantes}
                onChange={(e) =>
                  cambiar(
                    'acompanantes',
                    Math.max(0, parseInt(e.target.value, 10) || 0)
                  )
                }
                className="h-12 text-base"
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="manual-tipo" className="text-base">
              Tipo de Ingreso
            </Label>
            <select
              id="manual-tipo"
              value={form.tipo}
              onChange={(e) => cambiar('tipo', e.target.value)}
              className="flex h-12 w-full rounded-xl border border-input bg-white px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value={TIPO_ESPONTANEO}>Espontáneo (Sin reserva)</option>
              <option value={TIPO_CON_RESERVA}>Manual con Reserva</option>
            </select>
          </div>
        </div>
        {conReserva && (
          <div className="space-y-2">
            <Label htmlFor="manual-codigo" className="text-base">
              Código de la reserva (QR)
            </Label>
            <Input
              id="manual-codigo"
              type="text"
              value={form.codigo}
              onChange={(e) => cambiar('codigo', e.target.value)}
              aria-describedby="ayuda-codigo-reserva"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="h-12 text-base"
              required
            />
            <p
              id="ayuda-codigo-reserva"
              className="text-sm text-muted-foreground"
            >
              Pegá o escribí el texto del QR que tiene el visitante. Se verifica
              en este dispositivo, aun sin Internet.
            </p>
          </div>
        )}
        {!conReserva && sinTiposDescargados && (
          <p
            role="status"
            className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900"
          >
            Este dispositivo todavía no descargó los tipos de reserva. Conectate
            a Internet una vez para descargarlos; mientras tanto, ingresá el
            monto a mano.
          </p>
        )}
        {usaTipos && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="manual-tipo-reserva" className="text-base">
                Tipo de reserva
              </Label>
              <select
                id="manual-tipo-reserva"
                value={form.tipoReservaId}
                onChange={(e) => elegirTipoReserva(e.target.value)}
                className="flex h-12 w-full rounded-xl border border-input bg-white px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">Elegí un tipo…</option>
                {tipos?.map((tipo) => (
                  <option key={tipo.id} value={tipo.id}>
                    {tipo.nombre} ({describirPrecio(tipo)})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="manual-noches" className="text-base">
                Noches
              </Label>
              <Input
                id="manual-noches"
                type="number"
                inputMode="numeric"
                min={tipoElegido && esPorUnidad(tipoElegido) ? 1 : 0}
                max={MAX_NOCHES}
                value={form.noches}
                onChange={(e) => cambiar('noches', e.target.value)}
                className="h-12 text-base"
              />
            </div>
          </div>
        )}
        {sinDescuentosDescargados && (
          <p
            role="status"
            className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900"
          >
            Este dispositivo todavía no descargó los descuentos: el monto no los
            incluye. Conectate a Internet una vez para descargarlos o corregí el
            monto a mano.
          </p>
        )}
        {pedirPersonas && (
          <fieldset className="space-y-3 rounded-2xl border border-tierra-200/70 px-4 py-3">
            <legend className="px-1 text-base font-medium">Descuentos</legend>
            {pedirSocios && (
              <div className="space-y-2">
                {personasForm.map((persona, indice) => {
                  const quien = etiquetaPersona(indice);
                  const revision = revisiones[indice];
                  const titulo =
                    indice === 0 ? 'Titular' : `Socio acompañante ${indice}`;
                  const esTitular = indice === 0;
                  return (
                    <div
                      key={indice}
                      role="group"
                      aria-label={titulo}
                      className="space-y-2 rounded-xl border border-tierra-200/70 px-3 py-2"
                    >
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        {esTitular ? (
                          <div className="flex items-center gap-2">
                            <input
                              id="manual-socio-0"
                              aria-label="El titular es socio"
                              type="checkbox"
                              checked={persona.esSocio}
                              onChange={(e) =>
                                cambiarPersona(0, {
                                  esSocio: e.target.checked,
                                  aplicarIgual: false,
                                })
                              }
                              className="h-5 w-5"
                            />
                            <Label
                              htmlFor="manual-socio-0"
                              className="text-base"
                            >
                              El titular es socio
                            </Label>
                          </div>
                        ) : (
                          <>
                            <p className="text-sm font-medium text-bosque-800">
                              {titulo}
                            </p>
                            <div className="flex min-w-[10rem] flex-1 items-center gap-2">
                              <Label
                                htmlFor={`manual-socio-dni-${indice}`}
                                className="text-base"
                              >
                                DNI
                              </Label>
                              <Input
                                id={`manual-socio-dni-${indice}`}
                                aria-label={`DNI del ${quien}`}
                                type="text"
                                inputMode="numeric"
                                maxLength={8}
                                value={persona.dni}
                                onChange={(e) =>
                                  cambiarPersona(indice, {
                                    dni: soloDigitos(e.target.value),
                                    aplicarIgual: false,
                                  })
                                }
                                className="h-11 text-base"
                              />
                            </div>
                          </>
                        )}
                        {esTitular && persona.esSocio && (
                          <div className="flex min-w-[10rem] flex-1 items-center gap-2">
                            <Label
                              htmlFor="manual-socio-dni-0"
                              className="text-base"
                            >
                              DNI
                            </Label>
                            <Input
                              id="manual-socio-dni-0"
                              aria-label="DNI del titular"
                              type="text"
                              inputMode="numeric"
                              maxLength={8}
                              value={form.dni}
                              onChange={(e) => {
                                cambiar('dni', soloDigitos(e.target.value));
                                cambiarPersona(0, { aplicarIgual: false });
                              }}
                              className="h-11 text-base"
                            />
                          </div>
                        )}
                        {!esTitular && (
                          <Button
                            type="button"
                            variant="outline"
                            className="h-11"
                            aria-label={`Quitar al ${quien}`}
                            onClick={() => quitarSocio(indice)}
                          >
                            Quitar
                          </Button>
                        )}
                      </div>
                      {revision && (
                        <p className="text-sm">{textoRevision(revision)}</p>
                      )}
                      {revision &&
                        revision.estado !== 'VIGENTE' &&
                        revision.estado !== 'SIN_DNI' && (
                          <div className="flex items-center gap-2">
                            <input
                              id={`manual-socio-igual-${indice}`}
                              type="checkbox"
                              checked={persona.aplicarIgual}
                              onChange={(e) =>
                                cambiarPersona(indice, {
                                  aplicarIgual: e.target.checked,
                                })
                              }
                              className="h-5 w-5"
                            />
                            <Label
                              htmlFor={`manual-socio-igual-${indice}`}
                              className="text-base"
                            >
                              Aplicar el descuento de todas formas
                            </Label>
                          </div>
                        )}
                    </div>
                  );
                })}
                {porPersona &&
                  sociosAcompanantes.length < form.acompanantes && (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11"
                      onClick={agregarSocio}
                    >
                      Agregar socio acompañante
                    </Button>
                  )}
              </div>
            )}
            {pedirEdades && sinSocio > 0 && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  ¿Cuántas personas hay de esta de edad? No cuentes a
                  los socios que ya cargaste. Descuentos no apilables.
                </p>
                {tramosEdad.map((d) => (
                  <div
                    key={d.codigo}
                    className="flex items-center justify-between gap-3"
                  >
                    <Label
                      htmlFor={`manual-tramo-${d.codigo}`}
                      className="text-base"
                    >
                      {`${d.nombre} (${d.edad_min} a ${d.edad_max} años) · ${d.porcentaje} %`}
                    </Label>
                    <Input
                      id={`manual-tramo-${d.codigo}`}
                      type="number"
                      inputMode="numeric"
                      min="0"
                      max={sinSocio}
                      value={form.tramos[d.codigo] ?? ''}
                      placeholder="0"
                      onChange={(e) => cambiarTramo(d.codigo, e.target.value)}
                      className="h-11 w-24 shrink-0 text-base"
                    />
                  </div>
                ))}
              </div>
            )}
            {avisoPadron && (
              <p
                role="status"
                className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
              >
                {avisoPadron}
              </p>
            )}
          </fieldset>
        )}
        <div className="space-y-2">
          <Label htmlFor="manual-monto" className="text-base">
            Monto cobrado ($)
          </Label>
          <MontoInput
            id="manual-monto"
            value={montoMostrado}
            onValueChange={(visual) =>
              setForm((actual) => ({
                ...actual,
                monto: visual,
                montoEditado: true,
              }))
            }
            aria-describedby={
              montoCalculado !== null ? 'ayuda-monto' : undefined
            }
            placeholder="0,00"
            className="h-12 text-base"
            required
          />
          {montoCalculado !== null && (
            <p id="ayuda-monto" className="text-sm text-muted-foreground">
              Monto calculado según el tipo, las personas y las noches. Podés
              cambiarlo si hace falta.
              {conDescuentos && conDescuentos.personasConDescuento > 0 && (
                <>
                  {' '}
                  {porUnidad
                    ? 'Incluye el descuento de socio'
                    : `Incluye descuento en ${conDescuentos.personasConDescuento} ${
                        conDescuentos.personasConDescuento === 1
                          ? 'persona'
                          : 'personas'
                      }`}{' '}
                  (−{formatearMonto(conDescuentos.descuento)}).
                </>
              )}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="manual-forma-pago" className="text-base">
            Forma de pago
          </Label>
          <select
            id="manual-forma-pago"
            value={form.formaPago}
            onChange={(e) =>
              cambiar('formaPago', normalizarFormaPago(e.target.value))
            }
            className="flex h-12 w-full rounded-xl border border-input bg-white px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {(Object.keys(ETIQUETA_FORMA_PAGO) as FormaPago[]).map((forma) => (
              <option key={forma} value={forma}>
                {ETIQUETA_FORMA_PAGO[forma]}
              </option>
            ))}
          </select>
        </div>

        {error && (
          <p
            id="error-registro-manual"
            role="alert"
            className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-red-800"
          >
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0"
              aria-hidden="true"
            />
            {error}
          </p>
        )}

        <div className="flex gap-3 pt-2">
          <Button
            type="submit"
            disabled={campingLleno || guardando}
            className="h-14 flex-1 text-base font-semibold"
          >
            {guardando ? 'Guardando…' : 'Guardar Ingreso'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => navigate('/acceso')}
            className="h-14 px-6 text-base"
          >
            Cancelar
          </Button>
        </div>
      </form>
    </div>
  );
}
