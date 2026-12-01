import { describe, expect, it } from 'vitest';
import {
  armarPadron,
  esSocioPadronValido,
  padronPuedeEstarDesactualizado,
  verificarSocio,
} from './padronSocios';

// 15:00 UTC son las 12:00 en Buenos Aires
const HOY = new Date('2026-11-28T15:00:00Z');

const padron = armarPadron(
  [
    { dni: '30111222', membresia_vence: '2026-12-31' },
    { dni: '30111223', membresia_vence: '2026-11-28' }, // vence hoy: todavía vale
    { dni: '30111224', membresia_vence: '2026-11-27' }, // venció ayer
    { dni: '30111225', membresia_vence: null }, // nunca se le cargó el vencimiento
  ],
  HOY
);

describe('padrón de socios guardado en el dispositivo (29.5)', () => {
  it('un socio con la cuota al día es vigente', () => {
    expect(verificarSocio(padron, '30111222', HOY)).toEqual({
      estado: 'VIGENTE',
      vence: '2026-12-31',
    });
  });

  it('el día del vencimiento todavía es válido, igual que en el servidor', () => {
    expect(verificarSocio(padron, '30111223', HOY).estado).toBe('VIGENTE');
  });

  it('un día después del vencimiento la cuota está vencida', () => {
    expect(verificarSocio(padron, '30111224', HOY)).toEqual({
      estado: 'VENCIDA',
      vence: '2026-11-27',
    });
  });

  it('un socio sin vencimiento cargado figura como cuota vencida, no como ausente', () => {
    expect(verificarSocio(padron, '30111225', HOY)).toEqual({
      estado: 'VENCIDA',
      vence: null,
    });
  });

  it('un DNI que no está en el padrón no figura', () => {
    expect(verificarSocio(padron, '99999999', HOY)).toEqual({
      estado: 'NO_FIGURA',
    });
  });

  it('sin padrón descargado no se puede verificar', () => {
    expect(verificarSocio(null, '30111222', HOY)).toEqual({
      estado: 'SIN_PADRON',
    });
  });

  it('el vencimiento se juzga el día que se usa el padrón, no el día que se descargó', () => {
    const tresDiasDespues = new Date('2026-12-01T15:00:00Z');
    expect(verificarSocio(padron, '30111223', tresDiasDespues).estado).toBe(
      'VENCIDA'
    );
  });

  it('cuenta el día de Buenos Aires: a las 22:00 de allá todavía es el mismo día', () => {
    // 01:00 UTC del 29 son las 22:00 del 28 en Buenos Aires
    expect(
      verificarSocio(padron, '30111223', new Date('2026-11-29T01:00:00Z'))
        .estado
    ).toBe('VIGENTE');
  });

  it('ignora espacios alrededor del DNI', () => {
    expect(verificarSocio(padron, ' 30111222 ', HOY).estado).toBe('VIGENTE');
  });

  it('avisa que puede estar desactualizado sin conexión', () => {
    expect(padronPuedeEstarDesactualizado(padron, false, HOY)).toBe(true);
  });

  it('con conexión solo avisa si el padrón tiene más de un día', () => {
    expect(padronPuedeEstarDesactualizado(padron, true, HOY)).toBe(false);
    const dosDiasDespues = new Date('2026-11-30T15:00:00Z');
    expect(padronPuedeEstarDesactualizado(padron, true, dosDiasDespues)).toBe(
      true
    );
  });

  it.each([
    ['sin dni', { membresia_vence: '2026-12-31' }],
    ['dni vacío', { dni: '', membresia_vence: '2026-12-31' }],
    ['vencimiento que no es fecha', { dni: '1', membresia_vence: 'mañana' }],
    ['no es un objeto', 'texto'],
  ])('rechaza una fila inválida (%s)', (_motivo, fila) => {
    expect(esSocioPadronValido(fila)).toBe(false);
  });

  it('acepta una fila válida', () => {
    expect(
      esSocioPadronValido({ dni: '30111222', membresia_vence: '2026-12-31' })
    ).toBe(true);
  });
});
