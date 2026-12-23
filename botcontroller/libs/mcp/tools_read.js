/**
 * tools_read.js – read-only MCP tools: get_status, find_bots, get_bot
 *
 * These tools only look at the BotController world model. They never send
 * anything to the bots.
 */

const z = require('zod/v4');
const {
    READ_ONLY, region_schema,
    tool_result, tool_error,
    direction_name, is_masterbot, is_inactive, describe_bot, find_by_id,
    normalize_region, is_in_region, get_bounding_box
} = require('./tool_helpers');
const { get_activities, is_morph_moving, is_scan_running } = require('./activity');


function get_status(controller) {
    const morph = controller.apicall_get_morph_status();
    const masterbots = controller.bots.filter(is_masterbot);
    const moving = is_morph_moving(controller);

    return tool_result({
        version: String(controller.version ?? ''),
        bots: controller.bots.length - masterbots.length,
        masterbots: masterbots.length,
        total: controller.bots.length,
        inactive_bots: controller.bots.filter((bot) => is_inactive(controller, bot)).length,
        mobility_mode: String(controller.config.mobility_mode ?? 'full_edge').trim(),
        bounding_box: get_bounding_box(controller.bots),
        activities: get_activities(controller),
        scan_running: is_scan_running(controller),
        morph: {
            running: morph.running || moving,
            phase: moving ? 'moving' : morph.phase,
            calculation_progress: morph.progress, structure: morph.structure
        }
    });
} // get_status()


function find_bots(controller, { ids, region }) {
    let bots = controller.bots;
    let not_found = [];

    if (ids) {
        not_found = ids.filter((id) => !find_by_id(controller, id));
        const found = new Set(ids.map((id) => find_by_id(controller, id)));
        bots = bots.filter((bot) => found.has(bot));

        if (bots.length === 0) {
            return tool_error(`No bot with this ID: ${not_found.join(', ')}. Call find_bots without parameters to list all bots.`);
        }
    }

    if (region) {
        const box = normalize_region(region);
        bots = bots.filter((bot) => is_in_region(bot, box));
    }

    const result = { count: bots.length, bots: bots.map((bot) => describe_bot(controller, bot)) };
    if (not_found.length > 0) result.not_found = not_found;
    return tool_result(result);
} // find_bots()


function get_bot(controller, { id }) {
    const bot = find_by_id(controller, id);
    if (!bot) return tool_error(`No bot with the ID ${id}. Call find_bots without parameters to list all bots.`);

    const result = describe_bot(controller, bot);
    result.mobile = !is_masterbot(bot) && !(bot.mobility === false || bot.mobility === 'false' || bot.mobility == 0);

    const links = Object.values(controller.api_payload_links ?? {}).filter((link) => link?.attached === true);
    result.carries = controller.apicall_get_carried_payload_bot_id(bot.id);
    result.carried_by = links.find((link) => String(link.payload_bot_id) === String(bot.id))?.carrier_bot_id ?? null;

    result.neighbors = Object.entries(controller.apicall_get_neighbors(bot.id).neighbors).map(([slot, n]) => {
        const p = n.position;
        const entry = { slot, direction: direction_name(p.x - bot.x, p.y - bot.y, p.z - bot.z), bot: n.id ?? null };
        if (n.state === 'inactive') entry.inactive = true;
        return entry;
    });

    if (!is_masterbot(bot)) {
        const split = controller.apicall_would_split_cluster(bot.id);
        if (split.ok) {
            result.removal_splits_cluster = split.would_split_cluster;
            if (split.would_split_cluster) {
                result.would_be_disconnected = (split.disconnected_bots ?? []).map((b) => b?.id ?? b);
            }
        }
    }
    return tool_result(result);
} // get_bot()


function register_read_tools(server, controller) {
    server.registerTool('get_status', {
        title: 'Cluster status',
        description: 'Overview of the cluster: number of bots, mobility mode, bounding box, and what is running right now (activities, empty = idle). Good first call. '
                   + '"bots" does not include the MasterBots, total = bots + masterbots.',
        inputSchema: z.object({}),
        annotations: READ_ONLY
    }, async () => get_status(controller));

    server.registerTool('find_bots', {
        title: 'Find bots',
        description: 'Position and facing of bots, by ID and/or inside a region. Without parameters: all bots. '
                   + 'The data comes from the world model of the BotController, no bot is contacted.',
        inputSchema: z.object({
            ids: z.array(z.string()).min(1).optional().describe('Bot IDs, e.g. ["B56", "B65"]'),
            region: region_schema.optional()
        }),
        annotations: READ_ONLY
    }, async (args) => find_bots(controller, args));

    server.registerTool('get_bot', {
        title: 'Bot details',
        description: 'Details of one bot: position, facing, payload, the six neighbors (slot F/R/B/L/T/D of the bot plus world direction, bot = null means free cell), '
                   + 'and whether taking it away would split the cluster. '
                   + 'removal_splits_cluster = false does not mean that the bot has a free path to move.',
        inputSchema: z.object({ id: z.string().describe('Bot ID, e.g. "B56"') }),
        annotations: READ_ONLY
    }, async (args) => get_bot(controller, args));
} // register_read_tools()


module.exports = { register_read_tools };
