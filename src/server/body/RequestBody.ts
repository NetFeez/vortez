/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Manages HTTP request body acquisition, storage and parsing for `Vortez`.
 * @license Apache-2.0
 */

import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import type { WriteStream } from 'node:fs';
import type HTTP from 'node:http';

import { File, Path } from '@netfeez/common-node';

import BodyParser from './BodyParser.js';
import Multipart from './parser/Multipart.js';
import BodyError from './BodyErrors.js';
import { assertLimit, closeStream, destroyStream, waitOpen, writeChunk } from './parser/helper.js';
import type { BodyState, BodyStorageMode, MultipartBody, MultipartFile } from './BodyState.js';

export type { BodyState, BodyStorageMode, MultipartBody, MultipartFile } from './BodyState.js';

export class RequestBody implements PromiseLike<RequestBody.Body> {
    public static readonly DEFAULT_MAX_SIZE = 500 * 1024 * 1024;
    public static readonly DEFAULT_AUTO_DISK_THRESHOLD = 2 * 1024 * 1024;
    private static readonly DEFAULT_MAX_MULTIPART_FILES = 20;
    private static readonly DEFAULT_MAX_MULTIPART_FILE_SIZE = 100 * 1024 * 1024;
    private static readonly DEFAULT_MAX_MULTIPART_FIELD_SIZE = 1024 * 1024;
    private static readonly DEFAULT_MAX_MULTIPART_FIELDS = 100;

    private readonly httpRequest: HTTP.IncomingMessage;
    private readonly headers: HTTP.IncomingHttpHeaders;
    private readonly parser: BodyParser = new BodyParser();

    private vMaxSize: number = RequestBody.DEFAULT_MAX_SIZE;
    private vAllowedMimes: string[] | null = null;
    private vStorageMode: BodyStorageMode = 'memory';
    private vAutoDiskThreshold: number = RequestBody.DEFAULT_AUTO_DISK_THRESHOLD;
    private vMaxMultipartFiles: number = RequestBody.DEFAULT_MAX_MULTIPART_FILES;
    private vMaxMultipartFileSize: number = RequestBody.DEFAULT_MAX_MULTIPART_FILE_SIZE;
    private vMaxMultipartFieldSize: number = RequestBody.DEFAULT_MAX_MULTIPART_FIELD_SIZE;
    private vMaxMultipartFields: number = RequestBody.DEFAULT_MAX_MULTIPART_FIELDS;

    private vConsumed: boolean = false;
    private vConfiguredLocked: boolean = false;
    private vAcquisition: Promise<void> | null = null;
    private vTmp: Promise<string> | null = null;
    private vBuffer: Buffer | null = null;
    private vFilePath: string | null = null;
    private vTmpPath: string | null = null;
    private vSize: number = 0;
    private vParsed: boolean = false;
    private vModified: boolean = false;
    private vParseResult: RequestBody.Body | null = null;
    private vParseError: { value: unknown } | null = null;
    private vParsing: Promise<RequestBody.Body> | null = null;
    private readonly vOwnedTempFiles = new Set<string>();
    private readonly vOwnedTempDirs = new Set<string>();

    /**
     * Creates the body facade for an incoming request.
     * @param httpRequest - Request whose stream carries the body.
     * @param headers - Headers used for content length, MIME type and boundary detection.
     */
    public constructor(httpRequest: HTTP.IncomingMessage, headers: HTTP.IncomingHttpHeaders = httpRequest.headers) {
        this.httpRequest = httpRequest;
        this.headers = headers;
    }

    /**
     * Returns a snapshot of the current body lifecycle.
     * @returns A read-only view of the acquisition, storage and parse state.
     */
    public get state(): Readonly<BodyState> {
        return {
            source: 'http',
            storage: this.vFilePath !== null || this.vTmpPath !== null ? 'disk' : (this.vBuffer ? 'memory' : 'none'),
            consumed: this.vConsumed,
            parsed: this.vParsed,
            modified: this.vModified,
            size: this.vSize
        };
    }

    /**
     * Configures the maximum allowed request body size in bytes. Default is 500MB.
     * @param size - Maximum allowed request body size in bytes.
     * @returns `this` for chaining.
     * @throws { BodyError.State } If the body has already been consumed or configured.
     * @throws { RangeError } If the size is not a non-negative finite number.
     */
    public max(size: number): this {
        this.assertConfigurable();
        this.vMaxSize = assertLimit(size, 'Body max size');
        return this;
    }

    /**
     * Configures the MIME types allowed for the request body. An empty or invalid list is rejected
     * instead of silently disabling validation.
     * @param types - Allowed MIME types.
     * @returns `this` for chaining.
     * @throws { BodyError.State } If the body has already been consumed or configured.
     * @throws { TypeError } If no valid MIME type is provided.
     */
    public mime(...types: string[]): this {
        this.assertConfigurable();
        if (types.length === 0) throw new TypeError('At least one MIME type is required');

        const allowed: string[] = [];
        for (const type of types) {
            const normalized = RequestBody.normalizeMime(type);
            if (normalized === null) throw new TypeError(`Invalid MIME type: "${type}"`);
            allowed.push(normalized);
        }
        this.vAllowedMimes = allowed;
        return this;
    }

    /**
     * Configures the storage mode for the request body. Default is 'memory'.
     * @param mode - Storage mode: 'memory', 'disk', or 'auto'.
     * @returns `this` for chaining.
     * @throws { BodyError.State } If the body has already been consumed or configured.
     */
    public storage(mode: BodyStorageMode): this {
        this.assertConfigurable();
        if (mode !== 'memory' && mode !== 'disk' && mode !== 'auto') throw new TypeError(`Invalid storage mode: "${String(mode)}"`);
        this.vStorageMode = mode;
        return this;
    }

    /**
     * Configures multipart limits. Applies when parsing multipart/form-data bodies.
     * @param options - Multipart limits.
     * @returns `this` for chaining.
     * @throws { BodyError.State } If the body has already been consumed or configured.
     * @throws { RangeError } If any of the options are invalid.
     */
    public multipart(options: RequestBody.MultipartOptions): this {
        this.assertConfigurable();
        if (options.maxFiles     !== undefined) this.vMaxMultipartFiles = assertLimit(options.maxFiles, 'Body multipart maxFiles', true);
        if (options.maxFileSize  !== undefined) this.vMaxMultipartFileSize = assertLimit(options.maxFileSize, 'Body multipart maxFileSize');
        if (options.maxFieldSize !== undefined) this.vMaxMultipartFieldSize = assertLimit(options.maxFieldSize, 'Body multipart maxFieldSize');
        if (options.maxFields    !== undefined) this.vMaxMultipartFields = assertLimit(options.maxFields, 'Body multipart maxFields', true);
        return this;
    }

    /**
     * Acquires the request body and returns it as a Buffer. If the body is already stored on disk,
     * it will be read into memory once and reused.
     * @returns A Promise that resolves to a Buffer containing the request body.
     * @throws { BodyError.Consumed } If the body has already been consumed and no reusable representation is available.
     * @throws { BodyError.TooLarge } If the body exceeds the configured maximum size.
     * @throws { BodyError.Aborted } If the request body stream is aborted or encounters an error.
     * @throws { BodyError.MimeType } If the body MIME type is not allowed.
     * @throws { BodyError.Storage } If there is an error reading or storing the body.
     */
    public async get(): Promise<Buffer> {
        await this.ensureAcquired('memory');
        const buffer = this.vBuffer;
        if (buffer) return Buffer.from(buffer);
        const filePath = this.currentFilePath();
        if (!filePath) return Buffer.alloc(0);
        const stored = await File.read(filePath, { encoding: null });
        this.vBuffer = stored;
        return Buffer.from(stored);
    }

    /** Alias for `get()`. */
    public async buffer(): Promise<Buffer> { return this.get(); }
    /** Alias for `get()`. */
    public async bytes(): Promise<Buffer> { return this.get(); }

    /**
     * Acquires the request body and returns a temporary file path containing the body. The same
     * owned path is returned on subsequent calls. An application-owned file created by `save()`
     * is never replaced: a temporary copy is created and the saved file keeps its ownership.
     * @returns A Promise that resolves to a string containing the temporary file path.
     * @throws { BodyError.Consumed } If the body has already been consumed and no reusable representation is available.
     */
    public async tmp(): Promise<string> {
        await this.ensureAcquired('disk');
        const tempPath = this.vTmpPath;
        if (tempPath) return tempPath;
        if (this.vTmp) return this.vTmp;
        const materialize = this.materializeTemp().finally(() => { this.vTmp = null; });
        this.vTmp = materialize;
        return materialize;
    }

    /**
     * Saves the request body to a specified file path. If the body is still available as the
     * original HTTP stream, it is piped directly to the target without materializing a buffer.
     * The target file must not already exist. The saved file belongs to the application.
     * @param path - The path to save the request body to.
     * @returns A Promise that resolves to a string containing the saved file path.
     * @throws { BodyError.Consumed } If the body has already been consumed and no reusable representation is available.
     * @throws { BodyError.Storage } If there is an error saving the request body to the specified path.
     */
    public async save(path: string): Promise<string> {
        const target = Path.resolve(path);
        if (this.vFilePath === target) return target;
        await File.ensureDir(Path.dirname(target));
        if (!this.hasRepresentation()) {
            if (this.vAcquisition) await this.vAcquisition;
            if (!this.hasRepresentation()) {
                if (this.vConsumed) throw new BodyError.Consumed('Request body has already been consumed and no reusable representation is available');
                const acquire = this.acquireToTarget(target).finally(() => { this.vAcquisition = null; });
                this.vAcquisition = acquire;
                await acquire;
                return target;
            }
        }
        await this.copyRepresentationTo(target);
        if (this.vOwnedTempFiles.delete(target) && this.vTmpPath === target) this.vTmpPath = null;
        this.vFilePath = target;
        return target;
    }

    /**
     * Acquires the request body and returns it as a UTF-8 string.
     * @param encoding - The character encoding to use when converting the body to a string. Default is 'utf-8'.
     * @returns A Promise that resolves to a string containing the request body.
     */
    public async text(encoding: BufferEncoding = 'utf-8'): Promise<string> {
        const buffer = await this.get();
        return buffer.toString(encoding);
    }

    /**
     * Acquires the request body and returns it as a JSON value.
     * @returns A Promise that resolves to the parsed JSON value.
     * @throws { BodyError.Parse } If there is an error parsing the request body as JSON.
     */
    public async json<T = unknown>(): Promise<T> {
        const text = await this.text();
        try { return JSON.parse(text) as T; }
        catch (error) {
            if (!(error instanceof Error)) throw new BodyError.Parse('Failed to parse JSON body: Unknown error');
            throw new BodyError.Parse('Failed to parse JSON body', { cause: error });
        }
    }

    /**
     * Acquires the request body and returns it as a form object. Multipart and URL-encoded
     * forms are both supported and remain discriminated by `mimeType`.
     * @param options - The options for parsing the form data.
     * @returns A Promise that resolves to a form data object containing the request body.
     * @throws { BodyError.Parse } If the body is not a form or cannot be parsed.
     */
    public async form(options: RequestBody.MultipartOptions = {}): Promise<BodyParser.Body.Mimes.UrlEncoded | MultipartBody> {
        if (Object.keys(options).length > 0) this.multipart(options);
        const parsed = await this.parse();
        if (parsed.mimeType === 'application/x-www-form-urlencoded' || parsed.mimeType === 'multipart/form-data') return parsed;
        throw new BodyError.Parse(`Request body is not a form: ${parsed.mimeType}`);
    }

    /**
     * Parses the request body and returns the parsed result. Results are cached and shared
     * between concurrent callers.
     * @returns A Promise that resolves to the parsed body.
     * @throws { BodyError.Consumed } If the body has already been consumed and no reusable representation is available.
     * @throws { BodyError.Parse } If there is an error parsing the request body.
     */
    public async parse(): Promise<RequestBody.Body> {
        if (this.vParseResult) return this.vParseResult;
        if (this.vParseError) throw this.vParseError.value;
        if (this.vParsing) return this.vParsing;

        const parsing = this.runParse()
            .catch((error: unknown) => {
                this.vParseError = { value: error };
                throw error;
            })
            .finally(() => { this.vParsing = null; });
        this.vParsing = parsing;
        return parsing;
    }

    /**
     * Processes the request body using the provided processor. The processor receives a
     * `Readable` and an abort-aware context; it owns the stream for the duration of the call.
     * @param processor - The function to process the request body.
     * @returns A Promise that resolves to the result of the processing.
     * @throws { BodyError.Consumed } If the body has already been consumed and no reusable representation is available.
     * @throws { BodyError.TooLarge } If the body exceeds the configured maximum size.
     */
    public async process<T>(processor: (stream: Readable, context: RequestBody.ProcessContext) => T | Promise<T>): Promise<T> {
        this.validateMime();
        if (this.vAcquisition) await this.vAcquisition;
        const filePath = this.currentFilePath();
        if (filePath) {
            const { context, dispose } = this.createContext(false);
            const stream = createReadStream(filePath);
            const onAbort = () => stream.destroy(RequestBody.abortReason(context.signal.reason));
            context.signal.addEventListener('abort', onAbort, { once: true });
            try { return await processor(stream, context); }
            finally {
                context.signal.removeEventListener('abort', onAbort);
                stream.destroy();
                dispose();
            }
        }

        const buffer = this.vBuffer;
        if (buffer) {
            const { context, dispose } = this.createContext(false);
            try { return await processor(Readable.from(buffer), context); }
            finally { dispose(); }
        }
        if (this.vConsumed) throw new BodyError.Consumed('Request body stream has already been consumed');
        const contentLength = this.getContentLength();
        if (contentLength !== null && contentLength > this.vMaxSize) {
            this.markConsumed();
            this.stopReceiving();
            throw new BodyError.TooLarge(this.vMaxSize);
        }

        this.markConsumed();
        this.vSize = 0;

        const { context, dispose } = this.createContext(true);
        const source = Readable.from(this.createLimitedHttpIterable());
        let failed = false;
        try {
            const result = await processor(source, context);
            if (this.vSize === 0 && contentLength !== null && this.httpRequest.complete) this.vSize = contentLength;
            return result;
        } catch (error) {
            failed = true;
            throw error;
        } finally {
            dispose();
            source.destroy();
            if (!failed && !this.httpRequest.readableEnded && !this.httpRequest.destroyed) this.httpRequest.destroy();
        }
    }

    /**
     * Compatibility: `await request.body` returns the parsed body (legacy behavior).
     * @param onfulfilled - Callback invoked with the parsed body.
     * @param onrejected - Callback invoked when parsing fails.
     * @returns The promise returned by `parse().then()`.
     */
    public then<TResult1 = RequestBody.Body, TResult2 = never>(
        onfulfilled?: ((value: RequestBody.Body) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ): Promise<TResult1 | TResult2> { return this.parse().then(onfulfilled, onrejected); }

    /**
     * Removes the temporary files and directories owned by this body. In-flight acquisition,
     * parsing and temporary materialization are stopped and awaited before removal, and any
     * parse result that pointed at owned files is invalidated. Application-owned files created
     * by `save()` are preserved. Every removal is attempted; failures are reported together so
     * the transport layer can log them.
     * @throws { AggregateError } If one or more owned resources could not be removed.
     */
    public async cleanup(): Promise<void> {
        if ((this.vAcquisition || this.vParsing) && !this.httpRequest.readableEnded && !this.httpRequest.destroyed) {
            this.httpRequest.destroy();
        }
        const pending: Array<Promise<unknown>> = [];
        if (this.vAcquisition) pending.push(this.vAcquisition);
        if (this.vParsing) pending.push(this.vParsing);
        if (this.vTmp) pending.push(this.vTmp);
        await Promise.allSettled(pending);

        this.vParseResult = null;
        this.vParseError = null;
        this.vParsed = false;
        this.vTmpPath = null;

        const files = new Set(this.vOwnedTempFiles);
        this.vOwnedTempFiles.clear();
        const directories = [...this.vOwnedTempDirs];
        this.vOwnedTempDirs.clear();

        const failures: unknown[] = [];
        for (const filePath of files) { await File.remove(filePath).catch(error => { failures.push(error); }); }
        for (const tempDir of directories) { await File.remove(tempDir).catch(error => { failures.push(error); }); }
        if (failures.length > 0) throw new AggregateError(failures, 'Failed to clean up request body temporary files');
    }

    //
    // ====== acquisition ======
    //

    /**
     * Ensures that a reusable representation exists, sharing any in-flight acquisition.
     * @param prefer - Preferred representation when the body must be acquired now.
     */
    private async ensureAcquired(prefer: 'memory' | 'disk'): Promise<void> {
        if (this.hasRepresentation()) return;
        if (this.vAcquisition) {
            await this.vAcquisition;
            if (this.hasRepresentation()) return;
            throw new BodyError.Consumed('Request body has already been consumed and no reusable representation is available');
        }
        if (this.vConsumed) throw new BodyError.Consumed('Request body has already been consumed and no reusable representation is available');
        const acquire = this.acquireReusable(prefer).finally(() => { this.vAcquisition = null; });
        this.vAcquisition = acquire;
        await acquire;
    }

    /**
     * Acquires the HTTP source into the configured reusable representation.
     * @param prefer - Representation to use when the storage mode leaves the choice open.
     */
    private async acquireReusable(prefer: 'memory' | 'disk'): Promise<void> {
        this.validateMime();
        this.lockConfiguration();
        const contentLength = this.getContentLength();
        if (contentLength !== null && contentLength > this.vMaxSize) {
            this.markConsumed();
            this.stopReceiving();
            throw new BodyError.TooLarge(this.vMaxSize);
        }
        if (this.vStorageMode === 'disk' || prefer === 'disk') {
            const filePath = await this.readToOwnedFile();
            this.vTmpPath = filePath;
            this.vSize = (await File.stat(filePath)).size;
            return;
        }
        if (this.vStorageMode === 'memory') {
            const buffer = await this.readToBuffer();
            this.vBuffer = buffer;
            this.vSize = buffer.length;
            return;
        }
        if (contentLength !== null && contentLength <= this.vAutoDiskThreshold) {
            const buffer = await this.readToBuffer();
            this.vBuffer = buffer;
            this.vSize = buffer.length;
            return;
        }
        await this.readToMemoryOrDisk();
    }

    /**
     * Streams the HTTP source directly into an application-owned target file.
     * @param target - Resolved path that receives the body bytes.
     */
    private async acquireToTarget(target: string): Promise<void> {
        this.validateMime();
        this.lockConfiguration();
        const contentLength = this.getContentLength();
        if (contentLength !== null && contentLength > this.vMaxSize) {
            this.markConsumed();
            this.stopReceiving();
            throw new BodyError.TooLarge(this.vMaxSize);
        }
        const write = createWriteStream(target, { flags: 'wx' });
        let created = false;
        try {
            await waitOpen(write);
            created = true;
            this.markConsumed();
            await pipeline(Readable.from(this.createLimitedHttpIterable()), write);
        } catch (error) {
            this.stopReceiving();
            await destroyStream(write);
            if (created) await File.remove(target).catch(() => {});
            if (error instanceof BodyError) throw error;
            throw RequestBody.storageError(error, `Failed to save request body to ${target}`, `File already exists: ${target}`);
        }
        this.vFilePath = target;
        this.vSize = (await File.stat(target)).size;
    }

    /**
     * Copies the current reusable representation into a target file without overwriting.
     * @param target - Resolved path that receives a copy of the body.
     */
    private async copyRepresentationTo(target: string): Promise<void> {
        const filePath = this.currentFilePath();
        if (filePath) {
            if (filePath === target) return;
            await this.copyFile(filePath, target);
            return;
        }
        const buffer = this.vBuffer;
        if (buffer) {
            try { await File.write(target, buffer, { flag: 'wx' }); }
            catch (error) { throw RequestBody.storageError(error, `Failed to save request body to ${target}`, `File already exists: ${target}`); }
            return;
        }

        throw new BodyError.Consumed('Request body has already been consumed and no reusable representation is available');
    }

    //
    // ====== storage ======
    //

    /** Reads the HTTP source into a Buffer. */
    private async readToBuffer(): Promise<Buffer> {
        this.markConsumed();
        const chunks: Buffer[] = [];
        for await (const chunk of this.createLimitedHttpIterable()) chunks.push(chunk);
        return Buffer.concat(chunks);
    }

    /** Streams the HTTP source into an owned temporary file. */
    private async readToOwnedFile(): Promise<string> {
        const filePath = this.createTempPath();
        this.vOwnedTempFiles.add(filePath);
        await File.ensureDir(Path.dirname(filePath));

        const write = createWriteStream(filePath, { flags: 'wx' });
        let created = false;
        try {
            await waitOpen(write);
            created = true;
            this.markConsumed();
            await pipeline(Readable.from(this.createLimitedHttpIterable()), write);
        } catch (error) {
            this.stopReceiving();
            await destroyStream(write);
            if (created) await File.remove(filePath).catch(() => {});
            this.vOwnedTempFiles.delete(filePath);
            if (error instanceof BodyError) throw error;
            throw RequestBody.storageError(error, 'Failed to store request body on disk', `File already exists: ${filePath}`);
        }

        return filePath;
    }

    /** Reads the HTTP source and spills to disk once the auto threshold is crossed. */
    private async readToMemoryOrDisk(): Promise<void> {
        const chunks: Buffer[] = [];
        let size = 0;
        let filePath: string | null = null;
        let fileStream: WriteStream | null = null;
        let fileCreated = false;
        this.markConsumed();
        try {
            for await (const chunk of this.createLimitedHttpIterable()) {
                const buffer = Buffer.from(chunk);
                size += buffer.length;
                if (!fileStream && size > this.vAutoDiskThreshold) {
                    filePath = this.createTempPath();
                    this.vOwnedTempFiles.add(filePath);
                    await File.ensureDir(Path.dirname(filePath));
                    fileStream = createWriteStream(filePath, { flags: 'wx' });
                    await waitOpen(fileStream);
                    fileCreated = true;
                    for (const existing of chunks) await writeChunk(fileStream, existing);
                    chunks.length = 0;
                }
                if (fileStream) await writeChunk(fileStream, buffer);
                else chunks.push(buffer);
            }
            if (fileStream && filePath) {
                await closeStream(fileStream);
                this.vTmpPath = filePath;
                this.vSize = size;
                return;
            }
            this.vBuffer = Buffer.concat(chunks);
            this.vSize = size;
        } catch (error) {
            this.stopReceiving();
            if (fileStream) await destroyStream(fileStream);
            if (filePath) {
                if (fileCreated) await File.remove(filePath).catch(() => {});
                this.vOwnedTempFiles.delete(filePath);
            }
            if (error instanceof BodyError) throw error;
            throw RequestBody.storageError(error, 'Failed to store request body on disk');
        }
    }

    /** Materializes a temporary file when the current representation is reusable but not a temp file. */
    private async materializeTemp(): Promise<string> {
        const filePath = this.createTempPath();
        this.vOwnedTempFiles.add(filePath);
        await File.ensureDir(Path.dirname(filePath));
        try {
            const sourcePath = this.currentFilePath();
            const sourceBuffer = this.vBuffer;
            if (sourcePath) await this.copyFile(sourcePath, filePath);
            else if (sourceBuffer) await File.write(filePath, sourceBuffer, { flag: 'wx' });
            else throw new BodyError.Consumed('Request body has already been consumed and no reusable representation is available');
        } catch (error) {
            await File.remove(filePath).catch(() => {});
            this.vOwnedTempFiles.delete(filePath);
            if (error instanceof BodyError) throw error;
            throw RequestBody.storageError(error, 'Failed to store request body on disk', `File already exists: ${filePath}`);
        }
        this.vTmpPath = filePath;
        return filePath;
    }

    /** Creates a limited HTTP iterable that enforces the maximum body size and backpressure. */
    private async * createLimitedHttpIterable(): AsyncIterable<Buffer> {
        let size = 0;
        try {
            for await (const chunk of this.httpRequest) {
                const buffer = Buffer.from(chunk);
                size += buffer.length;
                if (size > this.vMaxSize) {
                    this.stopReceiving();
                    throw new BodyError.TooLarge(this.vMaxSize);
                }
                this.vSize = size;
                yield buffer;
            }
        } catch (error) {
            if (error instanceof BodyError) throw error;
            if (!this.httpRequest.destroyed) this.httpRequest.destroy();
            throw new BodyError.Aborted(error instanceof Error ? error.message : 'Request body stream aborted');
        }
    }

    //
    // ====== parsing ======
    //

    /** Runs the actual parse operation once per body. */
    private async runParse(): Promise<RequestBody.Body> {
        const contentType = this.getContentType();
        const mime = RequestBody.normalizeMime(contentType);
        if (mime === 'multipart/form-data') {
            const result = await this.parseMultipart(contentType);
            this.vParseResult = result;
            this.vParsed = true;
            return result;
        }
        const buffer = await this.get();
        const result = this.parser.parseBuffer(buffer, contentType);
        this.vParseResult = result;
        this.vParsed = true;
        return result;
    }

    /**
     * Parses a multipart/form-data body incrementally, streaming file parts to temp files.
     * @param contentType - Raw `Content-Type` header containing the boundary.
     */
    private async parseMultipart(contentType: string | null): Promise<MultipartBody> {
        this.validateMime();
        const boundary = RequestBody.extractBoundary(contentType);
        if (!boundary) throw new BodyError.Multipart('Missing multipart boundary');
        const tempDir = this.createTempDir();
        await File.ensureDir(tempDir);
        this.vOwnedTempDirs.add(tempDir);
        let parser: Multipart | null = null;
        try {
            const source = await this.createMultipartSource();
            parser = new Multipart({
                boundary,
                maxBodySize: this.vMaxSize,
                maxFiles: this.vMaxMultipartFiles,
                maxFileSize: this.vMaxMultipartFileSize,
                maxFieldSize: this.vMaxMultipartFieldSize,
                maxFields: this.vMaxMultipartFields,
                tempDir,
            });
            const result = await parser.parse(source);
            for (const files of Object.values(result.files)) {
                for (const file of files) this.vOwnedTempFiles.add(file.path);
            }
            return result;
        } catch (error) {
            if (parser) {
                for (const filePath of parser.getOwnedFiles()) await File.remove(filePath).catch(() => {});
            }
            await File.remove(tempDir).catch(() => {});
            this.vOwnedTempDirs.delete(tempDir);
            throw error;
        }
    }

    /** Creates the source for multipart parsing, reusing a representation when available. */
    private async createMultipartSource(): Promise<AsyncIterable<Buffer>> {
        if (this.vAcquisition) await this.vAcquisition;
        const filePath = this.currentFilePath();
        if (filePath) return createReadStream(filePath);
        const buffer = this.vBuffer;
        if (buffer) return Readable.from(buffer);
        if (this.vConsumed) throw new BodyError.Consumed('Request body has already been consumed and no reusable representation is available');
        const contentLength = this.getContentLength();
        if (contentLength !== null && contentLength > this.vMaxSize) {
            this.markConsumed();
            this.stopReceiving();
            throw new BodyError.TooLarge(this.vMaxSize);
        }
        this.lockConfiguration();
        this.markConsumed();
        this.vSize = 0;
        return this.createLimitedHttpIterable();
    }

    //
    // ====== context ======
    //

    /**
     * Creates a processing context. `watchHttp` is only enabled when processing the original
     * HTTP stream; file/buffer representations no longer depend on the request transport.
     * @param watchHttp - Whether the context must observe transport abort and close events.
     * @returns The context and a disposer that removes its listeners.
     */
    private createContext(watchHttp: boolean): { context: RequestBody.ProcessContext; dispose: () => void } {
        const controller = new AbortController();
        if (watchHttp && this.httpRequest.destroyed) {
            controller.abort(new BodyError.Aborted('Request body stream aborted'));
            return { context: this.buildContext(controller.signal, watchHttp), dispose: () => {} };
        }
        const abort = (reason: unknown) => { if (!controller.signal.aborted) controller.abort(reason); };
        const onAborted = () => abort(new BodyError.Aborted('Request body stream aborted'));
        const onError = (error: Error) => abort(new BodyError.Aborted(error.message));
        const onClose = () => {
            if (!this.httpRequest.complete) abort(new BodyError.Aborted('Request body stream aborted'));
        };
        if (watchHttp) {
            this.httpRequest.once('aborted', onAborted);
            this.httpRequest.once('error', onError);
            this.httpRequest.once('close', onClose);
        }
        const dispose = () => {
            this.httpRequest.off('aborted', onAborted);
            this.httpRequest.off('error', onError);
            this.httpRequest.off('close', onClose);
        };
        return { context: this.buildContext(controller.signal, watchHttp), dispose };
    }

    /**
     * Builds a processing context for the provided signal.
     * @param signal - Signal aborted when the transport or processing is cancelled.
     * @param watchHttp - Whether size must come from the declared content length.
     * @returns The public context handed to the processor.
     */
    private buildContext(signal: AbortSignal, watchHttp: boolean): RequestBody.ProcessContext {
        const contentLength = this.getContentLength();
        return {
            mimeType: RequestBody.normalizeMime(this.getContentType()),
            size: watchHttp ? (contentLength ?? undefined) : this.vSize,
            headers: { ...this.headers },
            signal
        };
    }

    //
    // ====== support ======
    //

    /** Returns whether a reusable representation exists. */
    private hasRepresentation(): boolean {
        return this.vBuffer !== null || this.vFilePath !== null || this.vTmpPath !== null;
    }

    /** Returns the file representation, preferring the application-owned path. */
    private currentFilePath(): string | null {
        return this.vFilePath ?? this.vTmpPath;
    }

    /** Pauses the HTTP source so an HTTP error can still be delivered. */
    private stopReceiving(): void {
        if (!this.httpRequest.destroyed) this.httpRequest.pause();
    }

    /** Locks configuration once acquisition begins. */
    private lockConfiguration(): void {
        this.vConfiguredLocked = true;
    }

    /** Marks the original HTTP source as no longer available. */
    private markConsumed(): void {
        this.vConsumed = true;
    }

    /** Validates the MIME type of the request body. */
    private validateMime(): void {
        const allowed = this.vAllowedMimes;
        if (!allowed || allowed.length === 0) return;

        const mime = RequestBody.normalizeMime(this.getContentType());
        if (mime && allowed.includes(mime)) return;
        throw new BodyError.MimeType(mime);
    }

    /** Asserts that the request body is still in a configurable state. */
    private assertConfigurable(): void {
        if (this.vConsumed || this.vConfiguredLocked || this.vAcquisition) {
            throw new BodyError.State('Request body cannot be configured after consumption has started');
        }
    }

    /** Gets the content length from the request headers. */
    private getContentLength(): number | null {
        const raw = this.headers['content-length'];
        const valueRaw = Array.isArray(raw) ? raw[0] : raw;
        if (typeof valueRaw !== 'string' || valueRaw.trim() === '') return null;
        const value = Number(valueRaw);
        if (!Number.isFinite(value) || value < 0) return null;
        return value;
    }

    /** Gets the content type from the request headers. */
    private getContentType(): string | null {
        const raw = this.headers['content-type'];
        const value = Array.isArray(raw) ? raw[0] : raw;
        return typeof value === 'string' ? value : null;
    }

    /** Creates a temporary file path owned by this body. */
    private createTempPath(): string {
        return Path.tmp('vortez-body', `${process.pid}-${randomUUID()}.bin`);
    }

    /** Creates a per-request temporary directory owned by this body. */
    private createTempDir(): string {
        return Path.tmp('vortez-body', `${process.pid}-${randomUUID()}`);
    }

    /**
     * Copies a file from a source to a target location without overwriting.
     * @param source - Existing file to copy.
     * @param target - Destination path that must not exist.
     */
    private async copyFile(source: string, target: string): Promise<void> {
        try { await File.copy(source, target, { recursive: false, errorOnExist: true, force: false }); }
        catch (error) { throw RequestBody.storageError(error, `Failed to save request body to ${target}`, `File already exists: ${target}`); }
    }

    /**
     * Normalizes a storage-layer error into a `BodyError.Storage`.
     * @param error - Error caught from the filesystem or a stream.
     * @param message - Message used when the error has no dedicated mapping.
     * @param existsMessage - Optional message used when the target already exists.
     * @returns A storage error that preserves the original cause.
     */
    private static storageError(error: unknown, message: string, existsMessage?: string): BodyError {
        if (error instanceof BodyError) return error;
        if (BodyError.isErrno(error) && error.code === 'EEXIST') {
            return new BodyError.Storage(existsMessage ?? 'File already exists', { cause: error });
        }
        return new BodyError.Storage(message, { cause: error instanceof Error ? error : undefined });
    }

    /**
     * Converts an unknown abort reason into an Error suitable for a stream.
     * @param reason - Reason reported by the abort controller or transport.
     * @returns An error that can be passed to `stream.destroy()`.
     */
    private static abortReason(reason: unknown): Error {
        if (reason instanceof Error) return reason;
        return new BodyError.Aborted(typeof reason === 'string' ? reason : 'Request body stream aborted');
    }

    /**
     * Normalizes a MIME type string.
     * @param value - Raw header value.
     * @returns The lowercase MIME type without parameters, or `null` when absent.
     */
    private static normalizeMime(value: string | null): string | null {
        if (!value) return null;
        const mime = value.split(';', 1)[0].trim().toLowerCase();
        return mime === '' ? null : mime;
    }

    /**
     * Extracts the boundary string from a multipart/form-data Content-Type header.
     * @param contentType - Raw `Content-Type` header value.
     * @returns The declared boundary, or `null` when missing.
     */
    private static extractBoundary(contentType: string | null): string | null {
        if (!contentType) return null;
        const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
        const value = (match?.[1] ?? match?.[2] ?? '').trim();
        return value === '' ? null : value;
    }
}

export namespace RequestBody {
    /** Context handed to a `process()` processor. */
    export interface ProcessContext {
        /** Normalized MIME type of the body, or `null` when absent. */
        mimeType: string | null;
        /** Declared or observed body size in bytes, when known. */
        size?: number;
        /** Request headers copied at processing time. */
        headers: HTTP.IncomingHttpHeaders;
        /** Signal aborted when the client or the processor cancels reception. */
        signal: AbortSignal;
    }

    /** Limits applied while parsing `multipart/form-data` bodies. */
    export interface MultipartOptions {
        /** Maximum number of file parts. */
        maxFiles?: number;
        /** Maximum number of bytes per file part. */
        maxFileSize?: number;
        /** Maximum number of bytes per field value. */
        maxFieldSize?: number;
        /** Maximum number of field parts. */
        maxFields?: number;
    }

    /** Parsed body shape for every supported MIME type. */
    export type Body = BodyParser.Body | MultipartBody;
}

export default RequestBody;
