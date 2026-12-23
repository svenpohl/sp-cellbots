/**
 * tools_move.js – MCP tools that move bots: move_bot, run_steps, stop
 *
 * Only registered if mcp_level = move (see mcp.cfg).
 * Every step is checked before its command is sent, and only one step runs at a time.
 */

const z = require('zod/v4');
const { tool_result, tool_error } = require('./tool_helpers');
const {
    get_activities, get_unconfirmed_morph_bots, get_pending_acks,
    halt_morph, forget_morph_signals, halt_craters,
    start_run, end_run, get_run, halt_run
} = require('./activity');
const { DIRECTIONS, check_step, describe_result, create_sandbox, simulate_step, carry_out_step, wait_until } = require('./steps');

const MAX_STEPS = 30;
const TIME_BUDGET_MS = 35000;   // no new step after this time, many MCP clients give up after 60 seconds


const to_path = (checked) => checked.path?.map((p) => [p.x, p.y, p.z]);


// Without sending anything: carries out the steps in a copy of the world model
function try_steps(controller, steps) {
    const sandbox = create_sandbox(controller);
    const done = [];

    for (const step of steps) {
        const checked = check_step(sandbox, step);
        if (checked.error) return { done, error: checked.error };

        simulate_step(sandbox, step, checked);
        done.push({ step: done.length + 1, action: step.action, result: describe_result(sandbox, step), path: to_path(checked) });
    }
    return { done, error: null };
} // try_steps()


// Carries out the steps one after another, until the first problem
async function run(controller, steps) {
    const busy = get_activities(controller);
    if (busy.length > 0) {
        return { done: [], error: `The cluster is busy: ${busy.join('; ')}. Wait until get_status shows no activities. The stop tool can halt a morph or a step sequence.` };
    }

    const current = start_run(steps.length);
    const started = Date.now();
    const done = [];
    let error = null;
    let pause = null;

    try {
        for (const step of steps) {
            if (current.stop_requested) pause = 'Halted by the stop tool.';
            else if (Date.now() - started > TIME_BUDGET_MS) pause = 'Time limit of one call reached. Call run_steps again with the remaining steps.';
            if (pause) break;

            // Somebody else (api.js, WebGUI) may have started something in the meantime
            const others = get_activities(controller, false);
            if (others.length > 0) error = `The cluster is busy: ${others.join('; ')}.`;

            const checked = error ? null : check_step(controller, step);
            error = error ?? checked.error ?? await carry_out_step(controller, step, checked);
            controller.append_api_action_log('mcp_step', { ...step }, { ok: !error });
            if (error) break;

            done.push({ step: done.length + 1, action: step.action, result: describe_result(controller, step) });
            current.done = done.length;
        }
    } finally {
        end_run();
    }
    return { done, error, pause };
} // run()


async function move_bot(controller, { check_only, ...target }) {
    const step = { action: 'move', ...target };

    if (check_only) {
        const { done, error } = try_steps(controller, [step]);
        return error ? tool_error('Not possible. ' + error) : tool_result({ possible: true, expected: done[0].result, path: done[0].path });
    }

    const { done, error } = await run(controller, [step]);
    return error ? tool_error('Move not completed. ' + error) : tool_result({ moved: true, now: done[0].result });
} // move_bot()


async function run_steps(controller, { steps, check_only }) {
    const { done, error, pause } = check_only ? try_steps(controller, steps) : await run(controller, steps);
    const result = { completed: done.length === steps.length, steps: steps.length, done };

    if (check_only) {
        result.check_only = true;
        done.forEach((entry) => delete entry.path);
    }
    if (error) result.failed = { step: done.length + 1, ...steps[done.length], reason: error };
    if (pause) result.paused = { next_step: done.length + 1, reason: pause };

    return { ...tool_result(result), ...(error ? { isError: true } : {}) };
} // run_steps()


async function stop(controller) {
    const stopped = [];
    const was_running = halt_run();
    if (was_running) stopped.push('step sequence');
    if (halt_morph(controller)) stopped.push('morph');
    if (halt_craters(controller)) stopped.push('crater run');

    const commands = get_pending_acks(controller);
    const get_moving = () => [...new Set([
        ...get_unconfirmed_morph_bots(controller),
        ...commands.filter((ack) => ack.status === 'pending').map((ack) => String(ack.bot_id))
    ])];
    const finishing = get_moving();

    // Commands that are already on the way are finished by the bots
    await wait_until(controller, () => get_moving().length === 0 && !get_run());

    const unconfirmed = get_moving();
    if (stopped.includes('morph')) forget_morph_signals(controller);
    controller.append_api_action_log('mcp_stop', {}, { ok: unconfirmed.length === 0, stopped });

    const result = { stopped, finished_last_move: finishing.filter((id) => !unconfirmed.includes(id)), unconfirmed };
    if (stopped.length === 0 && finishing.length === 0) result.note = 'Nothing was moving.';
    if (unconfirmed.length > 0) result.note = 'The position of the unconfirmed bots is uncertain.';
    return tool_result(result);
} // stop()


function register_move_tools(server, controller) {
    server.registerTool('move_bot', {
        title: 'Move a bot',
        description: 'Moves one bot to a free cell and waits for its confirmation (usually a few seconds, at most about 20). The path is found automatically, a carried bot comes along. '
                   + 'Checked before anything moves: free path, nobody else moving, no bot cut off from the cluster. '
                   + 'The answer contains the position and facing after the move. Without "facing" the bot arrives in whatever direction its path ends.',
        inputSchema: z.object({
            id: z.string().describe('Bot ID, e.g. "B56"'),
            x: z.number().int(), y: z.number().int().describe('height'), z: z.number().int(),
            facing: z.enum(Object.keys(DIRECTIONS)).optional().describe('Direction of the front side after the move'),
            check_only: z.boolean().default(false).describe('true = only check whether the move is possible and return the path, nothing moves')
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }, async (args) => move_bot(controller, args));

    const id = z.string().describe('Bot ID, e.g. "B56"');
    const facing = z.enum(Object.keys(DIRECTIONS)).describe('Direction of the front side afterwards');

    server.registerTool('run_steps', {
        title: 'Run several steps',
        description: 'Carries out up to ' + MAX_STEPS + ' steps one after another, each after the confirmation of the one before. Ends at the first problem; steps that are done stay done. '
                   + 'move: like move_bot. turn: new facing in the same cell. grab: take hold of the neighbor bot, which then comes along when the carrier moves. release: let go of it. '
                   + 'In vehicle_kinematics mode a bot grabs with its back side, so the payload has to be directly behind it. '
                   + 'Use check_only first for longer plans: it tries all steps in a copy of the world model. '
                   + 'If the answer contains "paused", call again with the remaining steps.',
        inputSchema: z.object({
            steps: z.array(z.discriminatedUnion('action', [
                z.object({ action: z.literal('move'), id, x: z.number().int(), y: z.number().int().describe('height'), z: z.number().int(), facing: facing.optional() }),
                z.object({ action: z.literal('turn'), id, facing }),
                z.object({ action: z.literal('grab'), id: z.string().describe('ID of the carrier'), payload: z.string().optional().describe('Expected bot, for safety: any other bot is not grabbed') }),
                z.object({ action: z.literal('release'), id: z.string().describe('ID of the carrier') })
            ])).min(1).max(MAX_STEPS),
            check_only: z.boolean().default(false).describe('true = only check the whole sequence, nothing moves')
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    }, async (args) => run_steps(controller, args));

    server.registerTool('stop', {
        title: 'Stop',
        description: 'Halts a running step sequence (run_steps), morph or crater run, no matter who started it. Bots finish the command they already received, then stay where they are; nothing is moved back. '
                   + 'Waits up to 20 seconds for these last confirmations. A single step cannot be interrupted. This is not an emergency stop for hardware.',
        inputSchema: z.object({}),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }, async () => stop(controller));
} // register_move_tools()


module.exports = { register_move_tools };
