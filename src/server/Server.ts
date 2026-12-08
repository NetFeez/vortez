/**
 * @author NetFeez <netfeez.dev@gmail.com>
 * @description Adds a simple way to create HTTP/S and WS/S servers.
 * @license Apache-2.0
 */

import HTTP from 'http';
import HTTPS from 'https';

import { Async, File, Path } from '@netfeez/common-node';

import _LoggerManager from './LoggerManager.js';
import _ServerDebug from './ServerDebug.js';
import _Config from './config/Config.js';
import _Request from "./Request.js";
import _Response from "./Response.js";
import _WebSocket from "./websocket/ws.js";
import _Router from "./router/Router.js";
import _Middleware from "./router/middleware/Middleware.js";
import _ServerError from "./ServerError.js";
import _TrackerError from './router/TrackerError.js';
import _BodyError from './body/BodyErrors.js';
import { Gate } from './router/Gate.js';

export { LoggerManager } from './LoggerManager.js';
export { ServerDebug } from './ServerDebug.js';
export { Config } from './config/Config.js';
export { Request } from "./Request.js";
export { RequestBody } from "./body/RequestBody.js";
export { BodyError } from "./body/BodyErrors.js";
export { Response } from "./Response.js";
export { Websocket as WebSocket } from "./websocket/ws.js";
export { Router } from "./router/Router.js";
export { Middleware } from "./router/middleware/Middleware.js";
export { ServerError } from "./ServerError.js";
export { TrackerError } from "./router/TrackerError.js";

const logger = _LoggerManager.getInstance();

export class Server {
	private protocol: Server.Protocol | null;
	private HttpServer: HTTP.Server | null;
	private HttpsServer: HTTP.Server | null;
	private gate: Gate;
	public router: Server.Router;
	public config: Server.Config;
	public logger: Server.LoggerManager;
	/**
	 * Creates an HTTP/S server.
	 * @param port - The port the server will listen on.
	 * @param host - The host the server will bind to.
	 * @param sslOptions - The SSL configuration.
	 */
	public constructor(config: Server.Config | Server.Config.toProcess = {}) {
		this.HttpServer = null;
		this.HttpsServer = null;
		this.protocol = null;
		this.logger = _LoggerManager.getInstance();
		this.config = config instanceof Server.Config ? config : new Server.Config(config);
		this.router = new Server.Router(this.config.get('routing.algorithm'));
		this.gate = new Gate(this.router, {
			logger: this.logger,
			proxy: this.config.get('routing.proxy')
		});
		this.router.folder('/vortez:global', Path.relativeToMe(import.meta, '../../global'));
	}
	/**
	 * Starts the server.
	 */
	public async start(): Promise<void> {
		const { port, host, ssl: sslOptions } = this.config.data;
		this.protocol = sslOptions ? 'HTTP/S' : 'HTTP';
		logger.info('&C(255,180,220)╭─────────────────────────────────────────────');
		logger.info('&C(255,180,220)│ &C1Vortez by NetFeez');
		logger.info('&C(255,180,220)│ &C1Server starting...');
		logger.info('&C(255,180,220)├─────────────────────────────────────────────');
		try {
			this.HttpServer = await this.initHTTP(port, host);
			logger.info(`&C(255,180,220)│ &C3Protocol: &R${this.protocol}`);
			logger.info(`&C(255,180,220)│ &C3Host: &R${host}`);
			logger.info(`&C(255,180,220)│ &C3HTTP Port: &R${port}`);
			logger.info(`&C(255,180,220)│ &C3HTTP URL: &C6http://${host}:${port}`);
			try {
				if (sslOptions) {
					this.HttpsServer = await this.initHTTPS(host, sslOptions);
					logger.info(`&C(255,180,220)│ &C3HTTPS Port: &R${sslOptions.port ?? 443}`);
					logger.info(`&C(255,180,220)│ &C3HTTPS URL: &C6https://${host}:${sslOptions.port ?? 443}`);
				}
			} catch (error) {
				throw Error('Certificate error ' + (error instanceof Error ? error.message : error), { cause: error });
			}
			logger.info('&C(255,180,220)╰─────────────────────────────────────────────');
		} catch (error) {
			logger.error(`&C(255,180,220)│ &C1✖ Error starting server: &R&C6${error instanceof Error ? error.message : error}`);
			logger.info('&C(255,180,220)╰─────────────────────────────────────────────');
			await this.stop();
		}
	}
	/**
	 * Stops the server.
	 */
	public async stop(): Promise<void> {
		try {
			logger.info('&C(255,180,220)╭─────────────────────────────');
			logger.info('&C(255,180,220)│ &C1Stopping server...');
			if (!this.HttpServer && !this.HttpsServer) {
				logger.info('&C(255,180,220)│ &C3No active servers to stop');
				logger.info('&C(255,180,220)╰─────────────────────────────');
				return;
			}
			if (this.HttpServer) {
				await this.stopHTTP();
				this.HttpServer = null;
				logger.info('&C(255,180,220)│   &C3✔ HTTP server stopped');
			}
			if (this.HttpsServer) {
				await this.stopHTTPS();
				this.HttpsServer = null;
				logger.info('&C(255,180,220)│   &C3✔ HTTPS server stopped');
			}
			logger.info('&C(255,180,220)│ &C2✔ All servers stopped successfully');
			logger.info('&C(255,180,220)╰─────────────────────────────');
		} catch (error) {
			logger.error('&C(255,180,220)│ &C1✖ Error stopping server: &R&C6' + (error instanceof Error ? error.message : error));
			logger.info('&C(255,180,220)╰─────────────────────────────');
		}
	}
	/**
	 * Stops the HTTP server.
	 */
	private async stopHTTP(): Promise<void> {
		return Async.awaitEvent((done, fail) => {
			if (this.HttpServer) this.HttpServer.close((error) => error ? fail(error) : done());
			else done();
		}, 3000);
	}
	/**
	 * Stops the HTTPS server.
	 */
	private async stopHTTPS(): Promise<void> {
		return Async.awaitEvent((done, fail) => {
			if (this.HttpsServer) this.HttpsServer.close((error) => error ? fail(error) : done());
			else done();
		}, 3000);
	}
	/**
	 * Restarts the server.
	 */
	public async restart(): Promise<void> {
		await this.stop();
		await this.start();
	}
	/**
	 * Initializes the HTTP server.
	 * @param port - The port the HTTP server will listen on.
	 * @param host - The host the HTTP server will bind to.
	 * @returns A promise that resolves with the created HTTP server.
	 */
	private async initHTTP(port: number, host: string): Promise<HTTP.Server> {
		const http = HTTP.createServer();
		http.on('request', this.gate.requestManager.bind(this.gate));
		http.on('upgrade', this.gate.upgradeManager.bind(this.gate));
		return new Promise((resolve, reject) => {
			const errorHandler = (error: Error): void => {
				http.off('error', errorHandler);
				reject(error);
			};
			http.once('error', errorHandler);
			http.listen(port, host, () => {
				http.off('error', errorHandler);
				resolve(http);
			});
		});
	}
	/**
	 * Initializes the HTTPS server.
	 * @param host - The host the HTTPS server will bind to.
	 * @param sslOptions - The SSL configuration.
	 * @returns A promise that resolves with the created HTTPS server.
	 */
	private async initHTTPS(host: string, sslOptions: Server.SSLOptions): Promise<HTTP.Server> {
		const port = sslOptions.port ?? 443;
		const cert = await Server.loadCertificates(sslOptions.cert, sslOptions.key);
		const https = HTTPS.createServer(cert);
		https.on('request', this.gate.requestManager.bind(this.gate));
		https.on('upgrade', this.gate.upgradeManager.bind(this.gate));
		return new Promise((resolve, reject) => {
			const errorHandler = (error: Error): void => {
				https.off('error', errorHandler);
				reject(error);
			};
			https.once('error', errorHandler);
			https.listen(port, host, () => {
				https.off('error', errorHandler);
				resolve(https);
			});
		});
	}
	/**
	 * Loads the SSL key and certificate and returns their content as strings.
	 * @param pathCert Path to the SSL certificate.
	 * @param pathKey Path to the SSL key.
	 * @returns An object containing the certificate and key as Buffers.
	 */
	public static async loadCertificates(pathCert: string, pathKey: string): Promise<Server.Certificates> {
		const key = await File.read(pathKey).catch(() => { throw new Error(`Failed to read key file at ${pathKey}`); });
		const cert = await File.read(pathCert).catch(() => { throw new Error(`Failed to read certificate file at ${pathCert}`); });
		return { cert, key };
	}
}

export namespace Server {
	export import Config = _Config;
	export import Request = _Request
	export import Response = _Response
	export import WebSocket = _WebSocket
	export import Router = _Router;
	export import Middleware = _Middleware;
	export import LoggerManager = _LoggerManager;
	export import ServerDebug = _ServerDebug;
	export import ServerError = _ServerError;
	export import TrackerError = _TrackerError;
	export import BodyError = _BodyError;

	export interface Certificates {
		cert: Buffer | string,
		key: Buffer | string
	}
	export type SSLOptions = {
		cert: string,
		key: string,
		port?: number
	};
	export type Protocol = 'HTTP' | 'HTTPS' | 'HTTP/S';
}

export default Server;