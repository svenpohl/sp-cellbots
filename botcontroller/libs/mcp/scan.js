/**
 * scan.js – structure scan via the bots, and what it changed in the world model
 */

const { describe_bot } = require('./tool_helpers');
const { is_scan_running } = require('./activity');

const MAX_LISTED = 30;

// { mode, before: Map(id -> bot), started, seconds }. One BotController per process, so one variable is enough.
let last_scan = null;


const snapshot = (controller) => new Map(controller.bots.map((bot) => [String(bot.id), describe_bot(controller, bot)]));


// full: forget the world model and find all bots again. extend: keep it and ask all free slots.
function start_scan(controller, mode) {
    const before = snapshot(controller);

    if (mode === 'extend') {
        const answer = controller.start_scan_resume(1);
        if (!answer.accepted) return answer.message;
    } else {
        controller.notify_frontend([{ event: 'clearscene' }, { event: 'refreshworld' }]);
        controller.adc_start_scan(1);
        if (controller.adc_scan_status !== 1) return 'no MasterBot is available for the scan';
    }
    last_scan = { mode, before, started: Date.now(), result: null };
    return null;
} // start_scan()


function shorten(list) {
    return list.length <= MAX_LISTED ? list : [...list.slice(0, MAX_LISTED), `... and ${list.length - MAX_LISTED} more`];
} // shorten()


function compare(before, after) {
    const place = (bot) => `(${bot.x},${bot.y},${bot.z}) ${bot.facing}`;
    const missing = [];
    const changed = [];

    for (const [id, old] of before) {
        const now = after.get(id);
        if (!now) missing.push({ id, was: place(old) });
        else if (place(now) !== place(old)) changed.push({ id, was: place(old), now: place(now) });
    }
    const added = [...after].filter(([id]) => !before.has(id)).map(([id, bot]) => ({ id, now: place(bot) }));

    return { missing: shorten(missing), new: shorten(added), changed: shorten(changed) };
} // compare()


// Result of the last scan started here, null if there was none. The first call after the end fixes the result:
// later movements do not belong to the scan.
function get_scan_result(controller) {
    if (!last_scan) return null;
    if (last_scan.result) return last_scan.result;
    if (is_scan_running(controller)) return { mode: last_scan.mode, running: true, bots_before: last_scan.before.size, bots_so_far: controller.bots.length };

    const after = snapshot(controller);
    const result = { mode: last_scan.mode, running: false, bots_before: last_scan.before.size, bots_after: after.size, ...compare(last_scan.before, after) };

    if (last_scan.mode === 'extend') {
        // An answer from another cell than expected is only reported by the BotController, not applied
        const pass = controller.apicall_get_scan_resume_report().passes[0];
        const mismatches = (pass?.position_mismatches ?? []).map((m) => ({
            id: m.bot_id, world_model: `(${m.expected.x},${m.expected.y},${m.expected.z})`, answered_from: `(${m.received.x},${m.received.y},${m.received.z})`
        }));
        if (mismatches.length > 0) result.position_doubtful = shorten(mismatches);
    }
    last_scan.result = result;
    last_scan.before = null;
    return result;
} // get_scan_result()


module.exports = { start_scan, get_scan_result };
