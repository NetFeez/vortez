/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Provides shared assertions used by the test suites.
 * @license Apache-2.0
 */

import vortez from '../../dist/Vortez.js';

import TestContext from '../TestSuite/TestContext.js';

/**
 * Executes an action and returns the thrown or rejected value.
 * @param action - Operation expected to fail.
 * @returns The captured error, or `null` when the action succeeded.
 */
export async function captureError(action: () => Promise<unknown>): Promise<unknown> {
    try { await action(); }
    catch (error) { return error; }
    return null;
}

/**
 * Executes an action and asserts that it fails with a `ServerError`.
 * @param context - Test context used to report the assertion.
 * @param action - Operation expected to throw or reject.
 * @param status - Optional HTTP status expected on the error.
 * @returns A promise that resolves once the assertion has been evaluated.
 */
export async function expectServerError(
    context: TestContext,
    action: () => Promise<unknown>,
    status?: number
): Promise<void> {
    const error = await captureError(action);

    if (!(error instanceof vortez.ServerError)) return context.fail(`Expected ServerError, received: ${String(error)}`);
    if (status !== undefined) context.expect(error.status).equals(status);
}

export default expectServerError;
