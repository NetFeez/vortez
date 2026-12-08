/// <reference types="node" />

import { inspect } from 'node:util';
import Vortez from './dist/Vortez.js';
import ServerDebug from './dist/server/ServerDebug.js';

const app = new Vortez({ host: "0.0.0.0", port: 3001, routing: { algorithm: 'Tree' } });
const dbg = new ServerDebug(app);

app.router.get('/', async (rq, rs) => {
    rs.status(200).type('html')
        .send([
        '<h1>Welcome to Vortez</h1>',
        '<ol>',
        '  <li><a href="/test/test-folder">test folder</a></li>',
        '  <li><a href="/test/test-file">test File</a></li>',
        '  <li><a href="/test/test-action">test Action</a></li>',
        '</ol>'
    ].join('\n'));
});

const test = app.router.router('/test');

test.use(new Vortez.Middleware.Http(async (request, response, next) => {
    console.log('Test Middleware: HTTP request received');
    console.log('Request Method:', request.method);
    console.log('Request URL:', request.url);
    const token = request.searchParams['token'];
    if (!token || token !== 'secret') throw new Vortez.ServerError(401, 'Unauthorized: Invalid or missing token');
    await next();
}));

test.folder('/test-folder', './src', async (request, response, state) => {
    await response.sendJson({ message: 'Folder contents', folder: state.folder, url: request.url });
});
test.file('/test-file', './package1.json');
test.action('GET', '/test-action', async (rq, rs) => {
    await rs.send('Hello from test action');
}).use(new Vortez.Middleware.Http(async (request, response, next) => {
    console.log('Test Action Middleware: HTTP request received');
    console.log('Request Method:', request.method);
    console.log('Request URL:', request.url);
    const admin = request.searchParams['admin'];
    if (!admin || admin !== 'true') throw new Vortez.ServerError(403, 'Forbidden: Admin access required');
    await next();
})).use(new Vortez.Middleware.HttpError(async (error, request, response, next) => {
    if (error instanceof Vortez.ServerError) {
        if (error.status === 401) await response.status(401).send('Mmm.. you are not authorized to access this resource. Please provide a valid token.');
        else if (error.status === 403) await response.status(403).send('Access denied. Admin privileges are required to access this resource.');
    }
}));

await dbg.start();