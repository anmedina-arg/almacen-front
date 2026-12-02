import { describe, expect, it } from 'vitest';
import { getBuyerDisplay } from './buyerDisplay';

describe('getBuyerDisplay (#198)', () => {
  it('con nombre y email muestra los dos', () => {
    expect(getBuyerDisplay({ buyer_name: 'Juan Pérez', buyer_email: 'juan@example.com' })).toEqual({
      name: 'Juan Pérez',
      email: 'juan@example.com',
    });
  });

  it('una Cuenta sin nombre muestra solo el email', () => {
    expect(getBuyerDisplay({ buyer_name: null, buyer_email: 'juan@example.com' })).toEqual({
      name: null,
      email: 'juan@example.com',
    });
  });

  it('un nombre en blanco cuenta como sin nombre', () => {
    expect(getBuyerDisplay({ buyer_name: '   ', buyer_email: 'juan@example.com' })).toEqual({
      name: null,
      email: 'juan@example.com',
    });
  });

  it('un pedido anónimo no tiene comprador', () => {
    expect(getBuyerDisplay({ buyer_name: null, buyer_email: null })).toBeNull();
  });

  it('sin los campos (la Store no tiene clientes) tampoco hay comprador que mostrar', () => {
    expect(getBuyerDisplay({})).toBeNull();
  });
});
