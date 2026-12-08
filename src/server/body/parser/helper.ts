/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Provides shared stream and limit helpers for the request body subsystem.
 * @license Apache-2.0
 */

import type { WriteStream } from 'node:fs';

import BodyError from '../BodyErrors.js';

/**
 * Writes a chunk to a file stream, waiting for drain when needed.
 * @param stream - Destination write stream.
 * @param chunk - Bytes to write.
 * @throws { BodyError.Storage } If the stream is closed or fails.
 */
export async function writeChunk(stream: WriteStream, chunk: Buffer): Promise<void> {
    if (stream.destroyed) throw new BodyError.Storage('File stream is closed');
    if (stream.write(chunk)) return;
    await new Promise<void>((resolve, reject) => {
        const onDrain = () => { cleanup(); resolve(); };
        const onError = (error: Error) => { cleanup(); reject(error); };
        const onClose = () => { cleanup(); reject(new BodyError.Storage('File stream closed before drain')); };
        const cleanup = () => {
            stream.off('drain', onDrain);
            stream.off('error', onError);
            stream.off('close', onClose);
        };
        stream.on('drain', onDrain);
        stream.on('error', onError);
        stream.on('close', onClose);
    });
}

/**
 * Ends a file stream and waits for it to close.
 * @param stream - Write stream to finish.
 */
export async function closeStream(stream: WriteStream): Promise<void> {
    if (stream.destroyed || stream.closed) {
        await onceClose(stream);
        return;
    }
    await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => { cleanup(); reject(error); };
        const cleanup = () => {
            stream.off('error', onError);
        };
        stream.on('error', onError);
        stream.end(() => { cleanup(); resolve(); });
    });
}

/**
 * Waits for a newly created write stream to open.
 * @param stream - Write stream that may still be pending.
 */
export async function waitOpen(stream: WriteStream): Promise<void> {
    if (!stream.pending) return;
    await new Promise<void>((resolve, reject) => {
        const onOpen = () => { cleanup(); resolve(); };
        const onError = (error: Error) => { cleanup(); reject(error); };
        const cleanup = () => {
            stream.off('open', onOpen);
            stream.off('error', onError);
        };
        stream.on('open', onOpen);
        stream.on('error', onError);
    });
}

/**
 * Destroys a write stream and waits for it to close.
 * @param stream - Write stream to destroy.
 */
export async function destroyStream(stream: WriteStream): Promise<void> {
    if (stream.destroyed) {
        await onceClose(stream);
        return;
    }
    const closed = onceClose(stream);
    stream.destroy();
    await closed;
}

/**
 * Resolves when a write stream has closed.
 * @param stream - Write stream to observe.
 */
async function onceClose(stream: WriteStream): Promise<void> {
    if (stream.closed) return;
    await new Promise<void>((resolve) => stream.once('close', () => resolve()));
}

/**
 * Validates a numeric limit declared by configuration.
 * @param value - Value to validate.
 * @param name - Limit name used in the error message.
 * @param integer - Whether the value must be an integer.
 * @returns The validated value.
 * @throws { RangeError } If the value is not a non-negative finite number (or integer).
 */
export function assertLimit(value: number, name: string, integer: boolean = false): number {
    if (!Number.isFinite(value) || value < 0 || (integer && !Number.isInteger(value))) {
        throw new RangeError(`${name} must be a non-negative ${integer ? 'integer' : 'finite number'}`);
    }
    return value;
}
