/**
 * tools_care.js – MCP tools for maintenance: show_markers, get_help (always),
 * scan_cluster, locate_bot (only if mcp_level = move, because they change the world model)
 */

const z = require('zod/v4');
const { tool_result, tool_text, tool_error, describe_bot, find_by_id, is_masterbot } = require('./tool_helpers');
const { get_activities, get_pending_acks, is_scan_running, set_search_running } = require('./activity');
const { DIRECTIONS } = require('./steps');
const { start_scan, get_scan_result } = require('./scan');
const { TOPICS, HELP } = require('./help');

const SCAN_WAIT_MS = 45000;      // many MCP clients give up after 60 seconds
const PING_WAIT_MS = 3000;
const OPEN_COMMAND_WAIT_MS = 15000;
const MAX_SEARCH_CELLS = 60;
const COLORS = ['red', 'green', 'blue', 'yellow', 'cyan', 'white'];

const uses_mesh = (controller) => String(controller.config.communication_mode ?? 'mesh_opcode').trim().toLowerCase() !== 'direct_radio';
const cell_text = (cell) => `(${cell.x},${cell.y},${cell.z})`;


function get_obstacle(controller) {
    if (!uses_mesh(controller)) return 'Only available in mesh mode, not with direct_radio.';

    const busy = get_activities(controller);
    return busy.length > 0 ? `The cluster is busy: ${busy.join('; ')}. Wait with get_progress, or use the stop tool.` : null;
} // get_obstacle()


async function scan_cluster(controller, { mode }) {
    const error = get_obstacle(controller) ?? start_scan(controller, mode);
    if (error) return tool_error('Scan not started. ' + error);

    controller.append_api_action_log('mcp_scan_cluster', { mode }, { ok: true });
    const deadline = Date.now() + SCAN_WAIT_MS;
    while (is_scan_running(controller) && Date.now() < deadline) await controller.apicall_sleep(200);

    const result = get_scan_result(controller);
    if (result.running) result.next = 'Call get_progress to wait for the end.';
    return tool_result(result);
} // scan_cluster()


// Asks cells "who is there?" and waits for the answers. The BotController enters every answer
// into the world model, so the caller has to undo what must not change.
async function ping_cells(controller, cells, is_done) {
    const sent = [];
    for (const cell of cells) {
        const answer = controller.apicall_ping_position(cell.x, cell.y, cell.z);
        if (answer.accepted) sent.push({ cell, tmpid: answer.tmpid });
    }

    const entry_of = ({ tmpid }) => controller.ping_waiting_info[tmpid];
    const answered = () => sent.filter((ping) => entry_of(ping)?.status === 1);
    const deadline = Date.now() + PING_WAIT_MS;
    while (Date.now() < deadline && answered().length < sent.length && !is_done(answered().map((ping) => String(entry_of(ping).botid)))) {
        await controller.apicall_sleep(100);
    }

    const answers = answered().map((ping) => ({ id: String(entry_of(ping).botid), cell: ping.cell }));
    sent.forEach(({ tmpid }) => delete controller.ping_waiting_info[tmpid]);   // later answers are ignored
    return { asked: sent.length, answers };
} // ping_cells()


// Free cells next to a known bot, the nearest first
function get_search_cells(controller, center) {
    const occupied = new Set(controller.bots.map((bot) => cell_text({ x: Number(bot.x), y: Number(bot.y), z: Number(bot.z) })));
    const cells = new Map();

    for (const bot of controller.bots) {
        if (is_masterbot(bot)) continue;   // the answer has to come through a normal neighbor
        for (const d of Object.values(DIRECTIONS)) {
            const cell = { x: Number(bot.x) + d.x, y: Number(bot.y) + d.y, z: Number(bot.z) + d.z };
            if (!occupied.has(cell_text(cell))) cells.set(cell_text(cell), cell);
        }
    }
    const distance = (cell) => Math.abs(cell.x - center.x) + Math.abs(cell.y - center.y) + Math.abs(cell.z - center.z);
    return [...cells.values()].sort((a, b) => distance(a) - distance(b));
} // get_search_cells()


const POSE = ['x', 'y', 'z', 'vector_x', 'vector_y', 'vector_z', 'adress'];
const get_pose = (bot) => Object.fromEntries(POSE.map((field) => [field, bot[field]]));


async function search(controller, wanted, near) {
    const poses = new Map(controller.bots.map((bot) => [bot, get_pose(bot)]));
    const known = find_by_id(controller, wanted);
    const old = known ? describe_bot(controller, known) : null;
    const center = near ?? old;

    // First the most likely cell alone, then the surroundings
    const is_wanted = (id) => id.toUpperCase() === wanted.toUpperCase();
    const is_done = (ids) => ids.some(is_wanted);
    let { asked, answers } = await ping_cells(controller, [center], is_done);
    if (!answers.some((a) => is_wanted(a.id))) {
        const cells = get_search_cells(controller, center).filter((cell) => cell_text(cell) !== cell_text(center));
        if (near && old) cells.unshift({ x: old.x, y: old.y, z: old.z });
        const second = await ping_cells(controller, cells.slice(0, MAX_SEARCH_CELLS), () => false);
        asked += second.asked;
        answers = [...answers, ...second.answers];
    }

    const places = [...new Map(answers.filter((a) => is_wanted(a.id)).map((a) => [cell_text(a.cell), a.cell])).values()];
    const found = places.length === 1 ? places[0] : null;

    // Only the bot that was searched may change its place, other answers may be misrouted
    for (const [bot, pose] of poses) {
        if (!(found && is_wanted(String(bot.id)))) Object.assign(bot, pose);
    }
    if (found) {
        const was_marked = (d) => [found, old].some((cell) => cell && cell_text({ x: Number(d.x), y: Number(d.y), z: Number(d.z) }) === cell_text(cell));
        controller.detected_inactive_bots = (controller.detected_inactive_bots ?? []).filter((d) => !was_marked(d));
    }
    controller.apicall_rebuild_botindex();
    controller.apicall_recalibrate_bot_addresses('standard');
    controller.apicall_gui_refresh();

    const others = answers.filter((a) => !is_wanted(a.id)).map((a) => ({ id: a.id, answered_from: cell_text(a.cell) }));
    return { old, center, asked, places, found, others };
} // search()


async function locate_bot(controller, { id, near }) {
    const wanted = id.trim();
    const known = find_by_id(controller, wanted);
    if (known && is_masterbot(known)) return tool_error('A MasterBot has a fixed position.');
    if (!known && !near) return tool_error(`${wanted} is not in the world model. Give a cell with "near" where it could be, or use scan_cluster.`);

    // After an unconfirmed move the bot may still be on its way, its command counts as open for a while
    const is_open = () => get_pending_acks(controller).some((ack) => String(ack.bot_id).toUpperCase() === wanted.toUpperCase());
    const deadline = Date.now() + OPEN_COMMAND_WAIT_MS;
    while (is_open() && Date.now() < deadline) await controller.apicall_sleep(200);

    const obstacle = get_obstacle(controller);
    if (obstacle) return tool_error('Search not started. ' + obstacle);

    set_search_running(true);
    try {
        const { old, asked, places, found, others } = await search(controller, wanted, near);
        controller.append_api_action_log('mcp_locate_bot', { id: wanted, near }, { ok: found !== null });

        const result = { found: found !== null, cells_asked: asked };
        if (found) {
            result.bot = describe_bot(controller, find_by_id(controller, wanted));
            result.world_model = !old ? 'bot added' : JSON.stringify(old) === JSON.stringify(result.bot) ? 'was correct' : 'corrected';
            if (result.world_model === 'corrected') result.was = old;
        } else if (places.length > 1) {
            result.note = `Answers from several cells: ${places.map(cell_text).join(' ')}. The world model was not changed. Two bots may have the same ID, or messages were misrouted.`;
        } else {
            result.note = 'No answer from the expected cell or the free cells nearby. The world model was not changed. The bot may be defective, moving or farther away; scan_cluster rebuilds the whole world model.';
        }
        if (others.length > 0) result.other_answers = others;
        return tool_result(result);
    } finally {
        set_search_running(false);
    }
} // locate_bot()


function show_markers(controller, { markers, clear }) {
    const cells = [];
    for (const { id, x, y, z: depth, color } of markers) {
        const bot = id ? find_by_id(controller, id) : null;
        if (id && !bot) return tool_error(`No bot with the ID ${id}. No marker was changed.`);
        if (!bot && [x, y, depth].includes(undefined)) return tool_error('A marker needs either "id" or x, y and z. No marker was changed.');
        cells.push({ x: Number(bot?.x ?? x), y: Number(bot?.y ?? y), z: Number(bot?.z ?? depth), color });
    }

    let visible = false;
    if (clear) visible = controller.apicall_gui_clear_markers().frontend_attached;
    for (const cell of cells) visible = controller.apicall_gui_set_marker(cell.x, cell.y, cell.z, 1.1, cell.color).frontend_attached;

    if (!visible) return tool_error('No WebGUI is open, nothing was shown.');
    return tool_result({ shown: cells.length, older_markers: clear ? 'removed' : 'kept' });
} // show_markers()


function register_care_tools(server, controller, may_move) {
    server.registerTool('show_markers', {
        title: 'Show markers',
        description: 'Draws colored, transparent cubes in the WebGUI, to show the user cells or bots. Nothing moves. Markers stay at their cell when a bot moves away. An empty list only removes the older markers.',
        inputSchema: z.object({
            markers: z.array(z.object({
                id: z.string().optional().describe('Bot ID, or give x, y, z'),
                x: z.number().int().optional(), y: z.number().int().optional().describe('height'), z: z.number().int().optional(),
                color: z.enum(COLORS).default('yellow')
            })).max(200),
            clear: z.boolean().default(true).describe('true = remove older markers first')
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }, async (args) => show_markers(controller, args));

    server.registerTool('get_help', {
        title: 'Get help',
        description: 'Background knowledge about the cluster and how to use these tools, by topic.',
        inputSchema: z.object({ topic: z.enum(TOPICS).default('overview') }),
        annotations: { readOnlyHint: true, openWorldHint: false }
    }, async ({ topic }) => tool_text(HELP[topic]));

    if (!may_move) return;

    server.registerTool('scan_cluster', {
        title: 'Scan the cluster',
        description: 'Asks the bots themselves where they are and updates the world model, then lists missing, new and changed bots. No bot moves. Takes about 10 to 45 seconds. '
                   + 'extend: keeps all known bots and only looks for more in the free cells next to them. '
                   + 'full: forgets the world model and builds it again; bots that do not answer are gone from it afterwards. Use full only if the world model is wrong.',
        inputSchema: z.object({ mode: z.enum(['extend', 'full']) }),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    }, async (args) => scan_cluster(controller, args));

    server.registerTool('locate_bot', {
        title: 'Locate a bot',
        description: 'Checks where a bot really is: asks its cell in the world model (or "near"), then the free cells around it, and corrects the world model if the bot answers from another cell. '
                   + 'Useful after an unconfirmed move. No bot moves, other bots stay unchanged in the world model.',
        inputSchema: z.object({
            id: z.string().describe('Bot ID, e.g. "B56"'),
            near: z.object({ x: z.number().int(), y: z.number().int().describe('height'), z: z.number().int() }).optional().describe('Cell to ask first')
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }, async (args) => locate_bot(controller, args));
} // register_care_tools()


module.exports = { register_care_tools };
