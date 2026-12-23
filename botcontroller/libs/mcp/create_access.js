/**
 * create_access.js – creates token and certificate for access from other computers
 *
 * Call in the folder botcontroller, with all names and addresses the clients will use:
 *   node libs/mcp/create_access.js my-computer.local 192.168.1.20
 *
 * Every call replaces the old token and certificate, so it also locks out all old clients
 * (after a restart of the BotController). Needs openssl.
 */

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { ACCESS_DIR, FILES, hash_token } = require('./access');

const VALID_DAYS = 825;


function main(hosts) {
    if (hosts.length === 0 || !hosts.every((host) => net.isIP(host) || /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host))) {
        console.error('Usage: node libs/mcp/create_access.js <host name or IP address> [more names ...]');
        process.exit(1);
    }

    fs.mkdirSync(ACCESS_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(ACCESS_DIR, '.gitignore'), '*\n');   // must never be published
    const file = (name) => path.join(ACCESS_DIR, FILES[name]);

    const names = [...new Set([...hosts, 'localhost', '127.0.0.1'])];
    const alt_names = names.map((name) => (net.isIP(name) ? 'IP:' : 'DNS:') + name).join(',');
    execFileSync('openssl', [
        'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
        '-days', String(VALID_DAYS), '-subj', '/CN=SP-CellBots MCP', '-addext', `subjectAltName=${alt_names}`,
        '-keyout', file('key'), '-out', file('cert')
    ], { stdio: 'pipe' });
    fs.chmodSync(file('key'), 0o600);

    const token = crypto.randomBytes(32).toString('base64url');
    fs.writeFileSync(file('token_hash'), hash_token(token).toString('hex') + '\n', { mode: 0o600 });

    console.log(`Created in ${ACCESS_DIR}, valid for ${VALID_DAYS} days.

Token (shown only this once, keep it like a password):
  ${token}

1. mcp.cfg:   mcp_remote = true
              mcp_allowed_hosts = ${hosts.join(', ')}
2. Restart the BotController.
3. Copy cert.pem (never key.pem) to the client computer and register there, e.g. Claude Code:
     export NODE_EXTRA_CA_CERTS=/path/to/cert.pem
     claude mcp add --transport http cellbots https://${hosts[0]}:<mcp_port>/mcp --header "Authorization: Bearer <token>"`);
} // main()


main(process.argv.slice(2));
