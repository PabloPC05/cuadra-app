// Local receipt files → attachments of a group.
//
// The MCP server uploads the bytes to POST /api/groups/:gid/attachments, which accepts
// JPEG, PNG, WEBP, HEIC and PDF up to 8 MB. The type is taken from the extension and
// checked against the file's magic bytes, so a .jpg that is really a PDF is rejected
// here with a clear Spanish message instead of a bare 400 from the API.

import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { ToolError } from './errors.ts';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export const ALLOWED_CONTENT_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'application/pdf',
];

const BY_EXTENSION: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heic',
  '.pdf': 'application/pdf',
};

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46];
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'heif', 'mif1', 'msf1'];

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return false;
  }
  return true;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  if (bytes.length < end) return '';
  let out = '';
  for (let index = start; index < end; index += 1) out += String.fromCharCode(bytes[index]);
  return out;
}

/** Content type implied by the magic bytes, or null when unrecognised. */
export function sniffBytes(bytes: Uint8Array): string | null {
  if (startsWith(bytes, JPEG_SIGNATURE)) return 'image/jpeg';
  if (startsWith(bytes, PNG_SIGNATURE)) return 'image/png';
  if (startsWith(bytes, PDF_SIGNATURE)) return 'application/pdf';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp' && HEIC_BRANDS.includes(ascii(bytes, 8, 12))) {
    return 'image/heic';
  }
  return null;
}

export interface UploadFile {
  path: string;
  bytes: Uint8Array;
  contentType: string;
}

/**
 * Reads a local file the user wants as a ticket, checking that it is something the
 * API accepts. Throws ToolError with a message the model can act on.
 */
export function readUploadFile(path: string): UploadFile {
  const trimmed = path.trim();
  if (trimmed === '') throw new ToolError('Hay un receipt_path vacío: dime la ruta del archivo.');
  let size: number;
  try {
    const stats = statSync(trimmed);
    if (!stats.isFile()) throw new ToolError(`«${trimmed}» no es un archivo.`);
    size = stats.size;
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError(
      `No encuentro el archivo «${trimmed}». Pásame una ruta absoluta a una foto o a un PDF del ticket.`,
    );
  }
  if (size === 0) throw new ToolError(`El archivo «${trimmed}» está vacío.`);
  if (size > MAX_UPLOAD_BYTES) {
    throw new ToolError(`El archivo «${trimmed}» ocupa más de 8 MB, que es el máximo por ticket.`);
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(trimmed));
  } catch {
    throw new ToolError(`No puedo leer el archivo «${trimmed}»: comprueba los permisos.`);
  }

  const sniffed = sniffBytes(bytes);
  if (sniffed === null) {
    throw new ToolError(
      `«${trimmed}» no parece una imagen JPEG, PNG, WEBP o HEIC ni un PDF. ` +
        'Solo puedo subir tickets en esos formatos.',
    );
  }
  const declared = BY_EXTENSION[extname(trimmed).toLowerCase()];
  if (declared !== undefined && declared !== sniffed) {
    throw new ToolError(
      `«${trimmed}» tiene extensión de ${declared} pero su contenido es ${sniffed}. ` +
        'Renómbralo o exporta el ticket otra vez.',
    );
  }
  return { path: trimmed, bytes, contentType: sniffed };
}
