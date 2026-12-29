import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8 } from 'fflate';
import { legacySeries, parseBulkSeries, pickSeriesPerCurrency } from './bis.js';
import { rowsFromPage } from './coinmetrics.js';
import { toUsdSeries } from './ecb.js';
import { acceptReference, checkContributors, ingest, planSeries } from './frankfurter.js';
import { metalSeries } from './imf.js';
import { readSeries, writeSeries } from './lib.js';
import { extractPinkSheetUrl, parseMonthlySheet } from './worldbank.js';

test('BIS: only monthly averages, without the empty periods, and the euro uses the euro-area aggregate', () => {
  const series = parseBulkSeries([
    'FREQ,REF_AREA,CURRENCY,COLLECTION,TITLE,1998-12,1998-12-31,1998-Q4,1999-01',
    'M,DE,EUR,E,End of period,9,,,9',
    'M,DE,EUR,A,"Germany, euro",0.85,,,0.86',
    'M,XM,EUR,A,Euro area,,,,0.86',
    'D,XM,EUR,A,Euro area,,0.87,,',
    'M,AR,ARS,A,Argentina,NaN,,,NaN',
  ].join('\n'), 'M');

  assert.equal(pickSeriesPerCurrency(series).get('EUR').area, 'XM');
  assert.equal(series.some((item) => item.currency === 'ARS'), false);
  assert.deepEqual(
    legacySeries(series, { code: 'DEM', area: 'DE', rate: 2, adopted: '1999-01-01' }),
    [{ date: '1998-12-01', value: 1.7 }],
  );
});

test('ECB rates per euro become rates per US dollar', () => {
  const series = toUsdSeries([
    { CURRENCY: 'USD', TIME_PERIOD: '2026-12-18', OBS_VALUE: '1.25' },
    { CURRENCY: 'IDR', TIME_PERIOD: '2026-12-18', OBS_VALUE: '20000' },
  ]);

  assert.deepEqual(series.get('IDR'), [{ date: '2026-12-18', value: 16000 }]);
  assert.deepEqual(series.get('EUR'), [{ date: '2026-12-18', value: 0.8 }]);
});

test('Frankfurter filters boundary closes, unrelated instruments and mixed Syrian units', () => {
  const data = new Map();
  const codes = new Set(['SYP', 'XAU', 'ANG']);
  const csv = [
    'date,base,quote,rate',
    '2025-12-31,USD,XAU,0.00025',
    '2026-01-06,USD,SYP,6198',
    '2026-01-07,USD,SYP,114.64',
    '2026-01-08,USD,SYP,11059',
    '2026-01-08,USD,BTC,1',
    '2026-01-08,USD,ANG,1.79',
    '2026-01-09,USD,XAU,0.00024',
  ].join('\n');

  ingest(csv, data, '2026-01-01', '2026-01-08', codes);
  assert.deepEqual(data, new Map([['SYP', new Map([['2026-01-07', 114.64]])]]));
  assert.throws(() => ingest(csv.replace('114.64', 'NaN'), data, '2026-01-01', '2026-01-08', codes), /Malformed/);
  assert.throws(() => ingest(csv.replace('114.64', '114.65'), data, '2026-01-01', '2026-01-08', codes), /Conflicting/);
});

test('Frankfurter is not used where it is wrong or far from BIS', () => {
  assert.equal(acceptReference('STD', '2009-03-31', 1), false);
  assert.equal(acceptReference('STD', '2009-04-01', 1), true);
  assert.equal(acceptReference('SSP', '2021-10-31', 1), false);
  assert.equal(acceptReference('SSP', '2021-11-01', 1), true);
  assert.equal(acceptReference('SLL', '2015-03-03', 7029), false);
  assert.equal(acceptReference('SLL', '2015-03-04', 4388), true);
});

test('one failing Frankfurter currency keeps its last file and does not stop the others', () => {
  const today = '2026-12-29';
  const peers = Array.from({ length: 60 }, (_, index) => `P${index}`);
  const series = new Map([...peers, 'MNT'].map((code) => [code, new Map([[today, 1]])]));
  const snapshot = [...series.keys()].map((quote) => ({ quote, providers: [{ date: today, rate: quote === 'MNT' ? 3590 : 1 }] }));
  const existing = new Map([['P0', [{ date: '2026-12-28', value: 1 }]], ['MNT', []], ['AFN', [{ date: '2026-12-01', value: 70 }]]]);
  const { files, failed } = planSeries(series, existing, snapshot, today);

  assert.deepEqual([...files.keys()], ['P0']);
  assert.equal(files.get('P0').length, 2);
  assert.ok(failed.includes('MNT diverges from institutional references on matching dates'));
  assert.ok(failed.includes('Missing or stale Frankfurter series for AFN'));
  assert.throws(() => checkContributors([], series, today), /Too few/);
});

test('IMF keeps the USD prices of gold and silver', () => {
  const series = metalSeries([
    { INDICATOR: 'PGOLD', DATA_TRANSFORMATION: 'USD', TIME_PERIOD: '1992-M01', OBS_VALUE: '400' },
    { INDICATOR: 'PGOLD', DATA_TRANSFORMATION: 'INDEX', TIME_PERIOD: '1992-M01', OBS_VALUE: '100' },
    { INDICATOR: 'PSILVER', DATA_TRANSFORMATION: 'USD', TIME_PERIOD: '1992-M02', OBS_VALUE: '4' },
  ]);

  assert.deepEqual(series.get('XAU'), [{ date: '1992-01-01', value: 0.0025 }]);
  assert.deepEqual(series.get('XAG'), [{ date: '1992-02-01', value: 0.25 }]);
});

test('Coin Metrics prices become units per US dollar, without the empty days', () => {
  assert.deepEqual(rowsFromPage({ data: [
    { asset: 'btc', time: '2026-12-01T00:00:00.000000000Z', PriceUSD: '50000' },
    { asset: 'eth', time: '2026-12-01T00:00:00.000000000Z' },
  ] }), [{ code: 'BTC', date: '2026-12-01', value: 0.00002 }]);
});

test('an empty answer throws instead of replacing the data', () => {
  assert.throws(() => toUsdSeries([]), /no USD rates/);
  assert.throws(() => metalSeries([]), /lacks gold or silver/);
  assert.throws(() => rowsFromPage({ data: [] }), /no prices/);
});

test('extractPinkSheetUrl finds and decodes the xlsx URL or throws when absent', () => {
  const html = '<a href="https://thedocs.worldbank.org/en/doc/abc/related/CMO-Historical-Data-Monthly.xlsx?foo=1&amp;bar=2">Download</a>';
  assert.equal(
    extractPinkSheetUrl(html),
    'https://thedocs.worldbank.org/en/doc/abc/related/CMO-Historical-Data-Monthly.xlsx?foo=1&bar=2',
  );
  assert.throws(() => extractPinkSheetUrl('<html>no link here</html>'), /CMO-Historical-Data-Monthly\.xlsx/);
});

function buildPinkSheetEntries({ goldUnit = '($/troy oz)', silverUnit = '($/troy oz)' } = {}) {
  const workbook = '<workbook><sheets><sheet name="Monthly Prices" sheetId="1" r:id="rId2"/></sheets></workbook>';
  const rels = '<Relationships><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>';
  const sharedStrings = '<sst><si><t>Gold</t></si><si><t>Silver</t></si><si><t>' + goldUnit + '</t></si><si><t>' + silverUnit + '</t></si><si><t>1960M01</t></si><si><t>1960M02</t></si><si><t>…</t></si></sst>';
  const sheet = [
    '<worksheet><sheetData>',
    '<row r="5"><c r="A5" s="1"/><c r="B5" t="s"><v>0</v></c><c r="C5" t="s"><v>1</v></c></row>',
    '<row r="6"><c r="B6" t="s"><v>2</v></c><c r="C6" t="s"><v>3</v></c></row>',
    '<row r="7"><c r="A7" t="s"><v>4</v></c><c r="B7"><v>40</v></c><c r="C7"><v>1</v></c></row>',
    '<row r="8"><c r="A8" t="s"><v>5</v></c><c r="B8" t="s"><v>6</v></c><c r="C8"><v>2</v></c></row>',
    '</sheetData></worksheet>',
  ].join('');

  return {
    'xl/workbook.xml': strToU8(workbook),
    'xl/_rels/workbook.xml.rels': strToU8(rels),
    'xl/sharedStrings.xml': strToU8(sharedStrings),
    'xl/worksheets/sheet2.xml': strToU8(sheet),
  };
}

test('parseMonthlySheet extracts Gold and Silver rates and validates units', () => {
  const series = parseMonthlySheet(buildPinkSheetEntries());

  assert.deepEqual(series.get('XAU'), [{ date: '1960-01-01', value: 0.025 }]);
  assert.deepEqual(series.get('XAG'), [
    { date: '1960-01-01', value: 1 },
    { date: '1960-02-01', value: 0.5 },
  ]);

  assert.throws(
    () => parseMonthlySheet(buildPinkSheetEntries({ goldUnit: '($/mt)' })),
    /Unexpected Pink Sheet units/,
  );
});

test('an answer that lost much of the history does not replace the stored file', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'fx-series-'));
  const path = join(folder, 'AAA.csv');
  const rows = Array.from({ length: 40 }, (_, index) => ({ date: `20${String(index + 10)}-01-01`, value: 1 }));

  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeSeries(path, rows);
  await assert.rejects(writeSeries(path, rows.slice(0, 30)), /the stored file stays/);
  assert.equal((await readSeries(path)).length, 40);
  await writeSeries(path, rows.slice(0, 39));
  assert.equal((await readSeries(path)).length, 39);
});
