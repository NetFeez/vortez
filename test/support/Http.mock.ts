/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Builds mock HTTP request/response objects for the test suites.
 * @license Apache-2.0
 */

import HTTP from 'node:http';
import { PassThrough } from 'node:stream';
import type { Socket } from 'node:net';

import vortez from '../../dist/Vortez.js';

import Duplex from './Duplex.mock.js';

export class HttpMock {
    /**
     * Creates an incoming message backed by a writable stream, optionally feeding body chunks.
     * @param options - Request method, URL, headers and body feeding options.
     * @returns The incoming message and its underlying stream.
     */
    public static incoming(options: HttpMock.IncomingOptions = {}): HttpMock.Incoming {
        const stream = new PassThrough();
        const incoming = stream as unknown as HTTP.IncomingMessage;

        incoming.method = options.method ?? 'GET';
        incoming.url = options.url ?? '/';
        incoming.headers = { host: 'localhost', ...(options.headers ?? {}) };
        incoming.httpVersion = '1.1';
        incoming.socket = { remoteAddress: '127.0.0.1' } as unknown as Socket;

        if (!options.noEnd) {
            queueMicrotask(() => {
                const chunks = options.chunks ?? (options.body !== undefined ? [options.body] : []);
                for (const chunk of chunks) stream.write(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
                stream.end();
            });
        }

        return { incoming, stream };
    }

    /**
     * Creates a request and response pair for router, rule and tracker tests.
     * @param options - Request method, URL and headers.
     * @returns The raw pair plus the `Vortez` request and response wrappers.
     */
    public static pair(options: HttpMock.PairOptions = {}): HttpMock.Pair {
        const incoming = new HTTP.IncomingMessage(new Duplex() as unknown as Socket);
        incoming.method = options.method ?? 'GET';
        incoming.url = options.url ?? '/';
        incoming.headers = { host: 'localhost', ...(options.headers ?? {}) };
        incoming.httpVersion = '1.1';

        const outgoing = new HTTP.ServerResponse(incoming);

        return {
            incoming,
            outgoing,
            request: new vortez.Request(incoming),
            response: new vortez.Response(outgoing),
        };
    }

    /**
     * Creates a `Vortez` request whose body is fed through a stream.
     * @param options - Request method, URL, headers and body feeding options.
     * @returns The request wrapper.
     */
    public static request(options: HttpMock.IncomingOptions = {}): vortez.Request {
        return new vortez.Request(HttpMock.incoming(options).incoming);
    }
}

export namespace HttpMock {
    export interface IncomingOptions {
        method?: string;
        url?: string;
        headers?: HTTP.IncomingHttpHeaders;
        body?: Buffer | string;
        chunks?: Array<Buffer | string>;
        noEnd?: boolean;
    }

    export interface PairOptions {
        method?: string;
        url?: string;
        headers?: HTTP.IncomingHttpHeaders;
    }

    export interface Incoming {
        incoming: HTTP.IncomingMessage;
        stream: PassThrough;
    }

    export interface Pair {
        incoming: HTTP.IncomingMessage;
        outgoing: HTTP.ServerResponse;
        request: vortez.Request;
        response: vortez.Response;
    }
}

export default HttpMock;
