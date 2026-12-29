import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

export const DATA_DIR = new URL('../data/', import.meta.url).pathname;
export const USER_AGENT = 'fx.risanb.com open-data scraper (+https://github.com/risan/fx)';

async function fetchWithRetries(url, { headers = {}, attempts = 4 }, read) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers }, signal: AbortSignal.timeout(90000) });

      if (response.status === 404) {
        return null;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${url}`);
      }

      return await read(response);
    } catch (error) {
      if (attempt === attempts) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}

export const fetchText = (url, options = {}) => fetchWithRetries(url, options, (response) => response.text());

export const fetchBuffer = (url, options = {}) =>
  fetchWithRetries(url, options, async (response) => Buffer.from(await response.arrayBuffer()));

export function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const header = splitCsvLine(lines[0]);

  return lines.slice(1).filter(Boolean).map((line) => {
    const cells = splitCsvLine(line);
    return Object.fromEntries(header.map((name, index) => [name, cells[index] ?? '']));
  });
}

export function splitCsvLine(line) {
  const cells = [];
  let current = '';
  let quoted = false;

  for (const char of line) {
    if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  cells.push(current);
  return cells;
}

export function unzipEntries(buf) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);

  for (let offset = buf.length - 22; offset >= minOffset; offset -= 1) {
    if (buf.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }

  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP file: end of central directory not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let pos = centralDirOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('Invalid ZIP file: bad central directory header');
    }

    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const nameLength = buf.readUInt16LE(pos + 28);
    const extraLength = buf.readUInt16LE(pos + 30);
    const commentLength = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLength).toString('utf8');
    pos += 46 + nameLength + extraLength + commentLength;

    const localNameLength = buf.readUInt16LE(localOffset + 26);
    const localExtraLength = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      entries.set(name, compressed);
    } else if (method === 8) {
      entries.set(name, inflateRawSync(compressed));
    }
  }

  return entries;
}

// Rates are units of the currency per 1 USD. Seven significant digits keep derived values (cross rates, legacy
// conversions) as precise as the sources without float noise such as 0.30000000000000004.
export function roundRate(value) {
  return Number(value.toPrecision(7));
}

export async function writeFileAtomic(path, content) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, content);
  await rename(temporary, path);
}

export async function writeSeries(path, rows) {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const body = sorted.map((row) => `${row.date},${row.value}`).join('\n');
  await writeFileAtomic(path, `date,value\n${body}\n`);
}

export async function readSeries(path) {
  try {
    const rows = parseCsv(await readFile(path, 'utf8'));
    return rows.map((row) => ({ date: row.date, value: Number(row.value) }));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}

export async function listSeries(folder) {
  try {
    const files = await readdir(folder);
    return files.filter((file) => file.endsWith('.csv')).map((file) => file.replace(/\.csv$/, '')).sort();
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}

export function sourceDir(sourceId) {
  return join(DATA_DIR, 'sources', sourceId);
}
