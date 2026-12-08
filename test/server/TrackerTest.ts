/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Verifies tracker state transitions, middleware metrics and error propagation.
 * @license Apache-2.0
 */

import vortez from '../../dist/Vortez.js';

import TestSuite from '../TestSuite/TestSuite.js';
import HttpMock from '../support/Http.mock.js';
import { captureError } from '../support/Assertion.helper.js';

const suite = new TestSuite('tracker');

suite.add('Tracker status transitions & metrics', (context) => {
    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker = new vortez.Router.Tracker(request, response);

    context.expect(tracker.status).equals('initialized');

    tracker.markExecuting();
    context.expect(tracker.status).equals('executing');

    tracker.beginNext(0, 'authMiddleware');
    tracker.endNext(0);
    context.expect(tracker.middlewareStack.length).equals(1);
    context.expect(tracker.middlewareStack[0].name).equals('authMiddleware');

    tracker.markSent();
    context.expect(tracker.status).equals('sent');

    tracker.complete();
    context.expect(tracker.status).equals('completed');
    context.expect(tracker.duration >= 0).ok();

    context.done();
});

suite.add('Tracker double next() prevention', (context) => {
    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker = new vortez.Router.Tracker(request, response);

    tracker.beginNext(0, 'testMiddleware');

    let threw = false;
    try {
        tracker.beginNext(0, 'testMiddleware');
    } catch (err) {
        threw = err instanceof vortez.TrackerError;
    }

    context.expect(threw).ok();
    context.done();
});

suite.add('Tracker integration with Router & Pipeline', async (context) => {
    const router = new vortez.Router();

    let middlewareExecuted = false;
    let routeExecuted = false;

    router.use(new vortez.Router.Middleware.Http(async (req, res, next) => {
        middlewareExecuted = true;
        await next();
    }));

    router.get('/test', (req, res) => {
        routeExecuted = true;
        res.send('ok');
    });

    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker = new vortez.Router.Tracker(request, response);

    const routed = await router.route(request, response, {}, tracker);

    context.expect(routed).ok();
    context.expect(middlewareExecuted).ok();
    context.expect(routeExecuted).ok();
    context.expect(tracker.middlewareStack.length).equals(1);
    context.done();
});

suite.add('Middleware short-circuit with response (no error)', async (context) => {
    const router = new vortez.Router();
    router.use(new vortez.Router.Middleware.Http((req, res, next) => {
        res.send('Blocked');
    }));
    router.get('/test', (req, res) => {
        res.send('ok');
    });

    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker = new vortez.Router.Tracker(request, response);

    const routed = await router.route(request, response, {}, tracker);
    context.expect(routed).ok();
    context.expect(response.isSent).ok();
    context.expect(tracker.status).equals('sent');
    context.done();
});

suite.add('Middleware short-circuit without response (throws 500)', async (context) => {
    const router = new vortez.Router();
    router.use(new vortez.Router.Middleware.Http((req, res, next) => {
        // No next(), no res.send()
    }));
    router.get('/test', (req, res) => {
        res.send('ok');
    });

    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker = new vortez.Router.Tracker(request, response);

    const caughtError = await captureError(() => router.route(request, response, {}, tracker));

    if (!(caughtError instanceof vortez.ServerError)) return context.fail('Expected ServerError');
    context.expect(caughtError.message.includes('ended request execution without calling next() or sending a response')).ok();
    context.done();
});

suite.add('Middleware un-awaited next() floating promise (throws 500)', async (context) => {
    const router = new vortez.Router();
    router.use(new vortez.Router.Middleware.Http((req, res, next) => {
        next(); // missing await
    }));
    router.get('/test', async (req, res) => {
        await new Promise(r => setTimeout(r, 10));
        res.send('ok');
    });

    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker = new vortez.Router.Tracker(request, response);

    const caughtError = await captureError(() => router.route(request, response, {}, tracker));

    if (!(caughtError instanceof vortez.TrackerError)) return context.fail('Expected TrackerError');
    context.expect(caughtError.message.includes('did not await next(). Floating promise execution detected')).ok();
    context.done();
});

suite.add('Error propagation in middleware and rules (no undefined error)', async (context) => {
    const router = new vortez.Router();
    router.use(new vortez.Router.Middleware.Http((req, res, next) => {
        throw new vortez.ServerError(403, 'Custom Forbidden Error');
    }));
    router.get('/test', (req, res) => {});

    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker = new vortez.Router.Tracker(request, response);

    const caughtError = await captureError(() => router.route(request, response, {}, tracker));

    if (!(caughtError instanceof vortez.ServerError)) return context.fail('Expected ServerError');
    context.expect(caughtError.status).equals(403);
    context.expect(caughtError.message).equals('Custom Forbidden Error');

    // Test standard Error
    const router2 = new vortez.Router();
    router2.get('/test', (req, res) => {
        throw new Error('Database Connection Failed');
    });

    const pair2 = HttpMock.pair({ url: '/test', method: 'GET' });
    const tracker2 = new vortez.Router.Tracker(pair2.request, pair2.response);
    const caughtError2 = await captureError(() => router2.route(pair2.request, pair2.response, {}, tracker2));

    if (!(caughtError2 instanceof Error)) return context.fail('Expected Error');
    context.expect(caughtError2.message).equals('Database Connection Failed');
    context.done();
});

export default suite;
