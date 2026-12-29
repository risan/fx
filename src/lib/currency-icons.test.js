import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadCurrencies } from './data.js';
import { currencyIcon } from './currency-icons.js';

test('every listed currency has a local SVG with an explicit identity', () => {
  for (const currency of loadCurrencies()) {
    const icon = currencyIcon(currency.code);

    assert.notEqual(icon, '/icons/currencies/currency.svg', currency.code);
    assert.ok(icon.startsWith('/icons/currencies/'), currency.code);
    assert.ok(existsSync(`public${icon}`), `${currency.code}: ${icon}`);
    assert.match(readFileSync(`public${icon}`, 'utf8'), /<svg\b/, currency.code);
  }
});

test('shared, retired, metal and crypto currencies have their own picture', () => {
  const pictures = {
    EUR: 'flags/EU',
    XAF: 'central-african',
    DEM: 'flags/DE',
    XAU: 'gold',
    BTC: 'bitcoin',
    ETH: 'ethereum',
    XDR: 'basket',
  };

  for (const [code, picture] of Object.entries(pictures)) {
    assert.equal(currencyIcon(code), `/icons/currencies/${picture}.svg`);
  }
});

test('unknown codes use a local fallback without accepting file paths or object properties', () => {
  for (const code of ['UNKNOWN', '../flags/US', 'constructor', '__proto__', '', null, undefined]) {
    assert.equal(currencyIcon(code), '/icons/currencies/currency.svg');
  }

  assert.ok(existsSync(`public${currencyIcon('UNKNOWN')}`));
});
