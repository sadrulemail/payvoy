/** Reads CSV (RFC 4180) with commas, semicolons or tabs, as spreadsheets in different countries write it. */
export function readCsv(source: string): Record<string, string>[] {
  const text = source.replace(/^\uFEFF/, '');
  const header = text.slice(0, text.search(/\r?\n|$/));
  const delimiter = [',', ';', '\t'].sort((a, b) => header.split(b).length - header.split(a).length)[0]!;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter || char === '\n') {
      row.push(cell.trim());
      cell = '';
      if (char === '\n') {
        rows.push(row);
        row = [];
      }
    } else if (char !== '\r') cell += char;
  }
  if (cell !== '' || row.length) rows.push([...row, cell.trim()]);
  const [names, ...data] = rows.filter((entry) => entry.some((value) => value !== ''));
  const keys =
    names?.map((name) =>
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, ''),
    ) ?? [];
  return data.map((entry) => Object.fromEntries(keys.map((key, i) => [key, entry[i] ?? ''])));
}

/** "1,234.50", "1.234,50", "1 234.5" and "1234.5" are all read correctly. Null when it is not an amount. */
export function readAmount(text: string): number | null {
  const compact = text.replace(/[\s'’]/g, '');
  if (!/^\d[\d.,]*$/.test(compact)) return null;
  const last = Math.max(compact.lastIndexOf(','), compact.lastIndexOf('.'));
  const separators = compact.replace(/\d/g, '');
  const decimals = compact.length - last - 1;
  // One kind of separator, used more than once or followed by three digits, groups thousands: "1,234", "1.234.567".
  const groupsOnly =
    new Set(separators).size === 1 && (separators.length > 1 || (decimals === 3 && !compact.startsWith('0')));
  const value = Number(
    last < 0 || groupsOnly
      ? compact.replace(/[.,]/g, '')
      : `${compact.slice(0, last).replace(/[.,]/g, '')}.${compact.slice(last + 1)}`,
  );
  return Number.isFinite(value) ? value : null;
}
