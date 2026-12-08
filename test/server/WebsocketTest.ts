/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Verifies the WebSocket handshake, messages, fragmentation and event buffering.
 * @license Apache-2.0
 */

import vortez from '../../dist/Vortez.js';
import Codec from '../../dist/server/websocket/Codec.js';

import TestSuite from '../TestSuite/TestSuite.js';
import WebsocketMock from '../support/Websocket.mock.js';

const suite = new TestSuite('websocket');

suite.add('Testing Websocket Handshake Process.', async (context) => {
    const { client_duplex, server_duplex } = WebsocketMock.MockDuplexPair();

    const requestPromise = context.awaitEvent<vortez.Request>((done) => {
        server_duplex.once('data', (data) => {
            context.info('Server received handshake request');
            const request = WebsocketMock.parseRequest(data);
            const { method, url, headers } = request;

            context.expect(method).equals('GET', 'Handshake request should use GET method');
            context.expect(url).equals('/', 'Handshake request should target the correct path');

            context.expect(headers['upgrade'] && headers['upgrade'].toLowerCase() === 'websocket').ok('Handshake request should include Upgrade: websocket header');
            context.expect(headers['connection'] && headers['connection'].toLowerCase().includes('upgrade')).ok('Handshake request should include Connection: Upgrade header');
            context.expect(headers['sec-websocket-key']).ok('Handshake request should include Sec-WebSocket-Key header');
            context.expect(headers['sec-websocket-version'] && headers['sec-websocket-version'] === '13').ok('Handshake request should include Sec-WebSocket-Version: 13 header');
            context.expect(headers['host'] && headers['host'] === 'localhost:8080').ok('Handshake request should include correct Host header');

            done(request);
        });
    });

    client_duplex.once('data', chunk => {
        context.info('Client received handshake Websocket.Response');
        const { version: httpVersion, status: statusCode, statusMessage, headers } = WebsocketMock.parseResponse(chunk);

        context.expect(httpVersion).equals('HTTP/1.1', 'Handshake Websocket.Response should use HTTP/1.1');
        context.expect(statusCode).equals(101, 'Handshake Websocket.Response should have status code 101');
        context.expect(statusMessage).equals('Switching Protocols', 'Handshake Websocket.Response should have status message "Switching Protocols"');

        context.expect(headers['upgrade'] && headers['upgrade'].toLowerCase() === 'websocket').ok('Handshake Websocket.Response should include Upgrade: websocket header');
        context.expect(headers['connection'] && headers['connection'].toLowerCase().includes('upgrade')).ok('Handshake Websocket.Response should include Connection: Upgrade header');
        context.expect(headers['sec-websocket-accept']).ok('Handshake Websocket.Response should include Sec-WebSocket-Accept header');
    });

    const request = vortez.WebSocket.Client.parseURL('ws://localhost:8080');
    const client = new vortez.WebSocket.Client(client_duplex, request);
    client.startHandshake();

    const receivedRequest = await requestPromise;
    const server = new vortez.WebSocket.Server(receivedRequest, server_duplex);

    context.expect(request.path).equals(receivedRequest.url, 'Parsed request should have correct path');
    context.expect(server.status).equals('handshake', 'Server should be in handshake status after receiving handshake request');

    let clientOk = false, serverOk = false, tires = 0;

    return context.awaitEvent<void>((done) => {
        function tryDone() {
            tires += 1;
            if (tires > 2) context.fail('detected multiple open events, something is wrong with the handshake process');
            if (!clientOk || !serverOk) return;
            context.done('Websocket handshake completed successfully');
            done();
        }

        server.on('open', () => {
            context.info('Server connection opened');
            context.expect(server.status).equals('open', 'Server should be in open status after handshake is complete');
            serverOk = true;
            tryDone();
        });
        server.on('close', () => {
            context.expect(server.status).equals('closed', 'Server should be in closed status after connection is closed');
            context.info('Server websocket connection closed');
            context.expect(client.status).equals('closed', 'Client should also be in closed status after server closes the connection');
            clientOk = false;
        });
        server.on('error', (error) => {
            context.done('Server websocket connection error: ' + error.message, error);
        });

        client.on('open', () => {
            context.info('Client connection opened');
            context.expect(client.status).equals('open', 'Client should be in open status after handshake is complete');
            clientOk = true;
            tryDone();
        });
        client.on('close', () => {
            context.expect(client.status).equals('closed', 'Client should be in closed status after connection is closed');
            context.info('Client websocket connection closed');
            clientOk = false;
        });
        client.on('error', (error) => {
            context.done('Client websocket connection error: ' + error.message, error);
        });

        server.accept();
    }, 200);
});

suite.add('Testing websocket message exchange.', async (context) => {
    const { client, server } = await WebsocketMock.WebSocketPair({ waitOpenDispatch: false, autoAcceptRequest: true });

    return context.awaitEvent<void>(async (done) => {
        server.on('open', () => {
            context.info('Server connection opened');
            context.expect(server.status).equals('open', 'Server should be in open status after handshake is complete');
        });
        client.on('open', () => {
            context.info('Client connection opened');
            context.expect(client.status).equals('open', 'Client should be in open status after handshake is complete');
            client.send('Hello Server');
        });
        server.on('message', (message) => {
            context.info('Server received message from client');
            context.expect(server.status).equals('open', 'Server should only receive messages when in open status');
            context.expect(message.isText).ok('Received message should be a text message');
            const payload = message.payload.toString('utf-8');
            context.expect(payload).equals('Hello Server', 'Server should receive the correct message from client');
            server.send('Hello Client');
        });
        client.on('message', (message) => {
            context.info('Client received message from server');
            context.expect(client.status).equals('open', 'Client should only receive messages when in open status');
            context.expect(message.isText).ok('Received message should be a text message');
            const payload = message.payload.toString('utf-8');
            context.expect(payload).equals('Hello Client', 'Client should receive the correct message from server');
            client.close();
        });
        client.on('close', () => {
            context.info('Client websocket connection closed');
            context.expect(client.status).equals('closed', 'Client should be in closed status after connection is closed');
        });
        server.on('close', () => {
            context.info('Server websocket connection closed');
            context.expect(server.status).equals('closed', 'Server should be in closed status after connection is closed');
            context.done('Websocket handshake and communication test completed successfully');
            done();
        });
        server.on('error', (error) => {
            context.done('Server websocket connection error: ' + error.message, error);
            done();
        });
        client.on('error', (error) => {
            context.done('Client websocket connection error: ' + error.message, error);
            done();
        });
    }, 2000);
});

suite.add('Testing fragmented message reassembly.', async (context) => {
    const { client, server } = await WebsocketMock.WebSocketPair();

    return context.awaitEvent<void>(async (done) => {
        server.on('message', (msg) => {
            context.expect(msg.payload.toString()).equals('Fragmented message for testing!', 'Should reassemble fragments');
            context.done('Fragmentation test passed');
            done();
        });
        server.on('error', (error) => {
            context.done('Server websocket connection error: ' + error.message, error);
            done();
        });
        client.on('error', (error) => {
            context.done('Client websocket connection error: ' + error.message, error);
            done();
        });
        const fragments = Codec.clientEncodeFragments(Buffer.from('Fragmented message for testing!'), 0x1, 4);
        for (const index in fragments) {
            const fragment = fragments[index];
            context.info(`Sending fragment ${parseInt(index, 10) + 1}/${fragments.length}`);
            client.connection.write(fragment);
        }
    }, 1000);
});

suite.add('Testing automated Ping/Pong Websocket.Response.', async (context) => {
    const { client, server } = await WebsocketMock.WebSocketPair({ autoAcceptRequest: true });

    return context.awaitEvent<void>(async (done) => {
        server.on('error', (error) => {
            context.done('Server websocket connection error: ' + error.message, error);
            done();
        });
        client.on('error', (error) => {
            context.done('Client websocket connection error: ' + error.message, error);
            done();
        });
        client.on('pong', (data) => {
            context.info('Client received pong from server');
        });

        const customPingPromise = new Promise<void>((donePing) => {
            server.once('ping', (data) => {
                context.info('Server received ping from client');
                const text = data.toString('utf-8');
                context.expect(text).equals('ping with custom data!', 'Ping payload should match the sent data');
                donePing();
            });
        });

        const data = Buffer.from('ping with custom data!', 'utf-8');
        client.write(data, 0x9);
        await customPingPromise;

        server.once('ping', (data) => {
            context.info('Server received ping from client');
            const text = data.toString('utf-8');
            context.expect(text.length).equals(36, 'Ping payload should be 36 characters long');
        });

        const ping = await client.ping();
        context.info(`Ping round-trip time: ${ping} ms`);
        context.expect(ping < 1000).ok('Ping round-trip time should be less than 1000 ms');
        context.done('Ping/Pong test passed');
        done();
    }, 1000);
});

suite.add('Testing Event Buffering (No message loss).', async (context) => {
    const { client, server } = await WebsocketMock.WebSocketPair();

    client.send('Buffered message 1');
    client.send('Buffered message 2');
    client.send('Buffered message 3');

    return context.awaitEvent<void>(async (done) => {
        let count = 0;

        context.info('Waiting 100ms before attaching listener...');
        await context.sleep(100);

        context.info('Attaching listener now...');
        server.on('message:text', (text) => {
            count++;
            context.info(`Received buffered: ${text}`);

            if (count === 3) {
                context.done('Event buffering test passed: All messages recovered');
                done();
            }
        });
        server.flush();
    }, 2000);
});

export default suite;
