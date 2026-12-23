/**
 * access.js – protection of the MCP server when it is reachable from other computers
 *
 * Only used with mcp_remote = true. Then every request needs the token, the connection is
 * encrypted (HTTPS), and only the configured host names are accepted.
 * The files come from create_access.js. The token itself is not stored, only its hash.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ACCESS_DIR = path.resolve(__dirname, '..', '..', 'mcp_access');
const FILES = { token_hash: 'token.sha256', key: 'key.pem', cert: 'cert.pem' };
const REPORT_INTERVAL_MS = 10000;

const hash_token = (token) => crypto.createHash('sha256').update(token).digest();


// -> { token_hash, key, cert }, throws an error with an explanation if something is missing
function load_access() {
    const read = (name) => {
        try {
            return fs.readFileSync(path.join(ACCESS_DIR, FILES[name]));
        } catch {
            throw new Error(`mcp_access/${FILES[name]} is missing. Create the access files with: node libs/mcp/create_access.js <host name or IP address>`);
        }
    };

    const token_hash = Buffer.from(read('token_hash').toString().trim(), 'hex');
    if (token_hash.length !== 32) throw new Error(`mcp_access/${FILES.token_hash} is damaged, run create_access.js again`);
    return { token_hash, key: read('key'), cert: read('cert') };
} // load_access()


// -> function (req, res): true = token is correct, otherwise the request has been answered with 401
function create_token_check(token_hash, report) {
    let failed = 0;
    let last_report = 0;

    return (req, res) => {
        const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
        if (token && crypto.timingSafeEqual(hash_token(token), token_hash)) return true;

        // Not one line per attempt, otherwise anybody could fill the log
        failed++;
        if (Date.now() - last_report > REPORT_INTERVAL_MS) {
            report(`${failed} request(s) without a valid token, the last one from ${req.socket.remoteAddress}`);
            last_report = Date.now();
            failed = 0;
        }
        res.writeHead(401, { 'Content-Type': 'text/plain', 'WWW-Authenticate': 'Bearer', Connection: 'close' });
        res.end('A valid token is required.\n');
        return false;
    };
} // create_token_check()


module.exports = { ACCESS_DIR, FILES, hash_token, load_access, create_token_check };
