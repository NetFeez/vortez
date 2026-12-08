/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Defines the typed RequestBody errors used by `Vortez`.
 * @license Apache-2.0
 */

import ServerError from '../ServerError.js';

export class BodyError extends ServerError {
    /**
     * Creates a body error with an HTTP status.
     * @param status - HTTP status that represents the failure.
     * @param message - Message exposed to the HTTP layer.
     * @param options - Optional error cause and delivery metadata.
     */
    public constructor(status: number, message: string, options: ServerError.Options = {}) {
        super(status, message, options);
        this.name = 'BodyError';
    }
}

export namespace BodyError {
    export class TooLarge extends BodyError {
        /**
         * Creates an error for a body that exceeds the configured limit.
         * @param max - Maximum number of bytes allowed.
         */
        public constructor(max: number) {
            super(413, `Request body is too large (max ${max} bytes)`);
            this.name = 'BodyError.TooLarge';
        }
    }

    export class MimeType extends BodyError {
        /**
         * Creates an error for a disallowed or missing body MIME type.
         * @param mimeType - Declared MIME type, or `null` when the header is absent.
         */
        public constructor(mimeType: string | null) {
            super(415, `Request body MIME type is not allowed${mimeType ? `: ${mimeType}` : ''}`);
            this.name = 'BodyError.MimeType';
        }
    }

    export class Consumed extends BodyError {
        /**
         * Creates an error for an operation that needs a representation that no longer exists.
         * @param message - Explanation of the incompatible consumption.
         */
        public constructor(message: string = 'Request body has already been consumed') {
            super(500, message);
            this.name = 'BodyError.Consumed';
        }
    }

    export class State extends BodyError {
        /**
         * Creates an error for an operation that is incompatible with the current body state.
         * @param message - Explanation of the invalid transition.
         */
        public constructor(message: string) {
            super(500, message);
            this.name = 'BodyError.State';
        }
    }

    export class Parse extends BodyError {
        /**
         * Creates an error for a body that cannot be interpreted.
         * @param message - Description of the parse failure.
         * @param options - Optional error cause.
         */
        public constructor(message: string, options: ServerError.Options = {}) {
            super(400, message, options);
            this.name = 'BodyError.Parse';
        }
    }

    export class Multipart extends BodyError.Parse {
        /**
         * Creates an error for a malformed multipart body or an exceeded multipart limit.
         * @param message - Description of the multipart failure.
         * @param options - Optional error cause.
         */
        public constructor(message: string, options: ServerError.Options = {}) {
            super(message, options);
            this.name = 'BodyError.Multipart';
        }
    }

    export class Storage extends BodyError {
        /**
         * Creates an error for a failed body storage operation.
         * @param message - Description of the storage failure.
         * @param options - Optional error cause.
         */
        public constructor(message: string, options: ServerError.Options = {}) {
            super(500, message, options);
            this.name = 'BodyError.Storage';
        }
    }

    export class Aborted extends BodyError {
        /**
         * Creates an error for a cancelled or interrupted body reception.
         * @param message - Description of the abort.
         */
        public constructor(message: string = 'Request body was aborted') {
            super(400, message);
            this.name = 'BodyError.Aborted';
        }
    }

    /**
     * Narrows an unknown error to a Node.js error that carries an errno code.
     * @param error - Value caught from a filesystem or stream operation.
     * @returns `true` when the value is an `Error` with a `code` property.
     */
    export function isErrno(error: unknown): error is NodeJS.ErrnoException {
        return error instanceof Error && 'code' in error;
    }
}

export default BodyError;
