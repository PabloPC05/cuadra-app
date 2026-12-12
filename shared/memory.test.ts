// Purchase memory helpers: normalising receipt lines and merchant names.
// Run with: node --disable-warning=ExperimentalWarning --test shared/memory.test.ts

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { merchantKey, normalizeItem } from './domain.ts';

/** Shorthand for the expected value of a line without any quantity. */
function plain(key: string): { key: string; qty: null; unit: null } {
  return { key, qty: null, unit: null };
}

/** Shorthand for the expected value of a line with a quantity. */
function withQty(key: string, qty: number, unit: string): {
  key: string;
  qty: number;
  unit: string;
} {
  return { key, qty, unit };
}

describe('normalizeItem', () => {
  it('reads a quantity written after the name', () => {
    assert.deepEqual(normalizeItem('POLLO 2KG'), withQty('pollo', 2, 'kg'));
    assert.deepEqual(normalizeItem('Queso 500g'), withQty('queso', 0.5, 'kg'));
    assert.deepEqual(normalizeItem('Leche 1L'), withQty('leche', 1, 'l'));
    assert.deepEqual(normalizeItem('Coca-Cola 33cl'), withQty('coca-cola', 0.33, 'l'));
    assert.deepEqual(normalizeItem('Pechuga pollo 1,5 kg'), withQty('pechuga pollo', 1.5, 'kg'));
  });

  it('reads a quantity written before the name', () => {
    assert.deepEqual(normalizeItem('2 kg pollo'), withQty('pollo', 2, 'kg'));
    assert.deepEqual(normalizeItem('500 g queso'), withQty('queso', 0.5, 'kg'));
    assert.deepEqual(normalizeItem('2 kg de pollo'), withQty('pollo', 2, 'kg'));
    assert.deepEqual(normalizeItem('1 litro de leche'), withQty('leche', 1, 'l'));
    assert.deepEqual(normalizeItem('2 kilos de patatas'), withQty('patatas', 2, 'kg'));
    assert.deepEqual(normalizeItem('3 unidades de pan'), withQty('pan', 3, 'ud'));
  });

  it('reads a multiplier ("x6", "6 x") as units', () => {
    assert.deepEqual(normalizeItem('Cerveza x6'), withQty('cerveza', 6, 'ud'));
    assert.deepEqual(normalizeItem('6 x cerveza'), withQty('cerveza', 6, 'ud'));
    assert.deepEqual(normalizeItem('Cerveza x 6'), withQty('cerveza', 6, 'ud'));
    assert.deepEqual(normalizeItem('4x cerveza'), withQty('cerveza', 4, 'ud'));
    assert.deepEqual(normalizeItem('12 uds huevos'), withQty('huevos', 12, 'ud'));
    assert.deepEqual(normalizeItem('Huevos 12 ud'), withQty('huevos', 12, 'ud'));
  });

  it('keeps the JSDoc examples intact', () => {
    assert.deepEqual(normalizeItem('Pechuga de POLLO 2kg'), withQty('pechuga de pollo', 2, 'kg'));
    assert.deepEqual(
      normalizeItem('500 g queso'),
      withQty('queso', 0.5, 'kg'),
    );
    assert.deepEqual(normalizeItem('Cerveza x6'), withQty('cerveza', 6, 'ud'));
  });

  it('ignores case, accents and repeated spaces', () => {
    assert.deepEqual(normalizeItem('  pOLLO   2   Kg  '), withQty('pollo', 2, 'kg'));
    assert.deepEqual(normalizeItem('Jamón ibérico'), plain('jamon iberico'));
    assert.deepEqual(normalizeItem('JAMÓN IBÉRICO 200 GR'), withQty('jamon iberico', 0.2, 'kg'));
    assert.deepEqual(normalizeItem('Café molido 250 g'), withQty('cafe molido', 0.25, 'kg'));
    assert.deepEqual(
      normalizeItem('Aceite de OLIVA 750 ml'),
      withQty('aceite de oliva', 0.75, 'l'),
    );
    assert.deepEqual(normalizeItem('Pechuga de POLLO'), plain('pechuga de pollo'));
  });

  it('leaves lines without a unit alone', () => {
    assert.deepEqual(normalizeItem('Pan'), plain('pan'));
    assert.deepEqual(normalizeItem('Pan de barra'), plain('pan de barra'));
    assert.deepEqual(normalizeItem('Spar 24'), plain('spar 24'));
    assert.deepEqual(normalizeItem('  '), plain(''));
    assert.deepEqual(normalizeItem(''), plain(''));
    assert.deepEqual(normalizeItem('x6 cerveza'), plain('x6 cerveza'));
  });

  it('normalises grams, millilitres and centilitres', () => {
    assert.deepEqual(normalizeItem('Arroz 1.5kg'), withQty('arroz', 1.5, 'kg'));
    assert.deepEqual(normalizeItem('Yogur 125 gr'), withQty('yogur', 0.125, 'kg'));
    assert.deepEqual(normalizeItem('Zumo 25 cl'), withQty('zumo', 0.25, 'l'));
    assert.deepEqual(normalizeItem('Refresco 1,5 l'), withQty('refresco', 1.5, 'l'));
    assert.deepEqual(normalizeItem('Tónica 20 dl'), withQty('tonica', 2, 'l'));
  });

  it('never returns a zero or negative quantity', () => {
    assert.deepEqual(normalizeItem('Queso 0 g'), plain('queso 0 g'));
    assert.deepEqual(normalizeItem('0 kg pollo'), plain('0 kg pollo'));
  });

  it('strips stray punctuation around the key', () => {
    assert.deepEqual(normalizeItem('  POLLO 2KG  '), withQty('pollo', 2, 'kg'));
    assert.deepEqual(normalizeItem('Cerveza x6.'), withQty('cerveza', 6, 'ud'));
    assert.deepEqual(normalizeItem('Pan,'), plain('pan'));
  });
});

describe('merchantKey', () => {
  it('upper-cases the NIF and removes its separators', () => {
    assert.equal(merchantKey('B12345678'), 'B12345678');
    assert.equal(merchantKey(' b12345678 '), 'B12345678');
    assert.equal(merchantKey('B-12345678'), 'B12345678');
    assert.equal(merchantKey('12345678Z'), '12345678Z');
    assert.equal(merchantKey('X1234567L'), 'X1234567L');
    assert.equal(merchantKey('ESB12345678'), 'ESB12345678');
  });

  it('folds names like an item key', () => {
    assert.equal(merchantKey('Mercadona'), 'mercadona');
    assert.equal(merchantKey('MERCADONA'), 'mercadona');
    assert.equal(merchantKey('  Mercadona  '), 'mercadona');
    assert.equal(merchantKey('Coca-Cola'), 'coca-cola');
    assert.equal(merchantKey('Frutería Paco'), 'fruteria paco');
    assert.equal(merchantKey(''), '');
    assert.equal(merchantKey('   '), '');
  });

  it('does not mistake a name for a NIF', () => {
    assert.equal(merchantKey('Lidl'), 'lidl');
    assert.equal(merchantKey('Alcampo 24h'), 'alcampo 24h');
  });
});
