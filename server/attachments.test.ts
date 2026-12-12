// Attachment store tests: a temporary data directory, no database and no HTTP.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  ALLOWED_TYPES,
  MAX_ATTACHMENT_BYTES,
  createAttachmentStore,
  sniffContentType,
} from './attachments.ts';

function jpeg(): Buffer {
  const bytes = Buffer.alloc(64, 0x11);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  return bytes;
}

function png(): Buffer {
  const bytes = Buffer.alloc(64, 0x22);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  return bytes;
}

function webp(): Buffer {
  const bytes = Buffer.alloc(64, 0x33);
  bytes.write('RIFF', 0, 'latin1');
  bytes.write('WEBP', 8, 'latin1');
  return bytes;
}

function heic(brand = 'heic'): Buffer {
  const bytes = Buffer.alloc(64, 0x44);
  bytes.write('ftyp', 4, 'latin1');
  bytes.write(brand, 8, 'latin1');
  return bytes;
}

function pdf(): Buffer {
  const bytes = Buffer.alloc(64, 0x0a);
  bytes.write('%PDF-1.7', 0, 'latin1');
  return bytes;
}

describe('createAttachmentStore', () => {
  let dataDir: string;
  let store: ReturnType<typeof createAttachmentStore>;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cuadra-attachments-'));
    store = createAttachmentStore(dataDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('creates the folders lazily', () => {
    assert.equal(existsSync(join(dataDir, 'attachments')), false, 'nothing is created up front');
    store.save('grupo1', 'adjunto1', Buffer.from('hola'));
    assert.ok(existsSync(join(dataDir, 'attachments', 'grupo1', 'adjunto1')));
  });

  it('round-trips bytes', () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x42]);
    store.save('grupo1', 'adjunto1', bytes);
    const read = store.read('grupo1', 'adjunto1');
    assert.notEqual(read, null);
    assert.deepEqual(read, bytes);
  });

  it('returns null for an unknown attachment', () => {
    assert.equal(store.read('grupo1', 'noexiste'), null);
  });

  it('overwrites without leaving temporary files behind', () => {
    store.save('grupo1', 'adjunto1', Buffer.from('primera'));
    store.save('grupo1', 'adjunto1', Buffer.from('segunda'));
    assert.deepEqual(store.read('grupo1', 'adjunto1'), Buffer.from('segunda'));
    assert.deepEqual(readdirSync(join(dataDir, 'attachments', 'grupo1')), ['adjunto1']);
  });

  it('removes one attachment and tolerates a missing one', () => {
    store.save('grupo1', 'adjunto1', Buffer.from('a'));
    store.save('grupo1', 'adjunto2', Buffer.from('b'));
    store.remove('grupo1', 'adjunto1');
    assert.equal(store.read('grupo1', 'adjunto1'), null);
    assert.deepEqual(store.read('grupo1', 'adjunto2'), Buffer.from('b'));
    store.remove('grupo1', 'adjunto1');
    store.remove('grupo1', 'nunca-existio');
  });

  it('removes a whole group folder', () => {
    store.save('grupo1', 'adjunto1', Buffer.from('a'));
    store.save('grupo2', 'adjunto2', Buffer.from('b'));
    store.removeGroup('grupo1');
    assert.equal(existsSync(join(dataDir, 'attachments', 'grupo1')), false);
    assert.deepEqual(store.read('grupo2', 'adjunto2'), Buffer.from('b'));
    store.removeGroup('grupo-no-existe');
  });

  it('rejects ids that could escape the data directory', () => {
    const badIds = ['../fuera', '..', '.', 'a/b', 'a\\b', '', 'con espacio', 'a.b', 'ñ', 'a\nb'];
    for (const id of badIds) {
      assert.throws(() => store.save(id, 'adjunto1', Buffer.from('x')), /Grupo no válido/, `group ${JSON.stringify(id)}`);
      assert.throws(() => store.save('grupo1', id, Buffer.from('x')), /Adjunto no válido/, `attachment ${JSON.stringify(id)}`);
      assert.throws(() => store.read(id, 'adjunto1'), /Grupo no válido/);
      assert.throws(() => store.read('grupo1', id), /Adjunto no válido/);
      assert.throws(() => store.remove(id, 'adjunto1'), /Grupo no válido/);
      assert.throws(() => store.remove('grupo1', id), /Adjunto no válido/);
      assert.throws(() => store.removeGroup(id), /Grupo no válido/);
    }
    assert.equal(existsSync(join(dataDir, '..', 'fuera')), false);
  });

  it('accepts the id shapes the server and the app produce', () => {
    for (const id of ['aB3-_xYz', 'A'.repeat(128), 'AAAAAAAAAAAAAAAAAAAAAA', '123456789012']) {
      store.save('grupo1', id, Buffer.from(id));
      assert.deepEqual(store.read('grupo1', id), Buffer.from(id));
    }
    assert.equal(MAX_ATTACHMENT_BYTES, 8 * 1024 * 1024);
  });

  it('never writes outside the attachments folder', () => {
    assert.throws(() => store.save('../escape', 'x', Buffer.from('x')), /Grupo no válido/);
    assert.throws(() => store.save('g', '../escape', Buffer.from('x')), /Adjunto no válido/);
    assert.throws(() => store.read('..', 'x'), /Grupo no válido/);
    assert.equal(existsSync(join(dataDir, 'escape')), false);
    assert.equal(store.read('grupo1', 'adjunto1'), null);
  });
});

describe('sniffContentType', () => {
  it('accepts allowed types that match their magic bytes', () => {
    assert.equal(sniffContentType('image/jpeg', jpeg()), 'image/jpeg');
    assert.equal(sniffContentType('image/png', png()), 'image/png');
    assert.equal(sniffContentType('image/webp', webp()), 'image/webp');
    assert.equal(sniffContentType('application/pdf', pdf()), 'application/pdf');
    for (const brand of ['heic', 'heix', 'hevc', 'mif1', 'msf1']) {
      assert.equal(sniffContentType('image/heic', heic(brand)), 'image/heic', brand);
    }
  });

  it('normalises case, parameters and image/jpg', () => {
    assert.equal(sniffContentType('IMAGE/JPEG', jpeg()), 'image/jpeg');
    assert.equal(sniffContentType('image/jpg', jpeg()), 'image/jpeg');
    assert.equal(sniffContentType('image/png; charset=binary', png()), 'image/png');
    assert.equal(sniffContentType('  Image/WebP  ', webp()), 'image/webp');
  });

  it('rejects types that are not allowed', () => {
    assert.equal(sniffContentType('text/html', Buffer.from('<html>')), null);
    assert.equal(sniffContentType('image/gif', Buffer.from('GIF89a')), null);
    assert.equal(sniffContentType('application/zip', pdf()), null);
    assert.equal(sniffContentType('application/octet-stream', jpeg()), null);
    assert.equal(sniffContentType(undefined, jpeg()), null);
    assert.equal(sniffContentType('', jpeg()), null);
    for (const type of ALLOWED_TYPES) {
      assert.equal(typeof type, 'string');
    }
  });

  it('rejects a declared type that does not match the bytes', () => {
    assert.equal(sniffContentType('image/png', jpeg()), null);
    assert.equal(sniffContentType('image/jpeg', png()), null);
    assert.equal(sniffContentType('application/pdf', jpeg()), null);
    assert.equal(sniffContentType('image/heic', webp()), null);
    assert.equal(sniffContentType('image/jpeg', Buffer.from('solo texto')), null);
  });

  it('rejects empty and truncated files', () => {
    assert.equal(sniffContentType('image/jpeg', Buffer.alloc(0)), null);
    assert.equal(sniffContentType('image/jpeg', Buffer.from([0xff])), null);
    assert.equal(sniffContentType('image/jpeg', Buffer.from([0xff, 0xd8])), null);
    assert.equal(sniffContentType('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47])), null);
    assert.equal(sniffContentType('application/pdf', Buffer.from('%PD')), null);
    assert.equal(sniffContentType('image/webp', Buffer.from('RIFF')), null);
  });

  it('rejects unknown HEIC brands and other ISO-BMFF files', () => {
    assert.equal(sniffContentType('image/heic', heic('avif')), null);
    assert.equal(sniffContentType('image/heic', heic('mp42')), null);
    const noFtyp = Buffer.alloc(32, 0x00);
    assert.equal(sniffContentType('image/heic', noFtyp), null);
  });
});
