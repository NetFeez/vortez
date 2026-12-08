/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Verifies router matching, decoding and sub-router delegation.
 * @license Apache-2.0
 */

import vortez from '../../dist/Vortez.js';

import TestSuite from '../TestSuite/TestSuite.js';
import HttpMock from '../support/Http.mock.js';

const suite = new TestSuite('router');

suite.add('Rule.test string matching and HttpRule method matching', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/users/:id', () => {});

    context.expect(rule.test('/users/123')).ok();
    context.expect(rule.test('/posts/123')).notOk();
    context.expect(rule.test('/users/123', 'GET')).ok();
    context.expect(rule.test('/users/123', 'POST')).notOk();

    context.done();
});

suite.add('SubRouter surplus delegation without template mutation', async (context) => {
    const mainRouter = new vortez.Router();
    const subRouter = new vortez.Router();

    let handledId = '';
    const childRule = subRouter.get('/users/:id', (req) => {
        handledId = req.ruleParams['id'] ?? '';
    });

    // Check child rule local template before mounting
    context.expect(childRule.template).equals('/users/:id');

    // Mount subRouter under /api
    mainRouter.router('/api', subRouter);

    // Check child rule template AFTER mounting (must remain local /users/:id)
    context.expect(childRule.template).equals('/users/:id');

    // Test routing via mainRouter using surplus delegation
    const { request, response } = HttpMock.pair({ url: '/api/users/42', method: 'GET' });
    const matched = await mainRouter.route(request, response);

    context.expect(matched).ok();
    context.expect(handledId).equals('42');

    context.done();
});

suite.add('Nested SubRouter parameter accumulation', async (context) => {
    const mainRouter = new vortez.Router();
    const subRouter = new vortez.Router();

    let capturedParams: Record<string, string | undefined> = {};
    subRouter.get('/users/:userId', (req) => {
        capturedParams = { ...req.ruleParams };
    });

    mainRouter.router('/orgs/:orgId', subRouter);

    const { request, response } = HttpMock.pair({ url: '/orgs/google/users/42', method: 'GET' });
    const matched = await mainRouter.route(request, response);

    context.expect(matched).ok();
    context.expect(capturedParams['orgId']).equals('google');
    context.expect(capturedParams['userId']).equals('42');

    context.done();
});

suite.add('Routing decodes params while keeping the request URL raw', async (context) => {
    const router = new vortez.Router();
    let capturedId = '';
    router.get('/users/:id', (req) => { capturedId = req.ruleParams['id'] ?? ''; });

    const { request, response } = HttpMock.pair({ url: '/users/alice%40example.com', method: 'GET' });
    const matched = await router.route(request, response);

    context.expect(matched).ok();
    context.expect(request.url).equals('/users/alice%40example.com');
    context.expect(capturedId).equals('alice@example.com');
    context.done();
});

suite.add('SubRouter delegation keeps percent-encoded surplus raw', async (context) => {
    const mainRouter = new vortez.Router();
    const subRouter = new vortez.Router();
    let capturedParams: Record<string, string | undefined> = {};
    subRouter.get('/users/:id', (req) => { capturedParams = { ...req.ruleParams }; });
    mainRouter.router('/api', subRouter);

    const { request, response } = HttpMock.pair({ url: '/api/users/a%2Fb', method: 'GET' });
    const matched = await mainRouter.route(request, response);

    context.expect(matched).ok();
    context.expect(capturedParams['id']).equals('a/b');
    context.expect(capturedParams['$surplus']).equals('/users/a%2Fb');
    context.done();
});

suite.add('Aggressive 4-level deep subrouter parameter accumulation', async (context) => {
    const level1 = new vortez.Router();
    const level2 = new vortez.Router();
    const level3 = new vortez.Router();
    const level4 = new vortez.Router();

    let capturedParams: Record<string, string | undefined> = {};

    level4.get('/users/:userId', (req) => {
        capturedParams = { ...req.ruleParams };
    });

    level3.router('/projects/:projectId', level4);
    level2.router('/orgs/:orgId', level3);
    level1.router('/v1/:tenant', level2);

    const { request, response } = HttpMock.pair({ url: '/v1/mytenant/orgs/google/projects/vortez/users/42', method: 'GET' });
    const matched = await level1.route(request, response);

    context.expect(matched).ok();
    context.expect(capturedParams['tenant']).equals('mytenant');
    context.expect(capturedParams['orgId']).equals('google');
    context.expect(capturedParams['projectId']).equals('vortez');
    context.expect(capturedParams['userId']).equals('42');

    context.done();
});

export default suite;
