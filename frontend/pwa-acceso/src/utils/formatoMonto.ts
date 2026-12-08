/**
 * Formato de montos en pesos argentinos (es-AR) para los campos de la PWA (28.5).
 *
 * El texto que ve el guardia ("100.000,50") y el número que se guarda (100000.5) viven
 * separados: acá solo se convierte de uno a otro. El texto es lo que escribe el usuario;
 * el número se calcula cuando hace falta y nunca se vuelve a convertir en texto.
 */

/** El monto se guarda como NUMERIC(10, 2) en el servidor: 8 enteros y 2 decimales. */
export const MAX_DIGITOS_ENTEROS = 8;
export const MAX_DECIMALES = 2;

const SEPARADOR_DECIMAL = ',';
const SEPARADOR_MILES = '.';

const esDigito = (caracter: string) => caracter >= '0' && caracter <= '9';

/** Un carácter "cuenta" para el cursor si es parte del número: un dígito o la coma. */
const esSignificativo = (caracter: string) =>
  esDigito(caracter) || caracter === SEPARADOR_DECIMAL;

/**
 * Deja el texto como se muestra: puntos de miles en la parte entera, coma decimal y
 * hasta 2 decimales. Ignora todo lo que no sea un dígito o la primera coma.
 *
 * Respeta lo que el usuario todavía está escribiendo: "12500," queda "12.500," y
 * "12500,0" queda "12.500,0" (no se redondea ni se pierde el cero).
 * El punto que se escriba se ignora: en es-AR el punto es el separador de miles y lo
 * pone esta función.
 */
export function formatearMontoVisual(raw: string): string {
  const posicionComa = raw.indexOf(SEPARADOR_DECIMAL);
  const hayComa = posicionComa !== -1;

  const soloDigitos = (texto: string) => [...texto].filter(esDigito).join('');

  // Sin ceros de más a la izquierda ("007" → "7"), pero "0" se conserva
  const entera = soloDigitos(hayComa ? raw.slice(0, posicionComa) : raw)
    .replace(/^0+(?=\d)/, '')
    .slice(0, MAX_DIGITOS_ENTEROS);
  // Todo lo que sigue a la primera coma: si hay otra coma, sus dígitos se juntan sin ella
  const decimales = hayComa
    ? soloDigitos(raw.slice(posicionComa + 1)).slice(0, MAX_DECIMALES)
    : '';

  const enteraConMiles = entera.replace(
    /\B(?=(\d{3})+(?!\d))/g,
    SEPARADOR_MILES
  );

  if (!hayComa) return enteraConMiles;
  // Una coma sin nada antes se muestra como "0,"
  return `${enteraConMiles || '0'}${SEPARADOR_DECIMAL}${decimales}`;
}

/**
 * Pasa el texto visual al número que se guarda: "100.000,50" → 100000.5.
 * Devuelve null si no hay ningún dígito (campo vacío o solo una coma).
 */
export function parsearMontoNumerico(visual: string): number | null {
  if (!/\d/.test(visual)) return null;
  const numero = Number(
    visual.split(SEPARADOR_MILES).join('').replace(SEPARADOR_DECIMAL, '.')
  );
  return Number.isFinite(numero) ? numero : null;
}

/**
 * Muestra un monto que ya es un número (por ejemplo el que se calcula solo) con el mismo
 * formato del campo: 3500.5 → "3.500,5". Es la única conversión de número a texto y es
 * solo para mostrar: lo que se guarda sigue saliendo de parsearMontoNumerico.
 */
export function numeroAMontoVisual(numero: number): string {
  if (!Number.isFinite(numero) || numero < 0) return '';
  // Sin los restos de coma flotante (0.1 + 0.2) y con a lo sumo 2 decimales
  const redondeado = Math.round(numero * 100) / 100;
  return formatearMontoVisual(
    String(redondeado).replace('.', SEPARADOR_DECIMAL)
  );
}

/**
 * Dónde queda el cursor después de re-formatear.
 *
 * Los puntos de miles aparecen y desaparecen al editar, así que la posición en el texto
 * cambia aunque el usuario no se haya movido. Lo que no cambia es cuántos dígitos (y la
 * coma) quedaron a la izquierda del cursor: se cuentan en el texto recién escrito y se
 * busca el mismo lugar en el texto formateado.
 *
 * @param textoEscrito  lo que había en el campo justo después de la edición (sin formatear)
 * @param posicionEscrita  posición del cursor en ese texto (selectionStart)
 * @param textoFormateado  resultado de formatearMontoVisual(textoEscrito)
 */
export function calcularNuevaPosicionCursor(
  textoEscrito: string,
  posicionEscrita: number,
  textoFormateado: string
): number {
  // Se formatea solo lo que quedó a la izquierda para respetar las mismas reglas
  // (ceros iniciales, segunda coma, decimales de más) al contar
  const aLaIzquierda = formatearMontoVisual(
    textoEscrito.slice(0, Math.max(0, posicionEscrita))
  );
  const significativos = [...aLaIzquierda].filter(esSignificativo).length;

  let contados = 0;
  let posicion = 0;
  while (contados < significativos && posicion < textoFormateado.length) {
    if (esSignificativo(textoFormateado[posicion])) contados++;
    posicion++;
  }
  return posicion;
}

/**
 * Borrar un punto de miles con Backspace o Supr no tiene efecto visible: el punto vuelve a
 * aparecer y el cursor quedaba trabado. Si lo que se borró fue un punto, se borra en su
 * lugar el dígito de al lado (a la izquierda con Backspace, a la derecha con Supr).
 *
 * @returns el texto y la posición ya corregidos, o null si no hay nada que corregir
 */
export function corregirBorradoDePunto(
  textoAnterior: string,
  textoEscrito: string,
  posicionEscrita: number,
  tipoDeEntrada: string | undefined
): { texto: string; posicion: number } | null {
  if (textoEscrito.length !== textoAnterior.length - 1) return null;

  if (
    tipoDeEntrada === 'deleteContentBackward' &&
    textoAnterior[posicionEscrita] === SEPARADOR_MILES &&
    posicionEscrita > 0
  ) {
    return {
      texto:
        textoEscrito.slice(0, posicionEscrita - 1) +
        textoEscrito.slice(posicionEscrita),
      posicion: posicionEscrita - 1,
    };
  }
  if (
    tipoDeEntrada === 'deleteContentForward' &&
    textoAnterior[posicionEscrita] === SEPARADOR_MILES &&
    posicionEscrita < textoEscrito.length
  ) {
    return {
      texto:
        textoEscrito.slice(0, posicionEscrita) +
        textoEscrito.slice(posicionEscrita + 1),
      posicion: posicionEscrita,
    };
  }
  return null;
}
