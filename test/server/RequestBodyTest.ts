/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Verifies body acquisition, parsing, storage and multipart lifecycle.
 * @license Apache-2.0
 */

import FS from 'node:fs';
import OS from 'node:os';
import PATH from 'node:path';

import TestSuite from '../TestSuite/TestSuite.js';
import HttpMock from '../support/Http.mock.js';
import MultipartMock from '../support/Multipart.mock.js';
import { expectServerError } from '../support/Assertion.helper.js';

const suite = new TestSuite('request-body');

suite.add('await request.body parses JSON (legacy compatible)', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, n: 1 })
    });

    const body = await request.body;
    context.expect(body.mimeType).equals('application/json');
    if (body.mimeType !== 'application/json') return context.fail('Expected JSON body');
    const content = body.content as { ok: boolean; n: number };
    context.expect(content.ok).equals(true);
    context.expect(content.n).equals(1);
    context.done();
});

suite.add('body.json() parses JSON and body.get() returns raw buffer', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/json' },
        body: '{"name":"vortez"}'
    });

    const data = await request.body.json<{ name: string }>();
    const raw = await request.body.get();

    context.expect(data.name).equals('vortez');
    context.expect(raw.toString('utf-8')).equals('{"name":"vortez"}');
    context.done();
});

suite.add('body.get() can be called twice without re-consuming stream', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'text/plain' },
        body: 'hello'
    });

    const a = await request.body.get();
    const b = await request.body.get();
    context.expect(a.toString('utf-8')).equals('hello');
    context.expect(b.toString('utf-8')).equals('hello');
    context.done();
});

suite.add('body.max() rejects oversized Content-Length before reading', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'text/plain', 'content-length': '10' },
        body: '0123456789'
    });

    await expectServerError(context, () => request.body.max(5).get(), 413);
    context.done();
});

suite.add('body.max() rejects when streamed bytes exceed limit', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        chunks: ['abc', 'def', 'ghi']
    });

    await expectServerError(context, () => request.body.max(5).get(), 413);
    context.done();
});

suite.add('body.mime() rejects disallowed mime type', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'text/plain' },
        body: 'hello'
    });

    await expectServerError(context, () => request.body.mime('application/json').get(), 415);
    context.done();
});

suite.add('body.mime() accepts mime with parameters case-insensitively', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'Application/JSON; charset=utf-8' },
        body: '{"ok":true}'
    });

    const body = await request.body.mime('application/json').json<{ ok: boolean }>();
    context.expect(body.ok).equals(true);
    context.done();
});

suite.add('body.tmp() stores body and returns same path on reuse', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('file-content')
    });

    const p1 = await request.body.tmp();
    const p2 = await request.body.tmp();
    const content = await FS.promises.readFile(p1, 'utf8');

    context.expect(p1).equals(p2);
    context.expect(content).equals('file-content');
    await FS.promises.unlink(p1).catch(() => {});
    context.done();
});

suite.add('body.tmp() after save() preserves the application-owned file', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('owned-data')
    });
    const target = PATH.join(OS.tmpdir(), `vortez-body-owned-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    await FS.promises.unlink(target).catch(() => {});

    await request.body.save(target);
    const tmp = await request.body.tmp();

    context.expect(tmp === target).equals(false);
    context.expect(await FS.promises.readFile(target, 'utf8')).equals('owned-data');
    context.expect(await FS.promises.readFile(tmp, 'utf8')).equals('owned-data');

    await request.body.cleanup();
    context.expect(FS.existsSync(target)).equals(true);
    context.expect(FS.existsSync(tmp)).equals(false);
    await FS.promises.unlink(target).catch(() => {});
    context.done();
});

suite.add('body.save() over the tmp() path transfers ownership', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('transfer-me')
    });

    const tmp = await request.body.tmp();
    const saved = await request.body.save(tmp);

    context.expect(saved).equals(tmp);
    await request.body.cleanup();
    context.expect(FS.existsSync(tmp)).equals(true);
    context.expect(await FS.promises.readFile(tmp, 'utf8')).equals('transfer-me');
    await FS.promises.unlink(tmp).catch(() => {});
    context.done();
});

suite.add('body.save() copies body to target path', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('saved-data')
    });
    const target = PATH.join(OS.tmpdir(), `vortez-body-save-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    await FS.promises.unlink(target).catch(() => {});

    const saved = await request.body.save(target);
    const content = await FS.promises.readFile(saved, 'utf8');

    context.expect(saved).equals(target);
    context.expect(content).equals('saved-data');
    await FS.promises.unlink(target).catch(() => {});
    context.done();
});

suite.add('body.save() does not overwrite existing file by default', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('new-data')
    });
    const target = PATH.join(OS.tmpdir(), `vortez-body-save-exists-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    await FS.promises.writeFile(target, 'old-data');

    await expectServerError(context, () => request.body.save(target));

    const content = await FS.promises.readFile(target, 'utf8');
    context.expect(content).equals('old-data');
    await FS.promises.unlink(target).catch(() => {});
    context.done();
});

suite.add('body.save() streams directly to target and can be reused', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('direct-save')
    });
    const target = PATH.join(OS.tmpdir(), `vortez-body-save-direct-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    const target2 = `${target}.copy`;
    await FS.promises.unlink(target).catch(() => {});
    await FS.promises.unlink(target2).catch(() => {});

    const saved = await request.body.save(target);
    const saved2 = await request.body.save(target2);

    context.expect(saved).equals(target);
    context.expect(saved2).equals(target2);
    context.expect(await FS.promises.readFile(target, 'utf8')).equals('direct-save');
    context.expect(await FS.promises.readFile(target2, 'utf8')).equals('direct-save');
    await FS.promises.unlink(target).catch(() => {});
    await FS.promises.unlink(target2).catch(() => {});
    context.done();
});

suite.add('concurrent save() calls do not read the HTTP stream twice', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        chunks: ['hello ', 'world']
    });
    const targetA = PATH.join(OS.tmpdir(), `vortez-body-save-a-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    const targetB = PATH.join(OS.tmpdir(), `vortez-body-save-b-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    await FS.promises.unlink(targetA).catch(() => {});
    await FS.promises.unlink(targetB).catch(() => {});

    await Promise.all([request.body.save(targetA), request.body.save(targetB)]);

    context.expect(await FS.promises.readFile(targetA, 'utf8')).equals('hello world');
    context.expect(await FS.promises.readFile(targetB, 'utf8')).equals('hello world');
    await FS.promises.unlink(targetA).catch(() => {});
    await FS.promises.unlink(targetB).catch(() => {});
    context.done();
});

suite.add('concurrent save() and get() share acquisition', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        chunks: ['shared ', 'body']
    });
    const target = PATH.join(OS.tmpdir(), `vortez-body-save-get-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    await FS.promises.unlink(target).catch(() => {});

    const [, buffer] = await Promise.all([request.body.save(target), request.body.get()]);

    context.expect(buffer.toString('utf8')).equals('shared body');
    context.expect(await FS.promises.readFile(target, 'utf8')).equals('shared body');
    await FS.promises.unlink(target).catch(() => {});
    context.done();
});

suite.add('cleanup() removes owned temp files', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('tmp-cleanup')
    });

    const tmp = await request.body.tmp();
    context.expect(FS.existsSync(tmp)).equals(true);
    await request.body.cleanup();
    context.expect(FS.existsSync(tmp)).equals(false);
    context.done();
});

suite.add('multipart/form-data is parsed as streaming fields + disk-backed files', async (context) => {
    const boundary = '----vortezBoundary';
    const body = MultipartMock.build(boundary, [
        { name: 'title', content: 'hello' },
        { name: 'file', filename: 'note.txt', contentType: 'text/plain', content: 'file-content' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    const parsed = await request.body.parse();
    context.expect(parsed.mimeType).equals('multipart/form-data');
    if (parsed.mimeType === 'multipart/form-data') {
        context.expect(parsed.content.title?.[0]).equals('hello');
        const file = parsed.files.file?.[0];
        if (!file) return context.fail('Expected multipart file');
        context.expect(file.name).equals('note.txt');
        context.expect(file.fieldName).equals('file');
        context.expect(file.mimeType).equals('text/plain');
        context.expect(file.size).equals(12);
        context.expect(typeof file.path).equals('string');
        context.expect(FS.existsSync(file.path)).equals(true);
        context.expect(await FS.promises.readFile(file.path, 'utf8')).equals('file-content');
        await request.body.cleanup();
        context.expect(FS.existsSync(file.path)).equals(false);
    }
    context.done();
});

suite.add('multipart/form-data supports multiple files and fields', async (context) => {
    const boundary = '----vortezMulti';
    const body = MultipartMock.build(boundary, [
        { name: 'a', content: '1' },
        { name: 'b', content: '2' },
        { name: 'up1', filename: 'a.bin', contentType: 'application/octet-stream', content: Buffer.from([1,2,3]) },
        { name: 'up2', filename: 'b.bin', contentType: 'application/octet-stream', content: Buffer.from([4,5]) }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    const parsed = await request.body.parse();
    if (parsed.mimeType === 'multipart/form-data') {
        context.expect(parsed.content.a?.[0]).equals('1');
        context.expect(parsed.content.b?.[0]).equals('2');
        const up1 = parsed.files.up1?.[0];
        const up2 = parsed.files.up2?.[0];
        if (!up1 || !up2) return context.fail('Expected multipart files');
        context.expect(up1.size).equals(3);
        context.expect(up2.size).equals(2);
        const content = await FS.promises.readFile(up1.path);
        context.expect(Buffer.compare(content, Buffer.from([1,2,3]))).equals(0);
        await request.body.cleanup();
    }
    context.done();
});

suite.add('multipart/form-data preserves repeated fields and files', async (context) => {
    const boundary = '----vortezRepeat';
    const body = MultipartMock.build(boundary, [
        { name: 'tag', content: 'one' },
        { name: 'tag', content: 'two' },
        { name: 'media', filename: 'a.txt', contentType: 'text/plain', content: 'A' },
        { name: 'media', filename: 'b.txt', contentType: 'text/plain', content: 'B' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    const parsed = await request.body.parse();
    if (parsed.mimeType !== 'multipart/form-data') return context.fail('Expected multipart body');
    context.expect(parsed.content.tag?.join(',')).equals('one,two');
    context.expect(parsed.files.media?.length).equals(2);
    context.expect(parsed.files.media?.[0].name).equals('a.txt');
    context.expect(parsed.files.media?.[1].name).equals('b.txt');
    await request.body.cleanup();
    context.done();
});

suite.add('multipart filenames are sanitized to a basename', async (context) => {
    const boundary = '----vortezName';
    const body = MultipartMock.build(boundary, [
        { name: 'file', filename: '../../evil\x01.txt', contentType: 'text/plain', content: 'x' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    const parsed = await request.body.parse();
    if (parsed.mimeType !== 'multipart/form-data') return context.fail('Expected multipart body');
    const file = parsed.files.file?.[0];
    if (!file) return context.fail('Expected multipart file');
    context.expect(file.name).equals('evil.txt');
    context.expect(PATH.basename(file.path).endsWith('-evil.txt')).equals(true);
    await request.body.cleanup();
    context.done();
});

suite.add('multipart/form-data rejects missing boundary', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'multipart/form-data' },
        body: '--x\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--x--\r\n'
    });

    await expectServerError(context, () => request.body.parse(), 400);
    context.done();
});

suite.add('multipart/form-data enforces body max size', async (context) => {
    const boundary = '----vortezLimit';
    const body = MultipartMock.build(boundary, [
        { name: 'file', filename: 'big.txt', contentType: 'text/plain', content: '0123456789' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });
    request.body.max(20);

    await expectServerError(context, () => request.body.parse(), 413);
    context.done();
});

suite.add('multipart/form-data rejects missing part name', async (context) => {
    const boundary = '----vortezBad';
    const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data\r\n\r\nhello\r\n--${boundary}--\r\n`);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    await expectServerError(context, () => request.body.parse(), 400);
    context.done();
});

suite.add('multipart/form-data enforces max file count', async (context) => {
    const boundary = '----vortezCount';
    const body = MultipartMock.build(boundary, [
        { name: 'a', filename: 'a.txt', contentType: 'text/plain', content: '1' },
        { name: 'b', filename: 'b.txt', contentType: 'text/plain', content: '2' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });
    request.body.multipart({ maxFiles: 1 });

    await expectServerError(context, () => request.body.parse(), 400);
    context.done();
});

suite.add('multipart/form-data enforces max field size', async (context) => {
    const boundary = '----vortezField';
    const body = MultipartMock.build(boundary, [
        { name: 'big', content: '0123456789' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });
    request.body.multipart({ maxFieldSize: 4 });

    await expectServerError(context, () => request.body.parse(), 400);
    context.done();
});

suite.add('multipart parse result is cached', async (context) => {
    const boundary = '----vortezCache';
    const body = MultipartMock.build(boundary, [
        { name: 'title', content: 'hello' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    const a = await request.body.parse();
    const b = await request.body.parse();
    context.expect(a === b).equals(true);
    context.done();
});

suite.add('cleanup() invalidates cached parse results that referenced temp files', async (context) => {
    const boundary = '----vortezInvalidate';
    const body = MultipartMock.build(boundary, [
        { name: 'file', filename: 'a.txt', contentType: 'text/plain', content: 'A' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    const parsed = await request.body.parse();
    if (parsed.mimeType !== 'multipart/form-data') return context.fail('Expected multipart body');
    const file = parsed.files.file?.[0];
    if (!file) return context.fail('Expected multipart file');

    await request.body.cleanup();
    context.expect(FS.existsSync(file.path)).equals(false);

    await expectServerError(context, () => request.body.parse());
    context.done();
});

suite.add('multipart/form-data enforces max file size', async (context) => {
    const boundary = '----vortezFileSize';
    const body = MultipartMock.build(boundary, [
        { name: 'file', filename: 'big.txt', contentType: 'text/plain', content: '0123456789' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });
    request.body.multipart({ maxFileSize: 4 });

    await expectServerError(context, () => request.body.parse(), 400);
    context.done();
});

suite.add('process() receives raw stream and consumes body', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('stream-me')
    });

    const result = await request.body.process(async (stream) => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks).toString('utf8');
    });

    context.expect(result).equals('stream-me');
    await expectServerError(context, () => request.body.text(), 500);
    context.done();
});

suite.add('multipart/form-data rejects malformed body without closing boundary', async (context) => {
    const boundary = '----vortezBroken';
    const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="a"\r\n\r\nhello\r\n`);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    await expectServerError(context, () => request.body.parse(), 400);
    context.done();
});

suite.add('parse() failure is cached across retries', async (context) => {
    const boundary = '----vortezRetry';
    const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="a"\r\n\r\nhello\r\n`);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    const first = await request.body.parse().catch((error: unknown) => error);
    const second = await request.body.parse().catch((error: unknown) => error);
    context.expect(first instanceof Error).ok();
    context.expect(first === second).equals(true);
    context.done();
});

suite.add('form() accepts multipart limits option', async (context) => {
    const boundary = '----vortezFormLimit';
    const body = MultipartMock.build(boundary, [
        { name: 'a', content: '1' },
        { name: 'b', content: '2' }
    ]);
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });

    await expectServerError(context, () => request.body.form({ maxFields: 1 }), 400);
    context.done();
});

suite.add('concurrent parse() calls share same result', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('{"a":1}')
    });

    const [a, b] = await Promise.all([request.body.parse(), request.body.parse()]);
    context.expect(a === b).equals(true);
    context.done();
});

suite.add('multipart temp files are cleaned when parse fails', async (context) => {
    const boundary = '----vortezCleanupFail';
    const body = MultipartMock.build(boundary, [
        { name: 'file', filename: 'big.txt', contentType: 'text/plain', content: '0123456789' }
    ]);
    const tempRoot = PATH.join(OS.tmpdir(), 'vortez-body');
    const before = FS.existsSync(tempRoot) ? new Set(FS.readdirSync(tempRoot)) : new Set<string>();
    const request = HttpMock.request({
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body
    });
    request.body.multipart({ maxFileSize: 4 });

    await expectServerError(context, () => request.body.parse(), 400);
    // best-effort: the failed parse must not leave new multipart temp entries behind.
    const after = FS.existsSync(tempRoot) ? FS.readdirSync(tempRoot) : [];
    const leftover = after.filter(name => !before.has(name));
    context.expect(leftover.length).equals(0);
    context.done();
});

suite.add('process() enforces max size while streaming', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from('0123456789')
    });
    request.body.max(4);

    await expectServerError(context, () => request.body.process(async (stream) => {
        for await (const _ of stream as AsyncIterable<Buffer>) {
            // consume
        }
    }), 413);
    context.done();
});

suite.add('storage("disk") stores body to temp file and can be read as text', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'text/plain' },
        body: 'disk-body'
    });

    const tmp = await request.body.storage('disk').tmp();
    const text = await request.body.text();
    const exists = FS.existsSync(tmp);

    context.expect(exists).equals(true);
    context.expect(text).equals('disk-body');
    await FS.promises.unlink(tmp).catch(() => {});
    context.done();
});

suite.add('storage("auto") spills to disk when body exceeds threshold', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.alloc(3 * 1024 * 1024, 1)
    });

    const buffer = await request.body.storage('auto').get();
    const tmp = await request.body.tmp();

    context.expect(FS.existsSync(tmp)).equals(true);
    context.expect(buffer.length).equals(3 * 1024 * 1024);
    await request.body.cleanup();
    context.expect(FS.existsSync(tmp)).equals(false);
    context.done();
});

suite.add('body.process() can consume stream once (raw stream)', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        body: 'stream-once'
    });

    const value = await request.body.process(async (stream) => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks).toString('utf8');
    });

    context.expect(value).equals('stream-once');
    await expectServerError(context, () => request.body.get(), 500);
    context.done();
});

suite.add('body.process() can consume stream and return custom result', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/octet-stream' },
        chunks: ['hello ', 'world']
    });

    const result = await request.body.process(async (stream) => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks).toString('utf8');
    });

    context.expect(result).equals('hello world');
    context.done();
});

suite.add('body.parse() supports urlencoded forms', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'name=Net%20Feez&role=admin'
    });

    const body = await request.body.parse();
    context.expect(body.mimeType).equals('application/x-www-form-urlencoded');
    if (body.mimeType === 'application/x-www-form-urlencoded') {
        context.expect(body.content['name']).equals('Net Feez');
        context.expect(body.content['role']).equals('admin');
    }
    context.done();
});

suite.add('request with no content-type returns none body (legacy)', async (context) => {
    const request = HttpMock.request({ headers: {}, body: '' });
    const body = await request.body;
    context.expect(body.mimeType).equals('none');
    context.done();
});

suite.add('configuration is locked after consumption starts', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'text/plain' },
        body: 'hello'
    });

    await request.body.get();
    await expectServerError(context, async () => request.body.max(1), 500);
    context.done();
});

suite.add('configuration rejects invalid limits with RangeError', async (context) => {
    const request = HttpMock.request({
        headers: { 'content-type': 'text/plain' },
        body: 'hello'
    });

    let error: unknown = null;
    try {
        request.body.max(-1);
    } catch (err) {
        error = err;
    }
    context.expect(error instanceof RangeError).ok();

    let multipartError: unknown = null;
    try {
        request.body.multipart({ maxFiles: 1.5 });
    } catch (err) {
        multipartError = err;
    }
    context.expect(multipartError instanceof RangeError).ok();
    context.done();
});

export default suite;
