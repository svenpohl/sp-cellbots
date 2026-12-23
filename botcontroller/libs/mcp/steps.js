/**
 * steps.js – single steps of a bot (move, turn, grab, release): check, simulate, carry out.
 *
 * All checks use the world model of the BotController. A bot cannot be reached while it is
 * moving, so a step only counts as done when the bot has confirmed it (ALIFE).
 */

const { is_masterbot, is_inactive, describe_bot, find_by_id } = require('./tool_helpers');

const DIRECTIONS = {
    '+x': { x: 1, y: 0, z: 0 }, '-x': { x: -1, y: 0, z: 0 },
    '+y': { x: 0, y: 1, z: 0 }, '-y': { x: 0, y: -1, z: 0 },
    '+z': { x: 0, y: 0, z: 1 }, '-z': { x: 0, y: 0, z: -1 }
};

const CONFIRM_WAIT_MS = 20000;
const CHECK_INTERVAL_MS = 200;


const cell_key = (x, y, z) => `${Number(x)},${Number(y)},${Number(z)}`;


// Active bots that can be reached from the MasterBot. Inactive bots do not forward messages.
function get_reachable_ids(controller, left_out_ids) {
    const by_cell = new Map(controller.bots
        .filter((bot) => !left_out_ids.includes(String(bot.id)) && !is_inactive(controller, bot))
        .map((bot) => [cell_key(bot.x, bot.y, bot.z), bot]));

    const queue = [...by_cell.values()].filter((bot) => Number(bot.masterbot) === 1);
    const reached = new Set(queue.map((bot) => String(bot.id)));

    for (const bot of queue) {
        for (const d of Object.values(DIRECTIONS)) {
            const next = by_cell.get(cell_key(Number(bot.x) + d.x, Number(bot.y) + d.y, Number(bot.z) + d.z));
            if (next && !reached.has(String(next.id))) {
                reached.add(String(next.id));
                queue.push(next);
            }
        }
    }
    return reached;
} // get_reachable_ids()


// Bots that lose their connection as soon as this bot (with its payload) leaves
function get_cut_off_ids(controller, moving_ids) {
    const after = get_reachable_ids(controller, moving_ids);
    return [...get_reachable_ids(controller, [])].filter((id) => !moving_ids.includes(id) && !after.has(id));
} // get_cut_off_ids()


// Reason why this bot must not move to this cell, or null
function find_objection(controller, bot, target, facing) {
    if (is_masterbot(bot)) return `${bot.id} is a MasterBot and cannot move.`;
    if (is_inactive(controller, bot)) return `${bot.id} is inactive and cannot move.`;
    if (bot.mobility === false || bot.mobility === 'false' || bot.mobility == 0) return `${bot.id} is not mobile.`;

    const carrier = Object.values(controller.api_payload_links ?? {})
        .find((link) => link?.attached === true && String(link.payload_bot_id) === String(bot.id));
    if (carrier) return `${bot.id} is carried by ${carrier.carrier_bot_id}. Move the carrier instead.`;

    const here = describe_bot(controller, bot);
    if (here.x === target.x && here.y === target.y && here.z === target.z && (!facing || facing === here.facing)) {
        return `${bot.id} is already there, facing ${here.facing}.`;
    }

    const payload_id = controller.apicall_get_carried_payload_bot_id(bot.id);
    const moving_ids = [String(bot.id), ...(payload_id ? [String(payload_id)] : [])];

    const occupant = controller.bots.find((b) => cell_key(b.x, b.y, b.z) === cell_key(target.x, target.y, target.z));
    if (occupant && !moving_ids.includes(String(occupant.id))) return `The target cell is occupied by ${occupant.id}.`;

    if (controller.apicall_is_servicebay_cell(target.x, target.y, target.z)) {
        return 'The target cell is in the service bay: the bot would be taken out of the cluster there. move_bot does not do this.';
    }

    const cut_off = get_cut_off_ids(controller, moving_ids);
    if (cut_off.length > 0) {
        return `Without ${bot.id}, ${cut_off.length} bot(s) would lose their connection to the MasterBot: ${cut_off.slice(0, 10).join(', ')}${cut_off.length > 10 ? ', ...' : ''}.`;
    }
    return null;
} // find_objection()


// In vehicle_kinematics a bot carries its payload at the back, otherwise at the front
function get_grab_slot(controller) {
    return String(controller.config.mobility_mode ?? '').trim() === 'vehicle_kinematics' ? 'B' : 'F';
} // get_grab_slot()


// Move or turn: way to the target. Returns { error } or { target, facing, goal, path }
function check_move(controller, bot, step) {
    const target = step.action === 'turn'
        ? { x: Number(bot.x), y: Number(bot.y), z: Number(bot.z) }
        : { x: step.x, y: step.y, z: step.z };

    const objection = find_objection(controller, bot, target, step.facing);
    if (objection) return { error: objection };

    const goal = step.facing ? DIRECTIONS[step.facing] : null;
    const plan = controller.apicall_move_bot_to(bot.id, target.x, target.y, target.z, false, goal);
    if (plan.ok !== true || plan.executable !== true) {
        return {
            error: `No way found for ${bot.id} to (${target.x}, ${target.y}, ${target.z})${step.facing ? ' facing ' + step.facing : ''}: ${plan.error ?? plan.reason}. `
                 + 'The bot can only move along the surface of other bots and needs free cells on its way.'
        };
    }
    return { target, goal, path: plan.path };
} // check_move()


function check_grab(controller, bot, step) {
    const slot = get_grab_slot(controller);

    if (is_masterbot(bot) || is_inactive(controller, bot)) return { error: `${bot.id} cannot carry anything (MasterBot or inactive).` };

    const carried = controller.apicall_get_carried_payload_bot_id(bot.id);
    if (carried) return { error: `${bot.id} already carries ${carried}.` };

    const snapshot = controller.apicall_get_bot_snapshot(bot.id);
    const payload_id = controller.apicall_get_neighbor_bot_id_by_slot(snapshot, slot);
    const side = slot === 'B' ? 'back side (opposite to its facing)' : 'front side';

    if (!payload_id) return { error: `There is no bot at the ${side} of ${bot.id}. In this mobility mode a bot grabs with its ${side}.` };
    if (step.payload && payload_id.toUpperCase() !== step.payload.trim().toUpperCase()) {
        return { error: `At the ${side} of ${bot.id} is ${payload_id}, not ${step.payload}.` };
    }

    const payload = find_by_id(controller, payload_id);
    if (payload && is_masterbot(payload)) return { error: `${payload_id} is a MasterBot and must not be carried.` };
    if (controller.apicall_get_carried_payload_bot_id(payload_id)) return { error: `${payload_id} carries another bot itself.` };

    const other = Object.values(controller.api_payload_links ?? {}).find((link) => link?.attached === true && String(link.payload_bot_id) === payload_id);
    if (other) return { error: `${payload_id} is already carried by ${other.carrier_bot_id}.` };

    return { slot, payload_id };
} // check_grab()


function check_release(controller, bot) {
    const payload_id = controller.apicall_get_carried_payload_bot_id(bot.id);
    if (!payload_id) return { error: `${bot.id} does not carry anything.` };

    const payload = find_by_id(controller, payload_id);
    if (payload && controller.apicall_is_servicebay_cell(payload.x, payload.y, payload.z)) {
        return { error: `${payload_id} is in the service bay: it would be taken out of the cluster when released. This tool does not do this.` };
    }
    return { payload_id };
} // check_release()


// Nothing is sent. Returns { error } or { bot, ...details of the step }
function check_step(controller, step) {
    const bot = find_by_id(controller, step.id);
    if (!bot) return { error: `No bot with the ID ${step.id}.` };

    const check = { move: check_move, turn: check_move, grab: check_grab, release: check_release }[step.action];
    return { bot, ...check(controller, bot, step) };
} // check_step()


function describe_result(controller, step) {
    const now = describe_bot(controller, find_by_id(controller, step.id));
    const carries = controller.apicall_get_carried_payload_bot_id(now.id);
    if (carries) now.carries = carries;
    return now;
} // describe_result()


// Copy of the world model. The BotController functions work on it as usual, but the
// original stays untouched and nothing can be sent.
function create_sandbox(controller) {
    const copy_all = (list) => (list ?? []).map((bot) => Object.assign(Object.create(Object.getPrototypeOf(bot)), bot));
    const copy_links = Object.fromEntries(Object.entries(controller.api_payload_links ?? {}).map(([id, link]) => [id, { ...link }]));

    const sandbox = Object.assign(Object.create(controller), {
        bots: copy_all(controller.bots),
        detected_inactive_bots: copy_all(controller.detected_inactive_bots),
        api_payload_links: copy_links,
        api_grab_state_map: { ...controller.api_grab_state_map },
        api_servicebay_pending_recycle: { ...controller.api_servicebay_pending_recycle },
        api_ack_map: {},
        ws_gui: null,
        notify_frontend: () => false,
        apicall_gui_refresh: () => false,
        append_api_action_log: () => {},
        append_api_bot_history: () => {},
        apicall_raw_cmd: () => { throw new Error('The sandbox must not send commands'); }
    });
    sandbox.apicall_rebuild_botindex();
    return sandbox;
} // create_sandbox()


// Puts the expected result of a checked step into the sandbox
function simulate_step(sandbox, step, checked) {
    const { bot } = checked;

    if (step.action === 'grab') {
        sandbox.apicall_register_payload_link(bot.id, checked.payload_id, checked.slot, true);
        return;
    }
    if (step.action === 'release') {
        sandbox.apicall_clear_payload_link(bot.id);
        return;
    }

    const old_facing = { x: Number(bot.vector_x), y: Number(bot.vector_y), z: Number(bot.vector_z) };
    const end = checked.path.at(-1);
    const facing = checked.goal ?? (end.vx === undefined ? old_facing : { x: Number(end.vx), y: Number(end.vy), z: Number(end.vz) });

    Object.assign(bot, checked.target, { vector_x: facing.x, vector_y: facing.y, vector_z: facing.z });
    if (sandbox.apicall_get_carried_payload_bot_id(bot.id)) {
        sandbox.apicall_sync_payload_from_carrier(bot.id, checked.target, facing, [], old_facing);
    }
    sandbox.apicall_rebuild_botindex();
} // simulate_step()


// Confirmations are fetched by the BotController thread, here we only look (see activity.js)
async function wait_until(controller, is_done) {
    const deadline = Date.now() + CONFIRM_WAIT_MS;

    while (!is_done()) {
        if (Date.now() > deadline) return false;
        await controller.apicall_sleep(CHECK_INTERVAL_MS);
    }
    return true;
} // wait_until()


// Sends the command for a checked step and waits for the confirmation. Returns null or an error text.
// No await between check_step() and the command, so nothing can change in between.
async function carry_out_step(controller, step, checked) {
    const { bot } = checked;
    const from = describe_bot(controller, bot);
    let sent;

    if (step.action === 'grab') sent = controller.apicall_grab_bot(bot.id, checked.slot);
    else if (step.action === 'release') sent = controller.apicall_release_bot(bot.id);
    else sent = controller.apicall_move_bot_to(bot.id, checked.target.x, checked.target.y, checked.target.z, true, checked.goal);

    if (sent.executed !== true) return `The command could not be sent: ${sent.error ?? sent.reason ?? 'not accepted'}.`;

    const confirmed = Boolean(sent.ack_id) && await wait_until(controller, () => controller.apicall_get_ack(sent.ack_id)?.status === 'ack');
    if (confirmed) {
        controller.apicall_apply_ack_local_state(sent.ack_id);
        return null;
    }

    const situation = checked.target
        ? `It may be at (${checked.target.x}, ${checked.target.y}, ${checked.target.z}), at its old position (${from.x}, ${from.y}, ${from.z}) or in between. Position and facing in the world model are uncertain now. `
        : 'It is uncertain whether the payload is attached now. ';
    return `${bot.id} got the command (${step.action}) but did not confirm it. ${situation}`
        + 'Do not simply repeat it. locate_bot shows whether and where the bot can still be reached.';
} // carry_out_step()


module.exports = { DIRECTIONS, check_step, describe_result, create_sandbox, simulate_step, carry_out_step, wait_until };
