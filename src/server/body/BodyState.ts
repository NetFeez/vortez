/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Defines the RequestBody state and multipart result shapes for `Vortez`.
 * @license Apache-2.0
 */

/**
 * Immutable snapshot of the request body lifecycle.
 */
export interface BodyState {
    /** Origin of the body. HTTP is the only supported source today. */
    source: 'http';
    /** Current reusable representation, or `none` before acquisition. */
    storage: 'none' | 'memory' | 'disk';
    /** Whether the original HTTP stream has already been consumed. */
    consumed: boolean;
    /** Whether the body was successfully interpreted. */
    parsed: boolean;
    /** Whether the original bytes were transformed. */
    modified: boolean;
    /** Bytes received or stored so far. */
    size: number;
}

/**
 * Storage strategy used while acquiring the body.
 */
export type BodyStorageMode = 'memory' | 'disk' | 'auto';

/**
 * A file part stored by the multipart parser.
 */
export interface MultipartFile {
    /** Original client filename (sanitized basename). */
    name: string;
    /** Form field name. */
    fieldName: string;
    /** File size in bytes. */
    size: number;
    /** Declared part MIME type. */
    mimeType: string;
    /** Temporary file path owned by the request body lifecycle unless moved by the app. */
    path: string;
}

/**
 * Parsed `multipart/form-data` body.
 */
export interface MultipartBody {
    /** Discriminator of the multipart shape. */
    mimeType: 'multipart/form-data';
    /** Field values grouped by name. Repeated fields preserve every value. */
    content: Record<string, string[]>;
    /** Uploaded files grouped by field name. Repeated files preserve every entry. */
    files: Record<string, MultipartFile[]>;
}
