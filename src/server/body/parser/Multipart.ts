/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Streams multipart/form-data bodies to disk-backed files and in-memory fields.
 * @license Apache-2.0
 */

import { createWriteStream } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { File, Path } from '@netfeez/common-node';

import BodyError from '../BodyErrors.js';
import type { MultipartBody, MultipartFile } from '../BodyState.js';

import { assertLimit, closeStream, destroyStream, waitOpen, writeChunk } from './helper.js';

export class Multipart {
    public static readonly DEFAULT_MAX_FILES = 20;
    public static readonly DEFAULT_MAX_FILE_SIZE = 100 * 1024 * 1024;
    public static readonly DEFAULT_MAX_FIELD_SIZE = 1024 * 1024;
    public static readonly DEFAULT_MAX_FIELDS = 100;
    public static readonly DEFAULT_MAX_HEADER_SIZE = 64 * 1024;

    private readonly boundary: Buffer;
    private readonly maxBodySize: number;
    private readonly maxFiles: number;
    private readonly maxFileSize: number;
    private readonly maxFieldSize: number;
    private readonly maxFields: number;
    private readonly maxHeaderSize: number;
    private readonly tempDir: string;
    private readonly ownedFiles = new Set<string>();
    private consumed = false;

    /**
     * Creates a streaming multipart parser for a declared boundary and a set of limits.
     * @param options - Boundary, limits and temporary directory used by the parser.
     * @throws { BodyError.Multipart } If the boundary is missing or too long.
     * @throws { RangeError } If a numeric limit is invalid.
     */
    public constructor(options: Multipart.Options) {
        const boundary = options.boundary;
        if (!boundary || boundary.trim() === '') throw new BodyError.Multipart('Missing multipart boundary');
        if (boundary.length > 200) throw new BodyError.Multipart('Multipart boundary is too long');
        this.boundary = Buffer.from(`--${boundary}`);
        this.maxBodySize = assertLimit(options.maxBodySize, 'Multipart maxBodySize');
        this.maxFiles = assertLimit(options.maxFiles ?? Multipart.DEFAULT_MAX_FILES, 'Multipart maxFiles', true);
        this.maxFileSize = assertLimit(options.maxFileSize ?? Multipart.DEFAULT_MAX_FILE_SIZE, 'Multipart maxFileSize');
        this.maxFieldSize = assertLimit(options.maxFieldSize ?? Multipart.DEFAULT_MAX_FIELD_SIZE, 'Multipart maxFieldSize');
        this.maxFields = assertLimit(options.maxFields ?? Multipart.DEFAULT_MAX_FIELDS, 'Multipart maxFields', true);
        this.maxHeaderSize = assertLimit(options.maxHeaderSize ?? Multipart.DEFAULT_MAX_HEADER_SIZE, 'Multipart maxHeaderSize');
        this.tempDir = options.tempDir;
    }

    /** Returns the temporary files created by this parser instance. **/
    public getOwnedFiles(): string[] { return [...this.ownedFiles]; }

    /**
     * Parses a multipart/form-data stream incrementally.
     * @param stream - The multipart bytes, split into arbitrary chunks.
     * @returns The grouped fields and disk-backed files.
     * @throws { BodyError.TooLarge } If the body exceeds the configured limit.
     * @throws { BodyError.Multipart } If the body is malformed or a part limit is exceeded.
     * @throws { BodyError.Storage } If a file cannot be written.
     *
     * @remarks
     * File parts are written to disk as they arrive; field values stay in memory up to
     * their configured limit. On failure, every file created by the parser is removed.
     */
    public async parse(stream: AsyncIterable<Buffer | Uint8Array | string>): Promise<MultipartBody> {
        if (this.consumed) throw new BodyError.State('Multipart parser already consumed');
        this.consumed = true;

        const content: Record<string, string[]> = {};
        const files: Record<string, MultipartFile[]> = {};
        const state: Multipart.ParserState = {
            buffer: Buffer.alloc(0),
            totalSize: 0,
            fileCount: 0,
            fieldCount: 0,
            current: null,
            done: false,
            preamble: true
        };

        const push = async (raw: Buffer | Uint8Array | string): Promise<void> => {
            const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            state.totalSize += chunk.length;
            if (state.totalSize > this.maxBodySize) throw new BodyError.TooLarge(this.maxBodySize);
            state.buffer = state.buffer.length === 0 ? chunk : Buffer.concat([state.buffer, chunk]);
            await drain();
        };

        const drain = async (): Promise<void> => {
            while (!state.done) {
                if (state.preamble) {
                    const progressed = await this.consumePreamble(state);
                    if (!progressed) return;
                    continue;
                }

                if (state.current === null) {
                    const progressed = await this.consumePartHeader(state);
                    if (!progressed) return;
                    continue;
                }

                const progressed = await this.consumePartBody(state, content, files);
                if (!progressed) return;
            }
        };

        try {
            for await (const raw of stream) {
                if (state.done) break;
                await push(raw);
            }
            if (!state.done) {
                await this.finishIncomplete(state);
            }
        } catch (error) {
            const active = state.current;
            state.current = null;
            if (active && active.kind === 'file') await this.abortFile(active);
            await this.cleanupOwned();
            throw Multipart.normalizeError(error);
        }

        return { mimeType: 'multipart/form-data', content, files };
    }

    /**
     * Locates and consumes the opening boundary before the first part.
     * @param state - Mutable parser state holding the pending buffer.
     * @returns `true` when the parser can continue with part headers.
     */
    private async consumePreamble(state: Multipart.ParserState): Promise<boolean> {
        const idx = state.buffer.indexOf(this.boundary);
        if (idx === -1) {
            state.buffer = Multipart.keepTail(state.buffer, this.boundary.length + 4);
            return false;
        }

        const after = idx + this.boundary.length;
        if (state.buffer.length < after + 2) {
            state.buffer = idx > 0 ? state.buffer.subarray(idx) : state.buffer;
            return false;
        }

        const suffix = Multipart.boundarySuffix(state.buffer, after);
        if (suffix === 'invalid') {
            state.buffer = state.buffer.subarray(idx + 1);
            return true;
        }
        if (suffix === 'need-more') {
            state.buffer = idx > 0 ? state.buffer.subarray(idx) : state.buffer;
            return false;
        }

        state.buffer = state.buffer.subarray(after);
        state.preamble = false;
        if (suffix === 'final') { state.done = true; return false; }
        state.buffer = Multipart.skipLineBreak(state.buffer);
        return true;
    }

    /**
     * Reads the headers of the next part and opens it as a field or a file.
     * @param state - Mutable parser state holding the pending buffer.
     * @returns `true` when the parser can continue with the part body.
     */
    private async consumePartHeader(state: Multipart.ParserState): Promise<boolean> {
        if (state.buffer.length < 2) return false;

        if (state.buffer[0] === 0x2D && state.buffer[1] === 0x2D) {
            const after = this.boundary.length;
            if (state.buffer.length >= after + 2 && state.buffer.subarray(0, after).equals(this.boundary)) {
                const suffix = Multipart.boundarySuffix(state.buffer, after);
                if (suffix === 'final') { state.done = true; return false; }
            }
            state.done = true;
            return false;
        }

        state.buffer = Multipart.skipLineBreak(state.buffer);

        const headerEnd = state.buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) {
            if (state.buffer.length > this.maxHeaderSize) {
                throw new BodyError.Multipart('Multipart headers are too large');
            }
            return false;
        }
        if (headerEnd > this.maxHeaderSize) {
            throw new BodyError.Multipart('Multipart headers are too large');
        }

        const headerText = state.buffer.subarray(0, headerEnd).toString('utf8');
        state.buffer = state.buffer.subarray(headerEnd + 4);
        state.current = await this.openPart(Multipart.parseHeaders(headerText), () => {
            state.fileCount++;
            if (state.fileCount > this.maxFiles) {
                throw new BodyError.Multipart(`Too many multipart files (max ${this.maxFiles})`);
            }
        }, () => {
            state.fieldCount++;
            if (state.fieldCount > this.maxFields) {
                throw new BodyError.Multipart(`Too many multipart fields (max ${this.maxFields})`);
            }
        });
        return true;
    }

    /**
     * Consumes the body of the current part until the next boundary is found.
     * @param state - Mutable parser state holding the pending buffer.
     * @param content - Field values grouped by name.
     * @param files - Uploaded files grouped by field name.
     * @returns `true` when more buffered data can be processed immediately.
     *
     * @remarks
     * When the boundary is not yet complete, the method flushes only the safe prefix and
     * keeps enough tail bytes to detect a boundary split across chunks.
     */
    private async consumePartBody(state: Multipart.ParserState, content: Record<string, string[]>, files: Record<string, MultipartFile[]>): Promise<boolean> {
        const current = state.current;
        if (current === null) return false;

        const marker = Buffer.concat([Buffer.from('\r\n'), this.boundary]);
        const idx = state.buffer.indexOf(marker);
        if (idx !== -1) {
            const after = idx + marker.length;
            if (state.buffer.length < after + 2) {
                if (idx > 0) {
                    await this.writePart(current, state.buffer.subarray(0, idx), false);
                    state.buffer = state.buffer.subarray(idx);
                }
                return false;
            }

            const suffix = Multipart.boundarySuffix(state.buffer, after);
            if (suffix === 'invalid') {
                // False positive: boundary-like bytes inside content.
                await this.writePart(current, state.buffer.subarray(0, idx + 1), false);
                state.buffer = state.buffer.subarray(idx + 1);
                return true;
            }
            if (suffix === 'need-more') {
                if (idx > 0) {
                    await this.writePart(current, state.buffer.subarray(0, idx), false);
                    state.buffer = state.buffer.subarray(idx);
                }
                return false;
            }

            await this.writePart(current, state.buffer.subarray(0, idx), true);
            await this.closePart(current, content, files);
            state.current = null;
            state.buffer = state.buffer.subarray(after);
            if (suffix === 'final') { state.done = true; return false; }
            state.buffer = Multipart.skipLineBreak(state.buffer);
            return true;
        }

        const safe = state.buffer.length - (marker.length + 4);
        if (safe <= 0) return false;
        await this.writePart(current, state.buffer.subarray(0, safe), false);
        state.buffer = state.buffer.subarray(safe);
        return true;
    }

    /**
     * Verifies that the stream ended with a closing boundary.
     * @param state - Final parser state after the input stream ended.
     * @throws { BodyError.Multipart } If the closing boundary is missing.
     */
    private async finishIncomplete(state: Multipart.ParserState): Promise<void> {
        const current = state.current;
        if (current !== null) {
            state.current = null;
            if (current.kind === 'file') await this.abortFile(current);
            throw new BodyError.Multipart('Malformed multipart body: missing closing boundary');
        }
        await this.consumePreambleOrDrainEnd(state);
        if (state.done) return;
        const message = state.preamble
            ? 'Malformed multipart body: boundary not found'
            : 'Malformed multipart body: missing closing boundary';
        throw new BodyError.Multipart(message);
    }

    /**
     * Runs one last drain pass over data left buffered when the stream ended.
     * @param state - Final parser state after the input stream ended.
     */
    private async consumePreambleOrDrainEnd(state: Multipart.ParserState): Promise<void> {
        if (state.preamble) { await this.consumePreamble(state); return; }
        if (state.current === null) await this.consumePartHeader(state);
    }

    /**
     * Opens a field or a disk-backed file for the parsed part headers.
     * @param info - Parsed part name, filename and MIME type.
     * @param onFile - Callback invoked before a file part is opened.
     * @param onField - Callback invoked before a field part is opened.
     * @returns The open part state.
     * @throws { BodyError.Multipart } If a part limit is exceeded.
     * @throws { BodyError.Storage } If the temporary file cannot be created.
     */
    private async openPart(info: Multipart.PartInfo, onFile: () => void, onField: () => void): Promise<Multipart.CurrentPart> {
        if (info.filename !== null) {
            onFile();
            const filePath = this.createTempPath(Multipart.safeName(info.filename));
            this.ownedFiles.add(filePath);
            await File.ensureDir(Path.dirname(filePath));
            const ws = createWriteStream(filePath, { flags: 'wx' });
            await waitOpen(ws);
            return { kind: 'file', info, path: filePath, ws, size: 0 };
        }
        onField();
        return { kind: 'field', info, chunks: [], size: 0 };
    }

    /**
     * Writes a chunk to the current part and enforces its individual limit.
     * @param part - Current file or field part.
     * @param chunk - Bytes to write.
     * @param _final - Whether the chunk is the last one of the part.
     * @throws { BodyError.Multipart } If the part exceeds its configured limit.
     */
    private async writePart(part: Multipart.CurrentPart, chunk: Buffer, _final: boolean): Promise<void> {
        if (chunk.length === 0) return;
        if (part.kind === 'file') {
            part.size += chunk.length;
            if (part.size > this.maxFileSize) throw new BodyError.Multipart(`Multipart file is too large (max ${this.maxFileSize} bytes)`);
            await writeChunk(part.ws, chunk);
            return;
        }
        part.size += chunk.length;
        if (part.size > this.maxFieldSize) throw new BodyError.Multipart(`Multipart field is too large (max ${this.maxFieldSize} bytes)`);
        part.chunks.push(chunk);
    }

    /**
     * Finalizes a part and appends it to the grouped result.
     * @param part - Current file or field part.
     * @param content - Field values grouped by name.
     * @param files - Uploaded files grouped by field name.
     */
    private async closePart(part: Multipart.CurrentPart, content: Record<string, string[]>, files: Record<string, MultipartFile[]>): Promise<void> {
        if (part.kind === 'file') {
            await closeStream(part.ws);
            const entries = files[part.info.name] ?? (files[part.info.name] = []);
            entries.push({
                name: Multipart.safeName(part.info.filename ?? 'file'),
                fieldName: part.info.name,
                size: part.size,
                mimeType: part.info.mimeType ?? 'application/octet-stream',
                path: part.path
            });
            return;
        }
        const values = content[part.info.name] ?? (content[part.info.name] = []);
        values.push(Buffer.concat(part.chunks).toString('utf8'));
    }

    /**
     * Destroys the stream of an incomplete file part and removes its temporary file.
     * @param part - File part being aborted.
     */
    private async abortFile(part: Multipart.FilePart): Promise<void> {
        await destroyStream(part.ws);
        await File.remove(part.path).catch(() => {});
    }

    /** Removes every temporary file created by this parser instance. **/
    private async cleanupOwned(): Promise<void> {
        for (const filePath of this.ownedFiles) await File.remove(filePath).catch(() => {});
        this.ownedFiles.clear();
    }

    /**
     * Builds a collision-free temporary path inside the parser directory.
     * @param filename - Sanitized original filename used as a readable suffix.
     * @returns An absolute temporary path.
     */
    private createTempPath(filename: string): string {
        const safe = filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'upload';
        return Path.join(this.tempDir, `${process.pid}-${randomUUID()}-${safe}`);
    }

    /**
     * Parses the headers of a single multipart part.
     * @param text - Header block without the separating blank line.
     * @returns The field name, filename and MIME type.
     * @throws { BodyError.Multipart } If the part has no name.
     */
    private static parseHeaders(text: string): Multipart.PartInfo {
        const lines = text.split(/\r?\n/);
        let name: string | null = null;
        let filename: string | null = null;
        let mimeType: string | null = null;
        for (const line of lines) {
            const idx = line.indexOf(':');
            if (idx === -1) continue;
            const key = line.slice(0, idx).trim().toLowerCase();
            const value = line.slice(idx + 1).trim();
            if (key === 'content-disposition') {
                const nameMatch = value.match(/name="([^"]*)"/i) ?? value.match(/name=([^;]+)/i);
                const fileMatch = value.match(/filename="([^"]*)"/i) ?? value.match(/filename=([^;]+)/i);
                name = nameMatch ? nameMatch[1] : null;
                filename = fileMatch ? fileMatch[1] : null;
            } else if (key === 'content-type') {
                mimeType = value.split(';', 1)[0].trim() || null;
            }
        }
        if (!name) throw new BodyError.Multipart('Multipart part is missing name');
        return { name, filename, mimeType };
    }

    /**
     * Classifies the bytes that follow a boundary marker.
     * @param buffer - Buffer containing the boundary.
     * @param afterBoundary - Offset immediately after the marker.
     * @returns Whether the boundary closes the body, starts another part, needs more bytes or is invalid.
     */
    private static boundarySuffix(buffer: Buffer, afterBoundary: number): Multipart.BoundarySuffix {
        if (buffer.length < afterBoundary + 2) return 'need-more';
        const s1 = buffer[afterBoundary];
        const s2 = buffer[afterBoundary + 1];
        if (s1 === 0x2D && s2 === 0x2D) return 'final';
        if (s1 === 0x0D && s2 === 0x0A) return 'next';
        if (s1 === 0x0A) return 'next';
        return 'invalid';
    }

    /**
     * Removes a leading CRLF or LF from a buffer.
     * @param buffer - Buffer to inspect.
     * @returns The buffer without the leading line break.
     */
    private static skipLineBreak(buffer: Buffer): Buffer {
        if (buffer.length >= 2 && buffer[0] === 0x0D && buffer[1] === 0x0A) return buffer.subarray(2);
        if (buffer.length >= 1 && buffer[0] === 0x0A) return buffer.subarray(1);
        return buffer;
    }

    /**
     * Keeps only the last bytes of a buffer.
     * @param buffer - Buffer to trim.
     * @param size - Number of trailing bytes to keep.
     * @returns The original buffer or its trailing slice.
     */
    private static keepTail(buffer: Buffer, size: number): Buffer {
        if (buffer.length <= size) return buffer;
        return buffer.subarray(buffer.length - size);
    }

    /**
     * Reduces a client filename to a safe basename.
     * @param name - Original filename provided by the client.
     * @returns A basename without path segments or control characters.
     */
    private static safeName(name: string): string {
        const base = name.replace(/\\+/g, '/').split('/').pop() ?? 'file';
        const cleaned = base.replace(/[\x00-\x1F\x7F]/g, '').trim();
        return cleaned.slice(0, 255) || 'file';
    }

    /**
     * Normalizes parser failures into the `BodyError` hierarchy.
     * @param error - Error caught while parsing or storing a part.
     * @returns A `BodyError` instance suitable for the HTTP layer.
     */
    private static normalizeError(error: unknown): Error {
        if (error instanceof BodyError) return error;
        if (BodyError.isErrno(error) && (error.code === 'ENOENT' || error.code === 'EACCES' || error.code === 'ENOSPC')) {
            return new BodyError.Storage('Failed to store multipart file', { cause: error });
        }
        return new BodyError.Multipart('Failed to parse multipart body', { cause: error instanceof Error ? error : undefined });
    }
}

export namespace Multipart {
    export interface Options {
        /** Boundary declared by the `Content-Type` header, without the leading `--`. */
        boundary: string;
        /** Maximum number of bytes accepted for the whole multipart body. */
        maxBodySize: number;
        /** Maximum number of file parts. */
        maxFiles?: number;
        /** Maximum number of bytes per file part. */
        maxFileSize?: number;
        /** Maximum number of bytes per field value. */
        maxFieldSize?: number;
        /** Maximum number of field parts. */
        maxFields?: number;
        /** Maximum number of bytes accepted for a part header block. */
        maxHeaderSize?: number;
        /** Directory where file parts are stored. */
        tempDir: string;
    }

    export interface ParserState {
        /** Bytes received but not yet consumed. */
        buffer: Buffer;
        /** Total bytes received across the body. */
        totalSize: number;
        /** Number of file parts opened so far. */
        fileCount: number;
        /** Number of field parts opened so far. */
        fieldCount: number;
        /** Part currently receiving bytes, if any. */
        current: CurrentPart | null;
        /** Whether the closing boundary has been consumed. */
        done: boolean;
        /** Whether the opening boundary has not been consumed yet. */
        preamble: boolean;
    }

    export interface PartInfo {
        /** Form field name. */
        name: string;
        /** Client filename, or `null` for a plain field. */
        filename: string | null;
        /** Declared part MIME type. */
        mimeType: string | null;
    }

    export interface FieldPart {
        kind: 'field';
        /** Parsed part headers. */
        info: PartInfo;
        /** Buffered value chunks. */
        chunks: Buffer[];
        /** Bytes buffered so far. */
        size: number;
    }

    export interface FilePart {
        kind: 'file';
        /** Parsed part headers. */
        info: PartInfo;
        /** Temporary file path. */
        path: string;
        /** Write stream of the temporary file. */
        ws: WriteStream;
        /** Bytes written so far. */
        size: number;
    }

    export type CurrentPart = FieldPart | FilePart;

    export type BoundarySuffix = 'final' | 'next' | 'need-more' | 'invalid';
}

export default Multipart;
