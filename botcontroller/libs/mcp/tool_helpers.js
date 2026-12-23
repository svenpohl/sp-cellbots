/**
 * tool_helpers.js – shared by the MCP tool files: results, schemas, bot descriptions
 */

const z = require('zod/v4');

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const cell_schema = z.object({ x: z.number().int(), y: z.number().int().describe('height'), z: z.number().int() });

const region_schema = z.object({ from: cell_schema, to: cell_schema })
    .describe('Box between two opposite corners, both included. Same corner twice = one cell.');


function tool_result(data) {
    return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
} // tool_result()


function tool_text(text) {
    return { content: [{ type: 'text', text }] };
} // tool_text()


function tool_image(png, text) {
    return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }, { type: 'text', text }] };
} // tool_image()


function tool_error(text) {
    return { content: [{ type: 'text', text }], isError: true };
} // tool_error()


// Vector -> "+x", "-z", ... ("unknown" if it is not exactly one axis)
function direction_name(vx, vy, vz) {
    const used = [['x', Number(vx)], ['y', Number(vy)], ['z', Number(vz)]].filter(([, value]) => value !== 0);

    if (used.length !== 1) return 'unknown';
    return (used[0][1] > 0 ? '+' : '-') + used[0][0];
} // direction_name()


function is_masterbot(bot) {
    return Number(bot.masterbot ?? 0) !== 0 || bot.id === 'masterbot';
} // is_masterbot()


function is_inactive(controller, bot) {
    if (bot.inactive === true || bot.inactive === 'true' || bot.inactive == 1) return true;

    return (controller.detected_inactive_bots ?? []).some((d) =>
        Number(d.x) === Number(bot.x) && Number(d.y) === Number(bot.y) && Number(d.z) === Number(bot.z));
} // is_inactive()


function describe_bot(controller, bot) {
    const entry = {
        id: String(bot.id), x: Number(bot.x), y: Number(bot.y), z: Number(bot.z),
        facing: direction_name(bot.vector_x, bot.vector_y, bot.vector_z)
    };

    // Only mention what is special, this keeps long lists short
    if (is_masterbot(bot)) entry.masterbot = true;
    if (is_inactive(controller, bot)) entry.inactive = true;
    return entry;
} // describe_bot()


function find_by_id(controller, id) {
    const wanted = id.trim().toUpperCase();
    return controller.bots.find((bot) => String(bot.id).toUpperCase() === wanted) ?? null;
} // find_by_id()


// Any two opposite corners -> { from: smallest corner, to: largest corner }
function normalize_region({ from, to }) {
    const pick = (fn) => ({ x: fn(from.x, to.x), y: fn(from.y, to.y), z: fn(from.z, to.z) });
    return { from: pick(Math.min), to: pick(Math.max) };
} // normalize_region()


function is_in_region(bot, { from, to }) {
    return ['x', 'y', 'z'].every((axis) => Number(bot[axis]) >= from[axis] && Number(bot[axis]) <= to[axis]);
} // is_in_region()


function get_bounding_box(bots) {
    if (bots.length === 0) return null;

    const pick = (fn) => {
        const of_axis = (axis) => fn(...bots.map((bot) => Number(bot[axis])));
        return { x: of_axis('x'), y: of_axis('y'), z: of_axis('z') };
    };
    return { from: pick(Math.min), to: pick(Math.max) };
} // get_bounding_box()


module.exports = {
    READ_ONLY, region_schema,
    tool_result, tool_text, tool_image, tool_error,
    direction_name, is_masterbot, is_inactive, describe_bot, find_by_id,
    normalize_region, is_in_region, get_bounding_box
};
