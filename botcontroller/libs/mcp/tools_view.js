/**
 * tools_view.js – MCP tool view_cluster: the cluster as text map (level by level) or as image
 */

const z = require('zod/v4');
const {
    READ_ONLY, region_schema, tool_text, tool_image, tool_error,
    describe_bot, find_by_id, normalize_region, is_in_region, get_bounding_box
} = require('./tool_helpers');
const { render_cluster, VIEW_NAMES, MAX_VIEWS } = require('./cluster_renderer');

const MAX_CELLS = 4000;

// Seen from above like in the WebGUI: +x is right, +z points away from the viewer = up on the map
const ARROWS = { '+x': '→', '-x': '←', '+z': '↑', '-z': '↓', '+y': '▲', '-y': '▼', unknown: '?' };


// bots: entries from describe_bot(), all inside region { from, to }
function render_levels(bots, { from, to }) {
    const cells = new Map(bots.map((bot) =>
        [`${bot.x},${bot.y},${bot.z}`, bot.id + ARROWS[bot.facing] + (bot.inactive ? '!' : '')]));

    const columns = [];
    for (let x = from.x; x <= to.x; x++) columns.push(x);

    const width = Math.max(3, ...columns.map((x) => String(x).length), ...[...cells.values()].map((label) => label.length));
    const head_width = Math.max(String(from.z).length, String(to.z).length) + 2;
    const line = (head, labels) => (head.padEnd(head_width) + ' ' + labels.map((l) => l.padStart(width)).join(' ')).trimEnd();

    const out = [];
    for (let y = to.y; y >= from.y; y--) {
        const count = bots.filter((bot) => bot.y === y).length;
        if (count === 0) {
            out.push(`Level y=${y}: empty`, '');
            continue;
        }

        out.push(`Level y=${y} (${count} bots)`);
        out.push(line('x=', columns.map(String)));
        for (let row = to.z; row >= from.z; row--) {
            out.push(line(`z=${row}`, columns.map((x) => cells.get(`${x},${y},${row}`) ?? '.')));
        }
        out.push('');
    }
    return out.join('\n').trimEnd();
} // render_levels()


function view_as_image(controller, { region, views, highlight = [] }) {
    const unknown = highlight.filter((id) => !find_by_id(controller, id));
    if (unknown.length > 0) return tool_error(`No bot with this ID: ${unknown.join(', ')}.`);

    let bots = controller.bots;
    if (region) {
        const box = normalize_region(region);
        bots = bots.filter((bot) => is_in_region(bot, box));
    }
    if (bots.length === 0) return tool_error('There is no bot to draw' + (region ? ' in this region.' : ', the world model is empty.'));

    const marked = highlight.map((id) => describe_bot(controller, find_by_id(controller, id)))
        .map((bot) => `${bot.id} is at x=${bot.x}, y=${bot.y}, z=${bot.z}, facing ${bot.facing}.`);

    const png = render_cluster(bots.map((bot) => describe_bot(controller, bot)), { views, highlight });
    return tool_image(png,
        'Red-orange face = front side (F-slot). On the other faces, the tip of the red-orange arrow points to the front side. '
        + 'Blue = bot, purple = MasterBot, grey = inactive, yellow = highlighted. '
        + 'Straight views: numbers at the edges are coordinates, the third coordinate is in the title and below the ID of bots where it differs (darker = further away). '
        + 'Top view: a bot marked with a lower Y than its neighbors lies at the bottom of a gap, the cells above it are free.'
        + (marked.length > 0 ? '\nHighlighted: ' + marked.join(' ') : ''));
} // view_as_image()


function view_as_text(controller, { region }) {
    const box = region ? normalize_region(region) : get_bounding_box(controller.bots);
    if (!box) return tool_error('The world model is empty, no bots are known yet.');

    const cell_count = ['x', 'y', 'z'].reduce((n, axis) => n * (box.to[axis] - box.from[axis] + 1), 1);
    if (cell_count > MAX_CELLS) {
        return tool_error(`This region has ${cell_count} cells, the limit is ${MAX_CELLS}. Choose a smaller region.`);
    }

    const bots = controller.bots.filter((bot) => is_in_region(bot, box)).map((bot) => describe_bot(controller, bot));
    const legend = 'Seen from above, highest level first. x grows to the right, z grows upwards on the map (away from the viewer).\n'
                 + 'Arrow = facing: → +x, ← -x, ↑ +z, ↓ -z, ▲ +y, ▼ -y. "." = free cell, "!" = inactive bot.\n';

    return tool_text(legend + '\n' + render_levels(bots, box));
} // view_as_text()


function register_view_tools(server, controller) {
    server.registerTool('view_cluster', {
        title: 'View cluster',
        description: 'See the shape of the cluster: towers, gaps, free places. Without region: the whole cluster. '
                   + 'format "text": one grid per level (y) with all bot IDs and facing, exact and complete. '
                   + 'format "image": picture of the outside, good for the overall shape; hidden bots are not visible. '
                   + 'For exact positions rely on the text or on find_bots, not on the image.',
        inputSchema: z.object({
            format: z.enum(['text', 'image']).default('text'),
            region: region_schema.optional(),
            views: z.array(z.enum(VIEW_NAMES)).min(1).max(MAX_VIEWS).default(['oblique'])
                    .describe('Only for images: one or more views in one picture. front looks along +z, right looks along -x, top looks down.'),
            highlight: z.array(z.string()).optional().describe('Only for images: IDs of bots to draw in yellow. Their exact position and facing are added as text.')
        }),
        annotations: READ_ONLY
    }, async (args) => (args.format === 'image' ? view_as_image(controller, args) : view_as_text(controller, args)));
} // register_view_tools()


module.exports = { register_view_tools };
