/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Builds `multipart/form-data` payloads for the body test suite.
 * @license Apache-2.0
 */

export class MultipartMock {
    /**
     * Serializes a list of form parts into a multipart body.
     * @param boundary - Boundary token used to delimit the parts.
     * @param parts - Fields and files to serialize.
     * @returns The complete multipart payload.
     */
    public static build(boundary: string, parts: MultipartMock.Part[]): Buffer {
        const chunks: Buffer[] = [];

        for (const part of parts) {
            chunks.push(Buffer.from(`--${boundary}\r\n`));

            const disposition = part.filename
                ? `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n`
                : `Content-Disposition: form-data; name="${part.name}"\r\n`;
            chunks.push(Buffer.from(disposition));

            if (part.contentType) chunks.push(Buffer.from(`Content-Type: ${part.contentType}\r\n`));

            chunks.push(Buffer.from('\r\n'));
            chunks.push(Buffer.isBuffer(part.content) ? part.content : Buffer.from(part.content));
            chunks.push(Buffer.from('\r\n'));
        }

        chunks.push(Buffer.from(`--${boundary}--\r\n`));
        return Buffer.concat(chunks);
    }
}

export namespace MultipartMock {
    export interface Part {
        name: string;
        filename?: string;
        contentType?: string;
        content: string | Buffer;
    }
}

export default MultipartMock;
