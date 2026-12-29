// BIS exchange rates against USD (dataflow WS_XRU): daily for about 60 currencies and monthly averages for about 150,
// some reaching back to 1791. BIS revises history, so every run downloads all of it. The bulk file has the same values
// as the SDMX API, which answered 503 for days in December 2026.
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { fetchBuffer, roundRate, sourceDir, splitCsvLine, writeSeries } from './lib.js';

const BULK_URL = 'https://data.bis.org/static/bulk/WS_XRU_csv_col.zip';
const PERIOD = { D: /^\d{4}-\d{2}-\d{2}$/, M: /^\d{4}-\d{2}$/ };

// BIS reports euro-area members in euros for their whole history, converting the old national currency at the
// irrevocable rate fixed by the EU Council. Multiplying back by that rate restores the legacy currency until the
// country adopted the euro.
export const EURO_LEGACY = [
  { code: 'ATS', area: 'AT', rate: 13.7603, adopted: '1999-01-01' },
  { code: 'BEF', area: 'BE', rate: 40.3399, adopted: '1999-01-01' },
  { code: 'DEM', area: 'DE', rate: 1.95583, adopted: '1999-01-01' },
  { code: 'ESP', area: 'ES', rate: 166.386, adopted: '1999-01-01' },
  { code: 'FIM', area: 'FI', rate: 5.94573, adopted: '1999-01-01' },
  { code: 'FRF', area: 'FR', rate: 6.55957, adopted: '1999-01-01' },
  { code: 'IEP', area: 'IE', rate: 0.787564, adopted: '1999-01-01' },
  { code: 'ITL', area: 'IT', rate: 1936.27, adopted: '1999-01-01' },
  { code: 'LUF', area: 'LU', rate: 40.3399, adopted: '1999-01-01' },
  { code: 'NLG', area: 'NL', rate: 2.20371, adopted: '1999-01-01' },
  { code: 'PTE', area: 'PT', rate: 200.482, adopted: '1999-01-01' },
  { code: 'GRD', area: 'GR', rate: 340.75, adopted: '2001-01-01' },
  { code: 'SIT', area: 'SI', rate: 239.64, adopted: '2007-01-01' },
  { code: 'CYP', area: 'CY', rate: 0.585274, adopted: '2008-01-01' },
  { code: 'MTL', area: 'MT', rate: 0.4293, adopted: '2008-01-01' },
  { code: 'SKK', area: 'SK', rate: 30.126, adopted: '2009-01-01' },
  { code: 'EEK', area: 'EE', rate: 15.6466, adopted: '2011-01-01' },
  { code: 'LVL', area: 'LV', rate: 0.702804, adopted: '2014-01-01' },
  { code: 'LTL', area: 'LT', rate: 3.4528, adopted: '2015-01-01' },
  { code: 'HRK', area: 'HR', rate: 7.5345, adopted: '2023-01-01' },
  { code: 'BGN', area: 'BG', rate: 1.95583, adopted: '2026-01-01' },
];

function toIsoDate(period) {
  if (/^\d{4}-\d{2}$/.test(period)) {
    return `${period}-01`;
  }

  return period;
}

// The bulk file has one line per series and one column per period of any frequency. Only the averages are used, not the
// values at the end of a period. A period without a value is empty or NaN.
export function parseBulkSeries(text, frequency) {
  const lines = text.split(/\r?\n/);
  const header = splitCsvLine(lines[0]);
  const [freq, area, currency, collection] = ['FREQ', 'REF_AREA', 'CURRENCY', 'COLLECTION'].map((name) => header.indexOf(name));
  const periods = [...header.entries()].filter(([, name]) => PERIOD[frequency].test(name));
  const series = [];

  for (const line of lines.slice(1)) {
    if (!line) {
      continue;
    }

    const cells = splitCsvLine(line);

    if (cells[freq] !== frequency || cells[collection] !== 'A') {
      continue;
    }

    const rows = periods
      .map(([index, period]) => ({ date: toIsoDate(period), value: Number(cells[index]) }))
      .filter((row) => row.value > 0 && Number.isFinite(row.value));

    if (rows.length > 0) {
      series.push({ area: cells[area], currency: cells[currency], rows });
    }
  }

  return series;
}

// Several areas can share one currency (the euro, the CFA francs, the US dollar). The euro uses the euro-area
// aggregate; any other currency uses the area named by its code (ID for IDR), or else the longest series. The order of the
// bulk file changes, so the name of the area decides between two that are equally long.
export function pickSeriesPerCurrency(allSeries) {
  const byCurrency = new Map();

  for (const series of allSeries) {
    const list = byCurrency.get(series.currency) ?? [];
    list.push(series);
    byCurrency.set(series.currency, list);
  }

  const picked = new Map();

  for (const [currency, list] of byCurrency) {
    const preferredArea = currency === 'EUR' ? 'XM' : currency.slice(0, 2);
    const preferred = list.find((series) => series.area === preferredArea);
    const longest = [...list].sort((a, b) => b.rows.length - a.rows.length || a.area.localeCompare(b.area))[0];
    picked.set(currency, preferred ?? longest);
  }

  return picked;
}

export function legacySeries(allSeries, legacy) {
  const euroSeries = allSeries.find((series) => series.area === legacy.area && series.currency === 'EUR');

  if (!euroSeries) {
    return [];
  }

  return euroSeries.rows
    .filter((row) => row.date < legacy.adopted)
    .map((row) => ({ date: row.date, value: roundRate(row.value * legacy.rate) }));
}

async function saveFrequency(text, frequency, sourceId) {
  const allSeries = parseBulkSeries(text, frequency);

  if (allSeries.length === 0) {
    throw new Error(`The BIS bulk file has no series with frequency ${frequency}`);
  }

  const picked = pickSeriesPerCurrency(allSeries);
  const folder = sourceDir(sourceId);

  for (const [currency, series] of picked) {
    if (currency === 'USD' || currency === 'EUR' && series.area !== 'XM') {
      continue;
    }

    await writeSeries(join(folder, `${currency}.csv`), series.rows);
  }

  let legacyCount = 0;

  for (const legacy of EURO_LEGACY) {
    const rows = legacySeries(allSeries, legacy);

    if (rows.length > 0) {
      await writeSeries(join(folder, `${legacy.code}.csv`), rows);
      legacyCount += 1;
    }
  }

  console.log(`${sourceId}: ${picked.size} currencies, ${legacyCount} legacy euro-area currencies`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = Object.entries(unzipSync(await fetchBuffer(BULK_URL)));
  const text = strFromU8(files.find(([name]) => name.endsWith('.csv'))[1]);

  await saveFrequency(text, 'D', 'bis-daily');
  await saveFrequency(text, 'M', 'bis-monthly');
}
