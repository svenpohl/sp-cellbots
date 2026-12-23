/**
 * activity.js – what is moving right now, and how to halt it.
 *
 * Used by the MCP tools only. Halting needs no change in the BotController:
 * morphs and crater runs both check their own state before each new command,
 * so they end as soon as this state is changed here.
 * A command that a bot has already received is always finished.
 *
 * Do not call apicall_poll_masterbot_queue() in the MCP tools: the BotController thread
 * fetches all confirmations every 100 ms anyway. The legacy queue on the masterbot_port
 * holds second copies of old answers (startup scan, morph signals like sig1 or FIN8).
 * Fetching them late puts bots back to former positions in the world model.
 */

const PENDING_ACK_MAX_AGE_MS = 30000;   // older unanswered commands count as lost


// Signals of morph commands that are sent but not confirmed yet
function get_unconfirmed_signals(controller) {
    const sequence = controller.self_assembly_obj;
    const signals = [];

    (sequence?.parsed ?? []).forEach((block, i) => {
        for (const command of block.instructions.slice(0, sequence.blockState[i])) {
            const signal = command.match(/;ALIFE;([^#;]+)/)?.[1];
            if (signal && !sequence.signals.has(signal)) signals.push(signal);
        }
    });
    return signals;
} // get_unconfirmed_signals()


function get_unconfirmed_morph_bots(controller) {
    return get_unconfirmed_signals(controller).map((signal) => String(controller.signal_botids?.[signal]?.thebotid ?? signal));
} // get_unconfirmed_morph_bots()


// Moves of the current morph sequence: how many are planned, how many are confirmed
function get_morph_moves(controller) {
    const sequence = controller.self_assembly_obj;
    const signals = (sequence?.parsed ?? []).flatMap((block) => block.instructions)
        .map((command) => command.match(/;ALIFE;([^#;]+)/)?.[1]).filter(Boolean);

    return { total: signals.length, confirmed: signals.filter((signal) => sequence.signals.has(signal)).length };
} // get_morph_moves()


// Single commands (move, rotation, ...) that are not confirmed yet, no matter who sent them
function get_pending_acks(controller) {
    return Object.values(controller.api_ack_map ?? {})
        .filter((ack) => ack.status === 'pending' && Date.now() - Date.parse(ack.created_ts) < PENDING_ACK_MAX_AGE_MS);
} // get_pending_acks()


// morph_status.running is already false while the bots carry out the calculated plan
function is_morph_moving(controller) {
    return controller.self_assembly_obj?.assembly_status === 1;
} // is_morph_moving()


function is_morph_calculating(controller) {
    return controller.morph_module_active === true || controller.apicall_get_morph_status().running === true;
} // is_morph_calculating()


function get_running_craters(controller) {
    return Object.values(controller.api_crater_runs ?? {}).filter((run) => run?.status?.running === true);
} // get_running_craters()


// While a scan is running, bot addresses are not final: a command could reach the wrong bot.
// apicall_get_scan_state() does not include the ADC scan, which also runs after every start.
function is_scan_running(controller) {
    if (controller.adc_scan_status === 1) return true;

    const scan = controller.apicall_get_scan_state();
    return [scan.level1, scan.level2, scan.radio, scan.resume].some((s) => s?.running === true);
} // is_scan_running()


// The step sequence of move_bot / run_steps. There is one BotController per process, so one variable is enough.
let current_run = null;

function start_run(total) {
    current_run = { total, done: 0, stop_requested: false };
    return current_run;
} // start_run()


function end_run() {
    current_run = null;
} // end_run()


function get_run() {
    return current_run;
} // get_run()


// The sequence ends after the step that is being carried out
function halt_run() {
    if (!current_run) return false;
    current_run.stop_requested = true;
    return true;
} // halt_run()


// locate_bot changes the world model while it is searching
let search_running = false;

function set_search_running(value) {
    search_running = value;
} // set_search_running()


// List of running activities, empty = idle
function get_activities(controller, include_run = true) {
    const list = [];

    if (include_run && current_run) list.push(`step sequence (${current_run.done} of ${current_run.total} steps done)`);

    if (is_morph_moving(controller)) list.push('morph (bots are moving)');
    else if (is_morph_calculating(controller)) list.push('morph (calculating)');
    if (get_running_craters(controller).length > 0) list.push('crater run');
    if (is_scan_running(controller)) list.push('structure scan');
    if (search_running) list.push('locate_bot search');

    const bots = get_pending_acks(controller).map((ack) => ack.bot_id);
    if (bots.length > 0) list.push(`command for ${bots.join(', ')} not confirmed yet`);
    return list;
} // get_activities()


function halt_morph(controller) {
    if (!is_morph_moving(controller) && !is_morph_calculating(controller)) return false;

    controller.self_assembly_obj.assembly_status = 0;   // no further command is sent
    controller.lastMorphLog = null;                     // the planned end positions are not valid any more

    // External morph module: end the calculation and ignore its result
    controller.morph_module_active = false;
    controller.morph_module = null;
    controller.morph_module_child?.kill();

    controller.apicall_update_morph_status({
        running: false, phase: 'stopped', success: false,
        finished_at: new Date().toISOString(), message: 'Stopped via MCP'
    });
    controller.notify_frontend_console('Morph stopped via MCP');
    return true;
} // halt_morph()


// After a halted morph: late copies of its signals must not change the world model any more.
// Only signals that are still expected stay known.
function forget_morph_signals(controller) {
    const expected = get_unconfirmed_signals(controller).filter((signal) => controller.signal_botids?.[signal]);

    controller.signal_botids = expected.length === 0 ? null
        : Object.fromEntries(expected.map((signal) => [signal, controller.signal_botids[signal]]));
} // forget_morph_signals()


// A crater run ends before its next step if its session id is no longer the current one
function halt_craters(controller) {
    const runs = get_running_craters(controller);

    for (const run of runs) {
        Object.assign(run.status, {
            session_id: ++controller.api_crater_counter,
            running: false, phase: 'stopped', success: false,
            finished_at: new Date().toISOString(), message: 'Stopped via MCP'
        });
    }
    return runs.length > 0;
} // halt_craters()


module.exports = {
    start_run, end_run, get_run, halt_run, set_search_running,
    get_activities, is_morph_moving, is_scan_running,
    get_unconfirmed_morph_bots, get_morph_moves, get_pending_acks,
    halt_morph, forget_morph_signals, halt_craters
};
