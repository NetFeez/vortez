/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Parses buffered request bodies for `Vortez`.
 * @license Apache-2.0
 */

import BodyError from './BodyErrors.js';

export class BodyParser {
    /**
     * Parses a raw body buffer based on the provided `Content-Type`.
     * Multipart bodies are not handled here: they require incremental parsing and are
     * owned by `RequestBody`.
     * @param body - The raw body buffer.
     * @param contentType - The MIME type header value.
     * @returns A structured object containing the parsed content.
     */
    public parseBuffer(body: Buffer, contentType: string | null = null): BodyParser.Body {
        if (!contentType) return { mimeType: 'none', content: {}, files: null };

        const [format] = contentType.trim().split(';');
        switch (format.trim().toLowerCase()) {
            case 'text/plain': return this.processText(body);
            case 'application/json': return this.processJson(body);
            case 'application/x-www-form-urlencoded': return this.processUrlEncoded(body);
            default: return { mimeType: 'unknown', content: body, files: null };
        }
    }

    /**
     * Processes a `text/plain` body.
     * @param body - The raw body buffer.
     * @returns Object with MIME type, decoded text content, and no files.
     */
    private processText(body: Buffer): BodyParser.Body.Mimes.Text {
        const text = body.toString('utf-8');
        return {
            mimeType: 'text/plain',
            content: text,
            files: null
        };
    }

    /**
     * Processes an `application/json` body.
     * @param body - The raw body buffer.
     * @returns Object with MIME type, parsed JSON content, and no files.
     * @throws { BodyError.Parse } If the JSON is invalid.
     */
    private processJson(body: Buffer): BodyParser.Body.Mimes.Json {
        try {
            const content: unknown = JSON.parse(body.toString('utf-8'));
            return {
                mimeType: 'application/json',
                content,
                files: null
            };
        } catch (error) {
            throw new BodyError.Parse('Failed to parse JSON body', { cause: error instanceof Error ? error : undefined });
        }
    }

    /**
     * Processes an `application/x-www-form-urlencoded` body.
     * @param body - The raw body buffer.
     * @returns Object with MIME type, key-value content, and no files.
     */
    private processUrlEncoded(body: Buffer): BodyParser.Body.Mimes.UrlEncoded {
        const content: BodyParser.Body.VarList = {};
        const decoded = body.toString('utf-8');
        for (const fragment of decoded.split('&')) {
            if (fragment === '') continue;
            const separator = fragment.indexOf('=');
            const rawKey = separator === -1 ? fragment : fragment.slice(0, separator);
            const rawValue = separator === -1 ? '' : fragment.slice(separator + 1);
            const key = this.safeDecodeURIComponent(rawKey.replace(/\+/g, ' '));
            content[key] = this.safeDecodeURIComponent(rawValue.replace(/\+/g, ' '));
        }
        return {
            mimeType: 'application/x-www-form-urlencoded',
            content,
            files: null
        };
    }

    /**
     * Safely decodes a URI component, returning the original value if decoding fails.
     * @param value - The value to decode.
     * @returns The decoded value or the original if decoding fails.
     */
    private safeDecodeURIComponent(value: string): string {
        try { return decodeURIComponent(value); }
        catch { return value; }
    }
}

export namespace BodyParser {
    export namespace Body {
        export namespace Mimes {
            export interface Json<T = unknown> {
                /** Discriminator of the JSON shape. */
                mimeType: 'application/json';
                /** Decoded JSON value. */
                content: T;
                /** JSON bodies never carry file parts. */
                files: null;
            }
            export interface Text {
                /** Discriminator of the plain-text shape. */
                mimeType: 'text/plain';
                /** Decoded UTF-8 text. */
                content: string;
                /** Text bodies never carry file parts. */
                files: null;
            }
            export interface UrlEncoded {
                /** Discriminator of the URL-encoded shape. */
                mimeType: 'application/x-www-form-urlencoded';
                /** Decoded form fields. */
                content: Body.VarList;
                /** URL-encoded bodies never carry file parts. */
                files: null;
            }
            export interface None {
                /** Discriminator used when the request has no `Content-Type`. */
                mimeType: 'none';
                /** Empty field set. */
                content: VarList;
                /** Bodies without a content type never carry file parts. */
                files: null;
            }
            export interface Unknown {
                /** Discriminator used for unsupported content types. */
                mimeType: 'unknown';
                /** Raw body bytes. */
                content: Buffer;
                /** Unknown bodies never carry interpreted file parts. */
                files: null;
            }
        }
        export interface VarList {
            /** Decoded form value, or `undefined` when the field is absent. */
            [name: string]: string | undefined;
        }
    }
    export type Body = (
        Body.Mimes.Json |
        Body.Mimes.UrlEncoded |
        Body.Mimes.Text |
        Body.Mimes.Unknown |
        Body.Mimes.None
    );
}

export default BodyParser;
