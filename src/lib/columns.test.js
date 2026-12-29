import assert from 'node:assert/strict';
import { test } from 'node:test';
import { columnsForWidth, currenciesToCsv, latestQuote, parseColumns } from './columns.js';

const usd = {
  code: 'USD',
  name: 'US Dollar',
  kind: 'fiat',
  official: true,
  latest: { value: 1, date: '2026-12-22' },
  start: '1957-01-01',
  end: '2026-12-22',
  change: 0,
};
const xau = {
  code: 'XAU',
  name: 'Gold, "ounce"',
  kind: 'metal',
  official: false,
  latest: { value: 0.0005, date: '2026-12-21' },
  start: null,
  end: null,
};
const eur = { ...usd, code: 'EUR', latest: { value: 0.5, date: '2026-12-22' } };

test('columns follow the width, and a phone with cards keeps them all', () => {
  assert.deepEqual(columnsForWidth(1440), ['trend', 'change', 'date', 'kind', 'start']);
  assert.deepEqual(columnsForWidth(1000), ['trend', 'change', 'date']);
  assert.deepEqual(columnsForWidth(768), ['trend', 'change']);
  assert.deepEqual(columnsForWidth(390), ['trend', 'change', 'date', 'kind', 'start']);
});

test('saved columns keep the order of the table, and a broken value counts as no choice', () => {
  assert.deepEqual(parseColumns('["kind","trend","gone"]'), ['trend', 'kind']);
  assert.deepEqual(parseColumns('[]'), []);

  for (const text of [null, '', '{', '"kind"', '{"kind":true}']) {
    assert.equal(parseColumns(text), null);
  }
});

test('the file has the rates in the chosen base, marks calculated ones and has only the chosen columns', () => {
  assert.equal(
    currenciesToCsv([usd, xau], eur, ['trend', 'change', 'date']),
    [
      'code,name,base,rate,official,change_1y,date',
      'USD,US Dollar,EUR,2,true,0,2026-12-22',
      'XAU,"Gold, ""ounce""",EUR,0.001,false,,2026-12-21',
      '',
    ].join('\n'),
  );
  assert.equal(
    currenciesToCsv([xau], usd, ['kind', 'start']),
    'code,name,base,rate,official,kind,start,end\nXAU,"Gold, ""ounce""",USD,0.0005,false,metal,,\n',
  );
  // A calculated base makes every rate a calculated one.
  assert.match(currenciesToCsv([usd], xau, []), /^USD,US Dollar,XAU,2000,false$/m);
});

test('a retired currency has a rate only in the dollar and in a currency that stopped on the same day', () => {
  const dem = {
    code: 'DEM',
    name: 'German Mark',
    kind: 'retired',
    official: true,
    latest: { value: 1.6, date: '1998-12-31' },
  };
  const nlg = { ...dem, code: 'NLG', latest: { value: 2, date: '1998-12-31' } };
  const hrk = { ...dem, code: 'HRK', latest: { value: 7, date: '2022-12-30' } };

  assert.deepEqual(latestQuote(dem, usd), { rate: 1.6, date: '1998-12-31' });
  assert.deepEqual(latestQuote(usd, dem), { rate: 1 / 1.6, date: '1998-12-31' });
  assert.equal(latestQuote(nlg, dem).rate, 1.25);
  assert.equal(latestQuote(dem, eur).rate, undefined);
  assert.equal(latestQuote(eur, dem).rate, undefined);
  assert.equal(latestQuote(hrk, dem).rate, undefined);
  assert.match(currenciesToCsv([dem], eur, []), /^DEM,German Mark,EUR,,true$/m);
  assert.match(currenciesToCsv([usd], dem, ['date']), /^USD,US Dollar,DEM,0.625,true,1998-12-31$/m);
});
