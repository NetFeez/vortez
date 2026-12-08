/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Provides a connected duplex stream pair for transport-level tests.
 * @license Apache-2.0
 */

import { Duplex as Real } from 'node:stream';

export class Duplex extends Real {
    private connected: boolean = false;
    private connection: Duplex | null = null;

    /**
     * Creates an unconnected duplex.
     * @param delay - Optional delay applied before forwarding a written chunk.
     */
    constructor(
        public delay: number = 0
    ) { super(); }

    /**
     * Connects this duplex with its counterpart in both directions.
     * @param connection - Duplex that receives everything written to this one.
     */
    public connect(connection: Duplex): void {
        if (this.connected) throw new Error('This duplex is already connected');
        if (connection && connection.connected) throw new Error('The brother duplex is already connected');
        if (connection === this) throw new Error('A duplex cannot connect to itself');
        this.connected = true;
        this.connection = connection;
        connection.connected = true;
        connection.connection = this;
    }

    /** Read requests are satisfied by the chunks pushed by the counterpart. */
    public override _read(size: number): void {}

    /**
     * Forwards a written chunk to the connected counterpart.
     * @param chunk - Data written to this duplex.
     * @param encoding - Encoding supplied by the writer.
     * @param callback - Completion callback for the write.
     */
    public override _write(chunk: any, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
        if (!this.connected || !this.connection) {
            callback(new Error('Duplex is not connected'));
            return;
        }
        const defer = this.delay > 0 
            ? (fn: () => void) => setTimeout(fn, this.delay)
            : setImmediate;

        defer(() => {
            if (this.connection) {
                this.connection.push(chunk, encoding);
            }
            callback();
        });
    }
}
export namespace Duplex {}
export default Duplex;