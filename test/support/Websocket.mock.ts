/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Builds WebSocket pairs and parses raw handshake messages for the test suites.
 * @license Apache-2.0
 */

import type { IncomingHttpHeaders } from 'node:http';

import vortez from '../../dist/Vortez.js';

import TestSuite from '../TestSuite/TestSuite.js';
import Duplex from './Duplex.mock.js';
import HttpMock from './Http.mock.js';

export class WebsocketMock {
    /**
     * Creates a pair of connected duplex streams to simulate client-server communication.
     * The client_duplex represents the client's side, while server_duplex represents the server's side.
     */
    public static MockDuplexPair(): WebsocketMock.MockDuplexPair {
        const client_duplex = new Duplex();
        const server_duplex = new Duplex();
        client_duplex.connect(server_duplex);
        return { client_duplex, server_duplex };
    }

    /**
     * Creates a pair of WebSocket connections (client and server) using mock duplex streams to simulate the WebSocket handshake process.
     * 
     * @param options - Parameters to customize the WebSocket pair creation process.
     * @returns A promise that resolves with the client and server WebSocket instances once the handshake process is complete.
     */
    public static async WebSocketPair(options: WebsocketMock.WebSocketPairOptions = {}): Promise<WebsocketMock.WebSocketPair> {
        const {
            waitOpenDispatch = true,
            autoAcceptRequest = true,
            flushEvents = false,
            DuplexPair = WebsocketMock.MockDuplexPair(),
            FakeUrl = 'ws://localhost:8080'
        } = options;
        const { client_duplex, server_duplex } = DuplexPair;

        const request = vortez.WebSocket.Client.parseURL(FakeUrl);

        const receivedRequestPromise = TestSuite.Utils.awaitEvent<vortez.Request>((done: (v: vortez.Request) => void, fail: (e: Error) => void) => {
            server_duplex.once('data', chunk => {
                const httpRequestString: string = chunk.toString();
                const req = WebsocketMock.parseRequest(Buffer.from(httpRequestString, 'utf-8'));
                done(req);
            });
        }, 1000);

        const client = new vortez.WebSocket.Client(client_duplex, request);
        client.startHandshake();

        const receivedRequest = await receivedRequestPromise;
        const server = new vortez.WebSocket.Server(receivedRequest, server_duplex);

        if (autoAcceptRequest) await server.accept();
        if (!autoAcceptRequest && waitOpenDispatch) throw new Error('Cannot wait for open event dispatch when autoAcceptRequest is false');
        if (!waitOpenDispatch) return { client, server };

        return TestSuite.Utils.awaitEvent<WebsocketMock.WebSocketPair>((done: (v: WebsocketMock.WebSocketPair)=>void, fail: (e: Error)=>void) => {
            let opened = 0;
            const check = () => {
                opened++;
                if (opened === 2) {
                    client.offAllOnce('error');
                    server.offAllOnce('error');
                    done({ client, server });
                }
            };

            client.once('open', check);
            server.once('open', check);
            client.once('error', fail);
            server.once('error', fail);

            if (flushEvents) {
                server.flush();
                client.flush();
            }

        }, 500);
    }

    /**
     * Splits a raw HTTP request or response buffer into its header and body components.
     * 
     * @param data - The raw HTTP request or response data as a Buffer.
     * @returns An object containing the header as a Buffer and payload as a Buffer.
     */
    public static getMessageParts(data: Buffer): WebsocketMock.MessageParts {
        let headerEndIndex = data.indexOf('\r\n\r\n');
        let header: Buffer, payload: Buffer;
        if (headerEndIndex === -1) {
            headerEndIndex = data.length;
            payload = Buffer.alloc(0);
        } else {
            payload = data.subarray(headerEndIndex + 4);
        }
        header = data.subarray(0, headerEndIndex);
        return { header, payload };
    }

    /**
     * Parses raw HTTP request or response headers into structured key-value pairs.
     * 
     * @param header - The raw header buffer to be parsed.
     * @returns Parsed HTTP headers object.
     */
    public static parseHeaders(header: Buffer): IncomingHttpHeaders {
        const headerString = header.toString('utf-8');

        const headers: IncomingHttpHeaders = {};
        const headerLines = headerString.split('\r\n').slice(1);
        for (const line of headerLines) {
            if (line === '') break;
            if (/^[\t ]/.test(line)) {
                const lastKey = Object.keys(headers).slice(-1)[0];
                if (lastKey) headers[lastKey] += ' ' + line.trim();
            } else {
                const colonIndex = line.indexOf(':');
                const key = line.slice(0, colonIndex).trim().toLowerCase();
                const value = line.slice(colonIndex + 1).trim();
                headers[key] = value;
            }
        }
        return headers;
    }

    /**
     * Parses the payload of an HTTP request or response.
     * 
     * @param payload - Raw payload Buffer.
     * @param header - Optional headers for content-type detection.
     * @returns Structured body object.
     */
    public static parseBody(payload: Buffer, header?: IncomingHttpHeaders): WebsocketMock.Body {
        if (!payload) return { payload: Buffer.alloc(0), size: 0 };
        const size = payload.length;
        const mimetype = header?.['content-type'];
        return { payload, size, mimetype };
    }

    /**
     * Parses a raw HTTP request string into a structured Request object.
     * 
     * @param httpRequest - The raw HTTP request buffer.
     * @returns Parsed Request object.
     */
    public static parseRequest(httpRequest: Buffer): vortez.Request {
        const { header, payload } = WebsocketMock.getMessageParts(httpRequest);
        const headers = WebsocketMock.parseHeaders(header);
        const [method, path] = header.toString('utf-8').split('\r\n')[0].split(' ');
        const { incoming } = HttpMock.incoming({ method, url: path, headers, body: payload, noEnd: true });
        return new vortez.Request(incoming);
    }

    /**
     * Parses a raw HTTP response string into a structured WebsocketMock.Response object.
     * 
     * @param httpResponse - The raw HTTP response buffer.
     * @returns Parsed Response object.
     */
    public static parseResponse(httpResponse: Buffer): WebsocketMock.Response {
        const { header, payload } = WebsocketMock.getMessageParts(httpResponse);
        const headers = WebsocketMock.parseHeaders(header);
        const [version, statusString, ...statusMessageParts] = header.toString('utf-8').split('\r\n')[0].split(' ');
        const statusMessage = statusMessageParts.join(' ');
        const status = parseInt(statusString, 10);
        const body = WebsocketMock.parseBody(payload, headers);
        return { version, status, statusMessage, headers, body };
    }
}

export namespace WebsocketMock {
    export interface MessageParts {
        header: Buffer;
        payload: Buffer;
    }

    export interface Body {
        payload: Buffer;
        size: number;
        mimetype?: string;
    }

    export interface Response {
        version: string;
        status: number;
        statusMessage: string;
        headers: IncomingHttpHeaders;
        body: WebsocketMock.Body;
    }

    export type MockDuplexPair = {
        client_duplex: Duplex;
        server_duplex: Duplex;
    };

    export type WebSocketPair = {
        client: vortez.WebSocket.Client;
        server: vortez.WebSocket.Server;
    };

    export interface WebSocketPairOptions {
        waitOpenDispatch?: boolean;
        autoAcceptRequest?: boolean;
        flushEvents?: boolean;
        DuplexPair?: MockDuplexPair;
        FakeUrl?: string;
    }
}

export default WebsocketMock;
