// XLSX tests: build a workbook, then read the ZIP back with a tiny reader of our own
// (central directory + inflateRawSync), check the CRCs and the XML parts, and hand the
// bytes to python3's zipfile when it is available.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { buildXlsx, excelDate } from './xlsx.ts';
import type { CellValue } from './xlsx.ts';

const SIGNATURE_LOCAL = 0x04034b50;
const SIGNATURE_CENTRAL = 0x02014b50;
const SIGNATURE_END = 0x06054b50;

interface ZipContents {
  names: string[];
  text(name: string): string;
  has(name: string): boolean;
  crc(name: string): number;
}

/** Independent CRC-32 (bit-by-bit, no table) to check the writer's table version. */
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readZip(buffer: Buffer): ZipContents {
  let end = -1;
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIGNATURE_END) {
      end = offset;
      break;
    }
  }
  assert.notEqual(end, -1, 'the archive has an end-of-central-directory record');
  const total = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryOffset = buffer.readUInt32LE(end + 16);
  assert.ok(directoryOffset + directorySize <= end, 'central directory fits before the end record');

  const entries = new Map<string, Buffer>();
  const checks = new Map<string, number>();
  let cursor = directoryOffset;
  for (let index = 0; index < total; index += 1) {
    assert.equal(buffer.readUInt32LE(cursor), SIGNATURE_CENTRAL, `central header #${index}`);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    assert.equal(flags & 0x0008, 0, `${name}: no data descriptor`);

    assert.equal(buffer.readUInt32LE(localOffset), SIGNATURE_LOCAL, `${name}: local header`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    assert.equal(
      buffer.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8'),
      name,
      `${name}: local name matches the central one`,
    );
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressedSize);
    const data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw);
    assert.equal(data.length, uncompressedSize, `${name}: uncompressed size`);
    assert.equal(crc32(data), crc, `${name}: CRC-32`);
    entries.set(name, data);
    checks.set(name, crc);

    cursor += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(cursor, directoryOffset + directorySize, 'central directory consumed exactly');

  const text = (name: string): string => {
    const data = entries.get(name);
    assert.ok(data !== undefined, `missing part ${name}; have: ${[...entries.keys()].join(', ')}`);
    return data.toString('utf8');
  };
  return {
    names: [...entries.keys()],
    text,
    has: (name: string) => entries.has(name),
    crc: (name: string) => {
      const value = checks.get(name);
      assert.ok(value !== undefined, `missing part ${name}`);
      return value;
    },
  };
}

function hasPython3(): boolean {
  const result = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  return result.status === 0;
}

interface Fixture {
  dir: string;
  path: string;
  cleanup(): void;
}

function writeFixture(bytes: Buffer): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'cuadra-xlsx-'));
  const path = join(dir, 'test.xlsx');
  writeFileSync(path, bytes);
  return { dir, path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const REQUIRED_PARTS = [
  '[Content_Types].xml',
  '_rels/.rels',
  'xl/workbook.xml',
  'xl/_rels/workbook.xml.rels',
  'xl/styles.xml',
  'xl/sharedStrings.xml',
  'xl/worksheets/sheet1.xml',
];

function sampleWorkbook(): Buffer {
  const rows: CellValue[][] = [
    ['Fecha', 'Concepto', 'Importe', 'Porcentaje', '¿Pagado?'],
    [{ value: excelDate('2026-12-04'), format: 'date' }, 'Cena & cañas <3', { value: 1234.5, format: 'money' }, { value: 0.5, format: 'percent' }, true],
    ['Sin formato', 'con "comillas" y \'apóstrofos\'', 42, 0, false],
    ['Acentos: ñ á é í ó ú', null, -7.25, 1, null],
  ];
  return buildXlsx([{ name: 'Movimientos', rows, widths: [12, 30, 14] }]);
}

describe('buildXlsx', () => {
  it('produces a valid ZIP with every required OOXML part', () => {
    const zip = readZip(sampleWorkbook());
    for (const part of REQUIRED_PARTS) {
      assert.ok(zip.has(part), `has ${part}`);
    }
    assert.deepEqual(zip.names.sort(), [...REQUIRED_PARTS].sort());
  });

  it('declares the content types and relationships of every part', () => {
    const zip = readZip(sampleWorkbook());
    const types = zip.text('[Content_Types].xml');
    assert.match(types, /<Override PartName="\/xl\/workbook\.xml" ContentType="application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet\.main\+xml"\/>/);
    assert.match(types, /<Override PartName="\/xl\/worksheets\/sheet1\.xml"/);
    assert.match(types, /<Override PartName="\/xl\/styles\.xml"/);
    assert.match(types, /<Override PartName="\/xl\/sharedStrings\.xml"/);

    const rootRels = zip.text('_rels/.rels');
    assert.match(rootRels, /Target="xl\/workbook\.xml"/);

    const workbook = zip.text('xl/workbook.xml');
    assert.match(workbook, /<sheet name="Movimientos" sheetId="1" r:id="rId1"\/>/);

    const rels = zip.text('xl/_rels/workbook.xml.rels');
    assert.match(rels, /Id="rId1"[^>]*Target="worksheets\/sheet1\.xml"/);
    assert.match(rels, /Id="rId2"[^>]*Target="styles\.xml"/);
    assert.match(rels, /Id="rId3"[^>]*Target="sharedStrings\.xml"/);
  });

  it('writes the header row bold and freezes it', () => {
    const zip = readZip(sampleWorkbook());
    const sheet = zip.text('xl/worksheets/sheet1.xml');
    assert.match(sheet, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
    assert.match(sheet, /<row r="1"[^>]*><c r="A1" s="1" t="s"><v>0<\/v><\/c>/);
    assert.match(sheet, /<c r="B1" s="1" t="s"><v>1<\/v><\/c>/);

    const styles = zip.text('xl/styles.xml');
    assert.match(styles, /<font><b\/>/);
    assert.match(styles, /<numFmt numFmtId="164" formatCode="#,##0\.00"\/>/);
    assert.match(styles, /<numFmt numFmtId="165" formatCode="0\.00%"\/>/);
    assert.match(styles, /<numFmt numFmtId="166" formatCode="dd\/mm\/yyyy"\/>/);
    assert.match(styles, /<cellXfs count="5">/);
    assert.match(styles, /<xf numFmtId="164"[^>]*applyNumberFormat="1"\/>/);
  });

  it('writes strings, numbers, booleans and the three number formats', () => {
    const zip = readZip(sampleWorkbook());
    const sheet = zip.text('xl/worksheets/sheet1.xml');

    // Row 2: date serial (style 4), money 1234.5 (style 2), percent 0.5 (style 3).
    assert.equal(excelDate('2026-12-04'), 46360);
    assert.match(sheet, /<c r="A2" s="4"><v>46360<\/v><\/c>/);
    assert.match(sheet, /<c r="C2" s="2"><v>1234\.5<\/v><\/c>/);
    assert.match(sheet, /<c r="D2" s="3"><v>0\.5<\/v><\/c>/);

    // booleans are booleans.
    assert.match(sheet, /<c r="E2" t="b"><v>1<\/v><\/c>/);
    assert.match(sheet, /<c r="E3" t="b"><v>0<\/v><\/c>/);

    // plain numbers stay numbers.
    assert.match(sheet, /<c r="C3"><v>42<\/v><\/c>/);
    assert.match(sheet, /<c r="C4"><v>-7\.25<\/v><\/c>/);

    // nulls are skipped: the last row has no B4/E4.
    assert.doesNotMatch(sheet, /r="B4"/);
    assert.doesNotMatch(sheet, /r="E4"/);
    assert.match(sheet, /<c r="D4"><v>1<\/v><\/c>/);
  });

  it('shares and escapes strings, stripping characters XML forbids', () => {
    const rows: CellValue[][] = [
      ['Cabecera'],
      ['repetida'],
      ['repetida'],
      ['a & b < c > d "e" \'f\''],
      ['control\u0000\u0007\u001f fin\u007f'],
      ['con\ttabulador\ny salto'],
    ];
    const zip = readZip(buildXlsx([{ name: 'Strings', rows }]));
    const shared = zip.text('xl/sharedStrings.xml');
    assert.match(shared, /<si><t xml:space="preserve">repetida<\/t><\/si>/);
    assert.equal(shared.match(/repetida/g)?.length, 1, 'duplicate strings are stored once');
    assert.match(shared, /<sst [^>]*count="6" uniqueCount="5"/);
    assert.match(shared, /a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;/);
    assert.match(shared, /control fin/, 'control characters are stripped');
    assert.doesNotMatch(shared, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/);
    assert.match(shared, /con\ttabulador\ny salto/, 'tab and newline survive');
  });

  it('sanitises sheet names: length, forbidden characters and duplicates', () => {
    const long = 'A'.repeat(40);
    const zip = readZip(
      buildXlsx([
        { name: 'Movimientos', rows: [['a']] },
        { name: 'Movimientos', rows: [['b']] },
        { name: 'con[brackets]:and*stars?/slash\\', rows: [['c']] },
        { name: long, rows: [['d']] },
        { name: '   ', rows: [['e']] },
      ]),
    );
    const workbook = zip.text('xl/workbook.xml');
    const names = [...workbook.matchAll(/<sheet name="([^"]*)"/g)].map((match) => match[1]);
    assert.equal(names.length, 5);
    assert.equal(names[0], 'Movimientos');
    assert.equal(names[1], 'Movimientos (2)');
    assert.doesNotMatch(names[2], /[[\]:*?/\\]/);
    assert.ok(names[3].length <= 31, `too long: ${names[3]}`);
    assert.equal(names[4], 'Hoja5');
    assert.equal(new Set(names.map((name) => name.toLowerCase())).size, 5, 'names are unique');
  });

  it('adds column widths only when given', () => {
    const zip = readZip(
      buildXlsx([
        { name: 'Con anchos', rows: [['a', 'b']], widths: [20, 12.5] },
        { name: 'Sin anchos', rows: [['a']] },
      ]),
    );
    const withWidths = zip.text('xl/worksheets/sheet1.xml');
    assert.match(withWidths, /<col min="1" max="1" width="20" customWidth="1"\/>/);
    assert.match(withWidths, /<col min="2" max="2" width="12\.5" customWidth="1"\/>/);
    assert.doesNotMatch(zip.text('xl/worksheets/sheet2.xml'), /<cols>/);
  });

  it('handles an empty workbook and empty sheets', () => {
    const zip = readZip(buildXlsx([]));
    assert.ok(zip.has('xl/worksheets/sheet1.xml'));
    assert.match(zip.text('xl/workbook.xml'), /<sheet name="Hoja 1"/);

    const empty = readZip(buildXlsx([{ name: 'Vacía', rows: [] }]));
    assert.match(empty.text('xl/worksheets/sheet1.xml'), /<sheetData><\/sheetData>/);
  });

  it('is deterministic and produces distinct CRCs per part', () => {
    const first = sampleWorkbook();
    const second = sampleWorkbook();
    assert.deepEqual(first, second, 'same input, same bytes');
    const zip = readZip(first);
    const crcs = new Set(zip.names.map((name) => zip.crc(name)));
    assert.equal(crcs.size, zip.names.length, 'no two parts share a CRC by accident');
  });

  it('passes python3 zipfile validation', (t) => {
    if (!hasPython3()) {
      t.skip('python3 is not available');
      return;
    }
    const fixture = writeFixture(sampleWorkbook());
    try {
      const script = [
        'import sys, zipfile, xml.etree.ElementTree as ET',
        'archive = zipfile.ZipFile(sys.argv[1])',
        'assert archive.testzip() is None',
        'names = set(archive.namelist())',
        'assert "[Content_Types].xml" in names, names',
        'for name in names:',
        '    assert ET.fromstring(archive.read(name)) is not None, name',
        'print("ok")',
      ].join('\n');
      const result = spawnSync('python3', ['-c', script, fixture.path], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(result.stdout.trim(), 'ok');
    } finally {
      fixture.cleanup();
    }
  });
});

describe('excelDate', () => {
  it('converts ISO dates to Excel serials', () => {
    assert.equal(excelDate('2020-01-01'), 43831);
    assert.equal(excelDate('2000-01-01'), 36526);
    assert.equal(excelDate('2026-12-04'), 46360);
    assert.equal(excelDate('1900-03-01'), 61);
    assert.equal(excelDate('2024-02-29'), 45351);
  });

  it('rejects malformed or impossible dates', () => {
    for (const value of ['', 'ayer', '2026-13-01', '2026-02-30', '04/12/2026', '2026-12-4']) {
      assert.throws(() => excelDate(value), /Fecha no válida/, value);
    }
  });
});
