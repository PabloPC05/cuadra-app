// CONTRACT (implemented by the server-modules agent): minimal .xlsx writer with no
// dependencies (Office Open XML in a ZIP built with node:zlib deflateRaw + CRC32).
// Must open cleanly in Excel, LibreOffice and Google Sheets / Numbers.

import { deflateRawSync } from 'node:zlib';

export type CellValue = string | number | boolean | null | { value: number; format: 'money' | 'percent' | 'date' };

export interface Sheet {
  /** Sheet name (max 31 chars, no []:*?/\ characters; sanitise). */
  name: string;
  /** First row is rendered bold as a header. */
  rows: CellValue[][];
  /** Optional column widths in characters. */
  widths?: number[];
}

// ---------------------------------------------------------------------------
// ZIP writer (deflate, no data descriptors, UTF-8 names)
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  data: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/** CRC-32 as used by ZIP (ISO 3309 / ITU-T V.42). */
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC_TABLE[(crc ^ data[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Fixed DOS timestamp (2024-01-01 00:00) so the output is deterministic.
const DOS_TIME = 0;
const DOS_DATE = ((2024 - 1980) << 9) | (1 << 5) | 1;

const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;

function buildZip(entries: ZipEntry[]): Buffer {
  if (entries.length > 0xffff) {
    throw new Error('Demasiadas partes en el ZIP');
  }
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const header = Buffer.alloc(LOCAL_HEADER_SIZE);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // version needed to extract
    header.writeUInt16LE(0x0800, 6); // UTF-8 names
    header.writeUInt16LE(8, 8); // deflate
    header.writeUInt16LE(DOS_TIME, 10);
    header.writeUInt16LE(DOS_DATE, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(0, 28);
    locals.push(header, name, compressed);

    const central = Buffer.alloc(CENTRAL_HEADER_SIZE);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += header.length + name.length + compressed.length;
  }

  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(END_RECORD_SIZE);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4); // this disk
  end.writeUInt16LE(0, 6); // disk with central directory
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...locals, centralBuffer, end]);
}

// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------

// Control characters XML 1.0 forbids (tab, LF and CR survive).
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const LONE_SURROGATES = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function escapeXml(text: string): string {
  return text
    .replace(LONE_SURROGATES, '')
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Cell reference from 0-based column/row indices (A1, B7, AA3). */
function cellRef(column: number, row: number): string {
  let number = column + 1;
  let letters = '';
  while (number > 0) {
    const remainder = (number - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    number = Math.floor((number - 1) / 26);
  }
  return `${letters}${row + 1}`;
}

/** Plain decimal literal: Excel rejects scientific notation in <v>. */
function numberLiteral(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  const text = String(value);
  if (!/e/i.test(text)) return text;
  const fixed = value.toFixed(20);
  const trimmed = fixed.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-0' ? '0' : trimmed;
}

// ---------------------------------------------------------------------------
// Worksheet model
// ---------------------------------------------------------------------------

const STYLE_HEADER = 1;
const STYLE_MONEY = 2;
const STYLE_PERCENT = 3;
const STYLE_DATE = 4;

/** Shared string table: deduplicates texts across the whole workbook. */
interface SharedStrings {
  index: Map<string, number>;
  items: string[];
  count: number;
}

function sharedStringRef(strings: SharedStrings, text: string): number {
  strings.count += 1;
  const existing = strings.index.get(text);
  if (existing !== undefined) return existing;
  const index = strings.items.length;
  strings.index.set(text, index);
  strings.items.push(text);
  return index;
}

function formatStyle(format: 'money' | 'percent' | 'date'): number {
  if (format === 'money') return STYLE_MONEY;
  if (format === 'percent') return STYLE_PERCENT;
  return STYLE_DATE;
}

function cellXml(ref: string, value: CellValue, strings: SharedStrings): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    return `<c r="${ref}" t="s"><v>${sharedStringRef(strings, value)}</v></c>`;
  }
  if (typeof value === 'boolean') {
    return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  }
  if (typeof value === 'number') {
    return `<c r="${ref}"><v>${numberLiteral(value)}</v></c>`;
  }
  if (typeof value === 'object') {
    return `<c r="${ref}" s="${formatStyle(value.format)}"><v>${numberLiteral(value.value)}</v></c>`;
  }
  return '';
}

/** Bold header cell: same content, header font. */
function headerCellXml(ref: string, value: CellValue, strings: SharedStrings): string {
  const inner = cellXml(ref, value, strings);
  if (inner === '') return '';
  return inner.replace(/<c r="[^"]*"/, `<c r="${ref}" s="${STYLE_HEADER}"`);
}

const INVALID_SHEET_CHARS = /[\[\]:*?/\\]/g;

function sanitiseSheetName(raw: string, position: number, used: Set<string>): string {
  let name = raw
    .replace(LONE_SURROGATES, '')
    .replace(INVALID_XML_CHARS, ' ')
    .replace(INVALID_SHEET_CHARS, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
    .trim();
  if (name === '') name = `Hoja${position + 1}`;
  name = name.slice(0, 31).trim();
  if (name === '') name = `Hoja${position + 1}`;

  let candidate = name;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`;
    candidate = `${name.slice(0, 31 - tail.length).trim()}${tail}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function worksheetXml(sheet: Sheet, first: boolean, strings: SharedStrings): string {
  const rows = sheet.rows;
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const rowCount = rows.length;

  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push(
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
  );
  const lastColumn = cellRef(Math.max(0, columnCount - 1), 0).replace(/\d+$/, '');
  parts.push(
    `<dimension ref="A1:${columnCount === 0 ? 'A1' : `${lastColumn}${Math.max(1, rowCount)}`}"/>`,
  );
  parts.push('<sheetViews><sheetView');
  if (first) parts.push(' tabSelected="1"');
  parts.push(' workbookViewId="0">');
  parts.push(
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
      '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>',
  );
  parts.push('</sheetView></sheetViews>');

  parts.push('<sheetFormatPr defaultRowHeight="15"/>');

  const widths = sheet.widths ?? [];
  const columns: string[] = [];
  for (let index = 0; index < widths.length; index += 1) {
    const width = widths[index];
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) continue;
    const clamped = Math.min(width, 255);
    columns.push(
      `<col min="${index + 1}" max="${index + 1}" width="${numberLiteral(clamped)}" customWidth="1"/>`,
    );
  }
  if (columns.length > 0) parts.push(`<cols>${columns.join('')}</cols>`);

  parts.push('<sheetData>');
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const cells: string[] = [];
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      const ref = cellRef(columnIndex, rowIndex);
      const value = row[columnIndex];
      const xml = rowIndex === 0 ? headerCellXml(ref, value, strings) : cellXml(ref, value, strings);
      if (xml !== '') cells.push(xml);
    }
    if (cells.length === 0) continue;
    parts.push(
      `<row r="${rowIndex + 1}" spans="1:${Math.max(1, row.length)}">${cells.join('')}</row>`,
    );
  }
  parts.push('</sheetData>');
  parts.push('<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>');
  parts.push('</worksheet>');

  return parts.join('');
}

function stylesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<numFmts count="3">',
    '<numFmt numFmtId="164" formatCode="#,##0.00"/>',
    '<numFmt numFmtId="165" formatCode="0.00%"/>',
    '<numFmt numFmtId="166" formatCode="dd/mm/yyyy"/>',
    '</numFmts>',
    '<fonts count="2">',
    '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
    '</fonts>',
    '<fills count="2"><fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill></fills>',
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="5">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '<dxfs count="0"/>',
    '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>',
    '</styleSheet>',
  ].join('');
}

function sharedStringsXml(strings: SharedStrings): string {
  const items = strings.items.map(
    (text) => `<si><t xml:space="preserve">${escapeXml(text)}</t></si>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.count}" uniqueCount="${strings.items.length}">`,
    ...items,
    '</sst>',
  ].join('');
}

/**
 * Build the workbook bytes. Strings are inline or shared strings (XML-escaped, control
 * chars stripped); numbers as numbers; booleans as booleans; `format: 'money'` uses
 * number format '#,##0.00', 'percent' '0.00%', 'date' a date cell from an Excel serial
 * number (use excelDate()). Freeze the header row.
 */
export function buildXlsx(sheets: Sheet[]): Buffer {
  const source = sheets.length > 0 ? sheets : [{ name: 'Hoja 1', rows: [] }];
  const usedNames = new Set<string>();
  const names = source.map((sheet, index) => sanitiseSheetName(sheet.name ?? '', index, usedNames));

  const strings: SharedStrings = { index: new Map(), items: [], count: 0 };
  const sheetParts = source.map((sheet, index) =>
    worksheetXml(sheet, index === 0, strings),
  );

  const entries: ZipEntry[] = [];
  const contentTypes: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>',
  ];
  for (let index = 1; index <= sheetParts.length; index += 1) {
    contentTypes.push(
      `<Override PartName="/xl/worksheets/sheet${index}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );
  }
  contentTypes.push('</Types>');
  entries.push({ name: '[Content_Types].xml', data: Buffer.from(contentTypes.join(''), 'utf8') });

  entries.push({
    name: '_rels/.rels',
    data: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
      'utf8',
    ),
  });

  const sheetTags = names
    .map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join('');
  entries.push({
    name: 'xl/workbook.xml',
    data: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${sheetTags}</sheets>` +
        '<calcPr calcId="171027"/>' +
        '</workbook>',
      'utf8',
    ),
  });

  const workbookRels: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  ];
  for (let index = 1; index <= sheetParts.length; index += 1) {
    workbookRels.push(
      `<Relationship Id="rId${index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index}.xml"/>`,
    );
  }
  const stylesRelId = sheetParts.length + 1;
  const sharedRelId = sheetParts.length + 2;
  workbookRels.push(
    `<Relationship Id="rId${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  );
  workbookRels.push(
    `<Relationship Id="rId${sharedRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`,
  );
  workbookRels.push('</Relationships>');
  entries.push({ name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels.join(''), 'utf8') });

  entries.push({ name: 'xl/styles.xml', data: Buffer.from(stylesXml(), 'utf8') });
  entries.push({ name: 'xl/sharedStrings.xml', data: Buffer.from(sharedStringsXml(strings), 'utf8') });
  for (let index = 0; index < sheetParts.length; index += 1) {
    entries.push({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: Buffer.from(sheetParts[index], 'utf8'),
    });
  }

  return buildZip(entries);
}

/** Excel serial date for "YYYY-MM-DD" (1900 date system). */
export function excelDate(iso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof iso === 'string' ? iso.trim() : '');
  if (match === null) throw new Error('Fecha no válida');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error('Fecha no válida');
  }
  const epoch = Date.UTC(1899, 11, 30);
  return Math.round((utc - epoch) / 86_400_000);
}
