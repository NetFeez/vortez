/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Verifies rule parameters, templates and HTTP/WebSocket rule execution.
 * @license Apache-2.0
 */

import vortez from '../../dist/Vortez.js';

import TestSuite from '../TestSuite/TestSuite.js';
import HttpMock from '../support/Http.mock.js';

const suite = new TestSuite('rule');

// ─── Rule.params ────────────────────────────────────────────────────────────

suite.add('Rule.params extracts named parameters', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/users/:id', () => {});
    const params = rule.params('/users/42');

    context.expect(params['id']).equals('42');
    context.done();
});

suite.add('Rule.params extracts multiple named parameters', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/orgs/:orgId/users/:userId', () => {});
    const params = rule.params('/orgs/google/users/99');

    context.expect(params['orgId']).equals('google');
    context.expect(params['userId']).equals('99');
    context.done();
});

suite.add('Rule.params decodes percent-encoded parameter values', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/users/:id', () => {});
    const cases: Array<[string, string]> = [
        ['/users/a%20b', 'a b'],
        ['/users/alice%40example.com', 'alice@example.com'],
        ['/users/a%3Fb', 'a?b'],
        ['/users/a%2Fb', 'a/b'],
        ['/users/50%25', '50%'],
        ['/users/%C3%A9', 'é'],
    ];

    for (const [url, expected] of cases) {
        context.expect(rule.params(url)['id'], url).equals(expected);
    }
    context.done();
});

suite.add('Rule.params keeps surplus raw and malformed escapes intact', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/files/:name/*', () => {});
    const params = rule.params('/files/50%/a%2Fb');

    context.expect(params['name']).equals('50%');
    context.expect(params['$surplus']).equals('/a%2Fb');
    context.done();
});

suite.add('Rule.params returns undefined for unmatched optional param', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/items/:?page', () => {});

    const withParam = rule.params('/items/2');
    const withoutParam = rule.params('/items');

    context.expect(withParam['page']).equals('2');
    context.expect(withoutParam['page']).equals(undefined);
    context.done();
});

suite.add('Rule.surplus returns the wildcard tail', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/static/*', () => {});

    context.expect(rule.surplus('/static/css/main.css')).equals('/css/main.css');
    context.expect(rule.surplus('/static/js/app.js')).equals('/js/app.js');
    context.done();
});

suite.add('Rule.surplus returns empty string for no wildcard match', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/ping', () => {});

    context.expect(rule.surplus('/ping')).equals('');
    context.done();
});

// ─── Rule template normalization ─────────────────────────────────────────────

suite.add('Rule normalizes template: adds leading slash, removes trailing slash', (context) => {
    const a = new vortez.Router.HttpRule('GET', 'users1', () => {});
    const b = new vortez.Router.HttpRule('GET', '/users2/', () => {});
    const c = new vortez.Router.HttpRule('GET', '//users3//', () => {});

    context.expect(a.template).equals('/users1');
    context.expect(b.template).equals('/users2');
    context.expect(c.template).equals('/users3');
    context.done();
});

// ─── HttpRule method matching ─────────────────────────────────────────────────

suite.add('HttpRule.testMethod matches exact method', (context) => {
    const rule = new vortez.Router.HttpRule('POST', '/submit', () => {});

    context.expect(rule.testMethod('POST')).ok();
    context.expect(rule.testMethod('GET')).notOk();
    context.expect(rule.testMethod('PUT')).notOk();
    context.done();
});

suite.add('HttpRule.testMethod with ALL matches any method', (context) => {
    const rule = new vortez.Router.HttpRule('ALL', '/any', () => {});

    context.expect(rule.testMethod('GET')).ok();
    context.expect(rule.testMethod('POST')).ok();
    context.expect(rule.testMethod('DELETE')).ok();
    context.expect(rule.testMethod('PATCH')).ok();
    context.done();
});

suite.add('HttpRule.test returns false for WebSocket requests', (context) => {
    const rule = new vortez.Router.HttpRule('GET', '/chat', () => {});

    context.expect(rule.test('/chat', 'GET', true)).notOk();
    context.expect(rule.test('/chat', 'GET', false)).ok();
    context.done();
});

// ─── WsRule matching ──────────────────────────────────────────────────────────

suite.add('WsRule.test returns true only for WebSocket GET requests', (context) => {
    const rule = new vortez.Router.WsRule('/ws', () => {});

    context.expect(rule.test('/ws', 'GET', true)).ok();
    context.expect(rule.test('/ws', 'GET', false)).notOk();  // not a WS request
    context.expect(rule.test('/ws', 'POST', true)).notOk();  // must be GET
    context.done();
});

// ─── HttpRule execution ───────────────────────────────────────────────────────

suite.add('HttpRule exec calls the action and marks response as sent', async (context) => {
    let called = false;
    const rule = new vortez.Router.HttpRule('GET', '/test', (req, res) => {
        called = true;
        res.send('ok');
    });

    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    await rule.exec(request, response);

    context.expect(called).ok();
    context.expect(response.isSent).ok();
    context.done();
});

suite.add('HttpRule exec with per-rule middleware', async (context) => {
    const order: string[] = [];

    const rule = new vortez.Router.HttpRule('GET', '/test', (req, res) => {
        order.push('handler');
        res.send('ok');
    });

    rule.use(new vortez.Router.Middleware.Http(async (req, res, next) => {
        order.push('middleware');
        await next();
    }));

    const { request, response } = HttpMock.pair({ url: '/test', method: 'GET' });
    await rule.exec(request, response);

    context.expect(order[0]).equals('middleware');
    context.expect(order[1]).equals('handler');
    context.done();
});

export default suite;
