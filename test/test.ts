/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Runs every imported test suite and reports the aggregate result.
 * @license Apache-2.0
 */

import routerSuite from './server/RouterTest.js';
import trackerSuite from './server/TrackerTest.js';
import websocketSuite from './server/WebsocketTest.js';
import ruleSuite from './server/RuleTest.js';
import requestBodySuite from './server/RequestBodyTest.js';

const suites = [
    routerSuite,
    trackerSuite,
    websocketSuite,
    ruleSuite,
    requestBodySuite,
];

let allPassed = true;

for (const suite of suites) {
    const passed = await suite.run();
    if (!passed) {
        allPassed = false;
    }
}

process.exit(allPassed ? 0 : 1);