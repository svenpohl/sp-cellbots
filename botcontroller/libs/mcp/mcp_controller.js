/**
 * mcp_controller.js – MCP server (Model Context Protocol) inside the BotController.
 *
 * Offers tools to LLM clients via Streamable HTTP: POST http://<mcp_host>:<mcp_port>/mcp
 * Runs in parallel to the classic API (api.js, api_port) and does not depend on it.
 *
 * Enabled by "mcp = true" in config.cfg, details in mcp.cfg.
 * Reachable from this computer only, unless mcp_remote = true (HTTPS and token, see access.js).
 * The MCP packages are loaded in start() only, so nothing is needed while MCP is off.
 * An MCP problem must never stop the BotController: errors are logged, not thrown.
 */

const http = require('http');
const https = require('https');
const path = require('path');
const Logger = require('../../logger');
const { parse_config_file } = require('../../../common/config_parser');

const MCP_PATH = '/mcp';
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost'];
const MAX_REMOTE_CONNECTIONS = 50;
const LEVELS = ['read', 'move'];   // mcp_level: each level includes the ones before

// Sent to the client together with the tool list
const INSTRUCTIONS = [
    'Tools for a cluster of SP-CellBots: cube-shaped modular robots on an integer grid.',
    'Coordinates: the primary MasterBot (MB) is the origin (0,0,0). +x is right, +y is up, +z points away from the viewer. y=0 is not necessarily the lowest level.',
    '"facing" is the direction of the front side (F-slot), e.g. "+x" or "-z". For a bot facing +x, the right side (R-slot) is -z and the left side (L-slot) is +z.',
    'All bots form one mesh network and have to stay connected with each other.',
    'More background: get_help.'
].join('\n');


class McpController {
    constructor(controller) {
        this.controller = controller;
        this.http_server = null;
        this.mcp_handler = null;
        this.level = 'read';
    } // constructor()


    is_enabled() {
        return String(this.controller.config?.mcp ?? 'false').trim().toLowerCase() === 'true';
    } // is_enabled()


    start() {
        if (!this.is_enabled()) return;

        try {
            const config_name = String(this.controller.config.mcp_config ?? 'mcp.cfg').trim();
            const config = parse_config_file(path.resolve(__dirname, '..', '..', config_name));
            const host = String(config.mcp_host ?? '127.0.0.1').trim();
            const port = Number(config.mcp_port);

            const remote = String(config.mcp_remote ?? 'false').trim().toLowerCase() === 'true' ? this._prepare_remote(config) : null;
            if (!remote && !LOOPBACK_HOSTS.includes(host)) {
                this._report_error(`mcp_host "${host}" refused: without mcp_remote = true only ${LOOPBACK_HOSTS.join(' or ')} allowed`);
                return;
            }
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
                this._report_error(`invalid mcp_port "${config.mcp_port}" in ${config_name}`);
                return;
            }

            this.level = String(config.mcp_level ?? 'read').trim().toLowerCase();
            if (!LEVELS.includes(this.level)) {
                this._report_error(`unknown mcp_level "${this.level}" in ${config_name}, using "read"`);
                this.level = 'read';
            }

            this._listen(host, port, remote);
        } catch (e) {
            this._report_error('not started: ' + e.message);
        }
    } // start()


    stop() {
        if (this.http_server) {
            this.http_server.close();
            this.http_server = null;
        }
        if (this.mcp_handler) {
            this.mcp_handler.close().catch(() => {});
            this.mcp_handler = null;
        }
    } // stop()


    // Access from other computers: throws an error if any protection is missing
    _prepare_remote(config) {
        const { load_access, create_token_check } = require('./access');

        const allowed_hosts = String(config.mcp_allowed_hosts ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
        if (allowed_hosts.length === 0) throw new Error('mcp_remote needs mcp_allowed_hosts in the MCP config file');

        // The classic API has no login. If it is reachable from outside, the MCP token protects nothing.
        const api_host = String(this.controller.config.api_host ?? '').trim();
        if (this.controller.ENABLE_API === 'true' && !LOOPBACK_HOSTS.includes(api_host)) {
            throw new Error('mcp_remote refused: the classic API is open to the network without a login. Set "api_host = 127.0.0.1" or "enable_api = false" in config.cfg');
        }

        const { token_hash, key, cert } = load_access();
        return { allowed_hosts, key, cert, check_token: create_token_check(token_hash, (text) => this._report_error(text)) };
    } // _prepare_remote()


    // remote: null = this computer only, without token
    _listen(host, port, remote) {
        const { createMcpHandler } = require('@modelcontextprotocol/server');
        const { toNodeHandler, hostHeaderValidation, originValidation } = require('@modelcontextprotocol/node');

        // The SDK builds a fresh server object per request, all state stays in the BotController
        this.mcp_handler = createMcpHandler(() => this._build_server());

        const node_handler = toNodeHandler(this.mcp_handler);
        // Protection against websites that try to reach this local port (DNS rebinding)
        const names = [...LOOPBACK_HOSTS, '[::1]', ...(remote?.allowed_hosts ?? [])];
        const validate_host = hostHeaderValidation(names);
        const validate_origin = originValidation(names);

        const handle = async (req, res) => {
            try {
                if (!validate_host(req, res) || !validate_origin(req, res)) return;
                if (remote && !remote.check_token(req, res)) return;

                if (String(req.url).split('?')[0] !== MCP_PATH) {
                    res.writeHead(404, { 'Content-Type': 'text/plain' });
                    res.end('Not found. The MCP endpoint is ' + MCP_PATH + '\n');
                    return;
                }

                await node_handler(req, res);
            } catch (e) {
                this._report_error('request failed: ' + e.message);
                if (!res.headersSent) res.writeHead(500);
                res.end();
            }
        };

        this.http_server = remote ? https.createServer({ key: remote.key, cert: remote.cert }, handle) : http.createServer(handle);
        if (remote) this.http_server.maxConnections = MAX_REMOTE_CONNECTIONS;

        this.http_server.on('error', (e) => this._report_error('server error: ' + e.message));

        this.http_server.listen(port, host, () => {
            const msg = `[MCP] listening on ${remote ? 'https' : 'http'}://${host}:${port}${MCP_PATH} (level: ${this.level}${remote ? ', remote access with token' : ''})`;
            console.log(msg);
            Logger.log(msg);
        });
    } // _listen()


    _build_server() {
        const { McpServer } = require('@modelcontextprotocol/server');
        const { register_read_tools } = require('./tools_read');
        const { register_view_tools } = require('./tools_view');
        const { register_move_tools } = require('./tools_move');
        const { register_build_tools } = require('./tools_build');
        const { register_care_tools } = require('./tools_care');

        const server = new McpServer(
            { name: 'sp-cellbots', version: String(this.controller.version ?? '0') },
            { instructions: INSTRUCTIONS }
        );

        register_read_tools(server, this.controller);
        register_view_tools(server, this.controller);
        const may_move = LEVELS.indexOf(this.level) >= LEVELS.indexOf('move');
        if (may_move) register_move_tools(server, this.controller);
        register_build_tools(server, this.controller, may_move);
        register_care_tools(server, this.controller, may_move);

        return server;
    } // _build_server()


    _report_error(text) {
        console.error('[MCP] ' + text);
        Logger.error('[MCP] ' + text);
    } // _report_error()

} // class McpController

module.exports = McpController;
