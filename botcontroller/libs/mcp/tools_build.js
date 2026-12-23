/**
 * tools_build.js – MCP tools for building: list_structures, get_progress (always),
 * design_structure, start_morph (only if mcp_level = move)
 *
 * The morph algorithms are the ones of the BotController, these tools only start and watch them.
 */

const z = require('zod/v4');
const { READ_ONLY, region_schema, tool_result, tool_error } = require('./tool_helpers');
const { get_activities, get_unconfirmed_morph_bots, get_morph_moves, is_morph_moving } = require('./activity');
const { DIRECTIONS } = require('./steps');
const structures = require('./structures');
const { get_scan_result } = require('./scan');

const MAX_WAIT_S = 45;       // many MCP clients give up after 60 seconds
const START_DELAY_MS = 50;   // the calculation can block the BotController, so the answer is sent first


function list_structures(controller, { name }) {
    if (name) {
        const structure = structures.load(controller, name);
        if (!structure) return tool_error(`No usable structure "${name}". Call list_structures without parameters to see all names.`);

        return tool_result({
            ...structures.summarize(name, structure),
            fits_now: structures.assess(controller, structure.cells),
            cell_list: structures.list_cells(structure.cells)
        });
    }

    const list = structures.get_names(controller).map((entry) => {
        const structure = structures.load(controller, entry);
        return structure ? structures.summarize(entry, structure) : { name: entry, unusable: true };
    });
    return tool_result({ count: list.length, structures: list });
} // list_structures()


function design_structure(controller, { name, boxes, empty_area, check_only }) {
    const { cells, error } = structures.build_cells(boxes);
    if (error) return tool_error('Not saved. ' + error);

    const { problems, ...facts } = structures.assess(controller, cells);
    if (problems.length > 0) return tool_error('Not saved. ' + problems.join(' '));

    if (check_only) return tool_result({ possible: true, ...facts });

    const { full_name, replaced } = structures.save(name, cells, empty_area);
    controller.append_api_action_log('mcp_design_structure', { name: full_name }, { ok: true, cells: cells.length });
    return tool_result({ saved_as: full_name, replaced_older_version: replaced, ...facts });
} // design_structure()


function start_morph(controller, { structure: name, algorithm }) {
    const structure = structures.load(controller, name);
    if (!structure) return tool_error(`No usable structure "${name}". Call list_structures to see all names.`);

    const busy = get_activities(controller);
    if (busy.length > 0) return tool_error(`The cluster is busy: ${busy.join('; ')}. Wait with get_progress, or use the stop tool.`);

    const { problems, ...facts } = structures.assess(controller, structure.cells);
    if (problems.length > 0) return tool_error('Morph not started. ' + problems.join(' '));

    const algo = algorithm ?? controller.morphAlgorithms.find((entry) => entry.default)?.id;
    controller.apicall_update_morph_status({
        running: true, phase: 'starting', progress: 0, structure: name, algo,
        success: null, started_at: new Date().toISOString(), finished_at: null, message: 'Started via MCP'
    });

    setTimeout(() => {
        if (controller.morph_status.phase !== 'starting') return;   // stopped in the meantime

        let error = null;
        try {
            const answer = controller.apicall_morph_start(algo, name);
            if (!answer.ok) error = answer.error;
        } catch (e) {
            error = e.message;
        }
        if (error) {
            controller.apicall_update_morph_status({
                running: false, phase: 'failed', success: false, finished_at: new Date().toISOString(), message: error
            });
        }
        controller.append_api_action_log('mcp_start_morph', { structure: name, algo }, { ok: !error, error });
    }, START_DELAY_MS);

    const result = { started: true, structure: name, algorithm: algo, ...facts, next: 'Call get_progress to wait for the end.' };
    const editor = controller.voxeledit;
    if (editor?.donorIds?.size > 0) result.note = `The voxel editor limits this morph to ${editor.donorIds.size} donor bots.`;
    return tool_result(result);
} // start_morph()


function describe_morph(controller) {
    const status = controller.apicall_get_morph_status();
    if (!status.structure) return null;

    const moving = is_morph_moving(controller);
    const morph = {
        structure: status.structure, algorithm: status.algo,
        phase: moving ? 'moving' : status.phase,
        message: moving ? 'The bots are moving.' : status.message
    };
    if (status.running) morph.calculation_progress = status.progress;
    if (moving) {
        morph.moves = get_morph_moves(controller);
        morph.waiting_for = get_unconfirmed_morph_bots(controller);
    }

    const structure = structures.load(controller, status.structure);
    if (structure) {
        const filled = structures.count_filled(controller, structure.cells);
        morph.cells_filled = `${filled} of ${structure.cells.length}`;
        if (!moving && !status.running) {
            morph.structure_complete = filled === structure.cells.length;
            const left = structures.get_surplus_bots(controller, structure);
            if (left.length > 0) morph.left_in_empty_area = left;
        }
    }
    return morph;
} // describe_morph()


async function get_progress(controller, { wait_seconds }) {
    const deadline = Date.now() + wait_seconds * 1000;
    while (get_activities(controller).length > 0 && Date.now() < deadline) await controller.apicall_sleep(200);

    const activities = get_activities(controller);
    const result = { idle: activities.length === 0, activities };

    const morph = describe_morph(controller);
    if (morph) result.last_morph = morph;
    const scan = get_scan_result(controller);
    if (scan) result.last_scan = scan;
    return tool_result(result);
} // get_progress()


function register_build_tools(server, controller, may_move) {
    server.registerTool('list_structures', {
        title: 'List target structures',
        description: 'Without parameters: all saved structures a morph can build, with size and position. With "name": all cells of this structure and whether it fits to the cluster now. '
                   + 'The positions are absolute, a structure is always built at the same place.',
        inputSchema: z.object({ name: z.string().optional().describe('Name of one structure, for details') }),
        annotations: READ_ONLY
    }, async (args) => list_structures(controller, args));

    server.registerTool('get_progress', {
        title: 'Get progress',
        description: 'What is running now, and the state of the last morph and the last scan_cluster. With wait_seconds it waits until everything is finished, at most this long; call it again if "idle" is still false.',
        inputSchema: z.object({ wait_seconds: z.number().min(0).max(MAX_WAIT_S).default(0) }),
        annotations: READ_ONLY
    }, async (args) => get_progress(controller, args));

    if (!may_move) return;

    const box = z.object({
        ...region_schema.shape,
        facing: z.enum(Object.keys(DIRECTIONS)).optional().describe('Direction of the front side of these bots, only if it matters'),
        remove: z.boolean().optional().describe('true = cut these cells out of the boxes before')
    });

    server.registerTool('design_structure', {
        title: 'Design a structure',
        description: 'Describes a target structure with boxes and saves it for start_morph, nothing moves. Boxes are applied in order; with remove = true a box cuts cells out, e.g. for a doorway. '
                   + 'Checked: enough movable bots, connected to the cluster, no cell of a MasterBot. '
                   + 'List only the new structure, not the platform below it: the bots come from the rest of the cluster. '
                   + 'Saved as "mcp_<name>"; the same name replaces an older design.',
        inputSchema: z.object({
            name: z.string().regex(/^[a-z0-9_]{1,40}$/).describe('Small letters, digits and _'),
            boxes: z.array(box).min(1).max(100),
            empty_area: region_schema.optional().describe('Useful to rebuild an older structure: surplus bots in this box are used first. Some may stay there, get_progress lists them'),
            check_only: z.boolean().default(false).describe('true = only check, do not save')
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }, async (args) => design_structure(controller, args));

    server.registerTool('start_morph', {
        title: 'Start a morph',
        description: 'Rebuilds the cluster into a saved structure. The BotController plans all moves, then the bots carry them out. Answers at once; wait with get_progress, halt with stop. '
                   + 'Whether a plan exists is only known after the calculation: phase "stuck" means none was found and nothing has moved.',
        inputSchema: z.object({
            structure: z.string().describe('Name from list_structures or design_structure, e.g. "mcp_tower"'),
            algorithm: z.enum(controller.morphAlgorithms.map((entry) => entry.id)).optional().describe('Leave out for the default')
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    }, async (args) => start_morph(controller, args));
} // register_build_tools()


module.exports = { register_build_tools };
