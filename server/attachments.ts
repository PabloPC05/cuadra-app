// CONTRACT (implemented by the server-modules agent): file store for receipt photos/PDFs
// and member photos. Files live in <dataDir>/attachments/<groupId>/<attachmentId>; the
// metadata (content type, size, created_at) lives in the `attachments` SQLite table, which
// the core server agent owns. This module only handles bytes and validation.

import { mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

export const ALLOWED_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'application/pdf',
];

export interface AttachmentStore {
  /** Writes the bytes atomically (temp file + rename). */
  save(groupId: string, attachmentId: string, bytes: Buffer): void;
  /** Bytes, or null if missing. */
  read(groupId: string, attachmentId: string): Buffer | null;
  remove(groupId: string, attachmentId: string): void;
  /** Deletes the whole folder of a group. */
  removeGroup(groupId: string): void;
}

/** Ids come from `newId()` (base64url) or the client: no separators, no dots, no slashes. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

const HEIC_BRANDS: readonly string[] = ['heic', 'heix', 'hevc', 'mif1', 'msf1'];

function assertId(value: string, label: string): string {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    throw new Error(`${label} no válido`);
  }
  return value;
}

/** Declared type normalised to a lowercase bare MIME type. */
function normaliseDeclared(declared: string | undefined): string | null {
  if (typeof declared !== 'string') return null;
  const bare = declared.split(';')[0].trim().toLowerCase();
  if (bare === '') return null;
  if (bare === 'image/jpg') return 'image/jpeg';
  return bare;
}

function startsWith(bytes: Buffer, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return false;
  }
  return true;
}

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46];

/** Content type implied by the magic bytes, or null when unrecognised. */
function sniffedType(bytes: Buffer): string | null {
  if (startsWith(bytes, JPEG_SIGNATURE)) return 'image/jpeg';
  if (startsWith(bytes, PNG_SIGNATURE)) return 'image/png';
  if (startsWith(bytes, PDF_SIGNATURE)) return 'application/pdf';
  if (
    bytes.length >= 12 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') {
    const brand = bytes.toString('latin1', 8, 12);
    if (HEIC_BRANDS.includes(brand)) return 'image/heic';
  }
  return null;
}

export function createAttachmentStore(dataDir: string): AttachmentStore {
  if (typeof dataDir !== 'string' || dataDir === '') {
    throw new Error('Carpeta de datos no válida');
  }
  const root = join(dataDir, 'attachments');

  const groupDir = (groupId: string): string => join(root, assertId(groupId, 'Grupo'));
  const filePath = (groupId: string, attachmentId: string): string =>
    join(groupDir(groupId), assertId(attachmentId, 'Adjunto'));

  return {
    save(groupId, attachmentId, bytes) {
      const target = filePath(groupId, attachmentId);
      if (!Buffer.isBuffer(bytes)) throw new Error('Contenido del adjunto no válido');
      const directory = groupDir(groupId);
      mkdirSync(directory, { recursive: true });
      const temporary = join(directory, `.${attachmentId}.${process.pid}.${Date.now()}.tmp`);
      try {
        writeFileSync(temporary, bytes, { mode: 0o600 });
        renameSync(temporary, target);
      } catch (error) {
        rmSync(temporary, { force: true });
        throw error;
      }
    },

    read(groupId, attachmentId) {
      const target = filePath(groupId, attachmentId);
      try {
        return readFileSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },

    remove(groupId, attachmentId) {
      const target = filePath(groupId, attachmentId);
      try {
        unlinkSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },

    removeGroup(groupId) {
      rmSync(groupDir(groupId), { recursive: true, force: true });
    },
  };
}

/**
 * Checks the declared content type is allowed AND matches the file's magic bytes
 * (JPEG FF D8 FF, PNG 89 50 4E 47, WEBP "RIFF....WEBP", HEIC "ftypheic|heix|mif1", PDF "%PDF").
 * Returns the normalised content type or null if invalid.
 */
export function sniffContentType(declared: string | undefined, bytes: Buffer): string | null {
  const normalised = normaliseDeclared(declared);
  if (normalised === null || !ALLOWED_TYPES.includes(normalised)) return null;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return null;
  const sniffed = sniffedType(bytes);
  if (sniffed === null || sniffed !== normalised) return null;
  return normalised;
}
