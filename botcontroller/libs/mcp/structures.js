/**
 * structures.js – target structures for morphs: build from boxes, check, save, load
 *
 * Structures designed via MCP are saved as structures/mcp_<name>.json.
 * Because of this prefix they can never overwrite other structure files.
 */

const fs = require('fs');
const path = require('path');
const { direction_name, is_masterbot, is_inactive, normalize_region, is_in_region, get_bounding_box } = require('./tool_helpers');
const { DIRECTIONS } = require('./steps');

const STRUCTURES_DIR = path.resolve(__dirname, '..', '..', 'structures');
const PREFIX = 'mcp_';
const MAX_CELLS = 2000;
const NEIGHBORS = Object.values(DIRECTIONS);

const key_of = (cell) => `${Number(cell.x)},${Number(cell.y)},${Number(cell.z)}`;
const shifted = (cell, d) => ({ x: Number(cell.x) + d.x, y: Number(cell.y) + d.y, z: Number(cell.z) + d.z });


// Boxes in the given order -> list of target cells. A box with remove = true cuts cells out again.
function build_cells(boxes) {
    const cells = new Map();

    for (const box of boxes) {
        const { from, to } = normalize_region(box);
        const volume = (to.x - from.x + 1) * (to.y - from.y + 1) * (to.z - from.z + 1);
        if (volume > MAX_CELLS) return { error: `A box has ${volume} cells, at most ${MAX_CELLS} are allowed.` };

        for (let y = from.y; y <= to.y; y++) {
            for (let z = from.z; z <= to.z; z++) {
                for (let x = from.x; x <= to.x; x++) {
                    const cell = { x, y, z };
                    if (box.remove) {
                        cells.delete(key_of(cell));
                        continue;
                    }
                    if (box.facing) {
                        const d = DIRECTIONS[box.facing];
                        Object.assign(cell, { vx: d.x, vy: d.y, vz: d.z });
                    }
                    cells.set(key_of(cell), cell);
                }
            }
        }
        if (cells.size > MAX_CELLS) return { error: `More than ${MAX_CELLS} cells.` };
    }
    if (cells.size === 0) return { error: 'The structure has no cells.' };
    return { cells: [...cells.values()] };
} // build_cells()


// Groups of cells that are connected face to face
function get_parts(cells) {
    const open = new Map(cells.map((cell) => [key_of(cell), cell]));
    const parts = [];

    while (open.size > 0) {
        const [first_key, first] = open.entries().next().value;
        open.delete(first_key);
        const part = [first];
        for (const cell of part) {   // grows while it is being walked through
            for (const d of NEIGHBORS) {
                const key = key_of(shifted(cell, d));
                if (!open.has(key)) continue;
                part.push(open.get(key));
                open.delete(key);
            }
        }
        parts.push(part);
    }
    return parts;
} // get_parts()


const is_movable = (controller, bot) => !is_masterbot(bot) && !is_inactive(controller, bot)
    && !(bot.mobility === false || bot.mobility === 'false' || bot.mobility == 0);


// Does the structure fit to the cluster as it is now? Problems = the morph cannot succeed.
function assess(controller, cells) {
    const bots = new Map(controller.bots.map((bot) => [key_of(bot), bot]));
    const available = controller.bots.filter((bot) => is_movable(controller, bot)).length;
    const problems = [];

    // A cell that is already filled needs no movable bot
    const filled = cells.filter((cell) => bots.has(key_of(cell)));
    const fixed = filled.filter((cell) => !is_movable(controller, bots.get(key_of(cell)))).length;
    if (cells.length - fixed > available) problems.push(`${cells.length - fixed} movable bots needed, only ${available} available.`);

    const on_masterbot = filled.filter((cell) => is_masterbot(bots.get(key_of(cell))));
    if (on_masterbot.length > 0) problems.push(`Cells occupied by a MasterBot: ${on_masterbot.map((c) => `(${key_of(c)})`).join(' ')}.`);

    const touches_bot = (cell) => bots.has(key_of(cell)) || NEIGHBORS.some((d) => bots.has(key_of(shifted(cell, d))));
    const floating = get_parts(cells).filter((part) => !part.some(touches_bot));
    if (floating.length > 0) {
        problems.push(`Not connected to the cluster: ${floating.map((part) => `${part.length} cells around (${key_of(part[0])})`).join('; ')}.`);
    }

    return { cells: cells.length, already_filled: filled.length, movable_bots: available, problems };
} // assess()


function save(name, cells, empty_area) {
    const full_name = PREFIX + name;
    const file = path.join(STRUCTURES_DIR, full_name + '.json');
    const content = [...cells];

    if (empty_area) {
        const { from, to } = normalize_region(empty_area);
        content.unshift({ emptyArea: { ...from, x2: to.x, y2: to.y, z2: to.z } });
    }
    const replaced = fs.existsSync(file);
    fs.writeFileSync(file, '[\n' + content.map((entry) => JSON.stringify(entry)).join(',\n') + '\n]\n', 'utf8');
    return { full_name, replaced };
} // save()


function get_names(controller) {
    const names = new Set(controller.apicall_morph_get_structures().list ?? []);
    names.delete(':voxeledit');   // content of the voxel editor, not a saved structure
    return [...names];
} // get_names()


// -> { cells, empty_area } or null if the file is missing or not usable
function load(controller, name) {
    if (!get_names(controller).includes(name)) return null;

    try {
        const definition = controller.load_structure_definition(name);
        const cells = definition.structure.filter((cell) => [cell.x, cell.y, cell.z].every((v) => Number.isInteger(Number(v))));
        return cells.length > 0 ? { cells, empty_area: definition.emptyArea ?? null } : null;
    } catch {
        return null;
    }
} // load()


function summarize(name, { cells, empty_area }) {
    const facing = cells.some((cell) => cell.vx || cell.vy || cell.vz);
    return { name, cells: cells.length, box: get_bounding_box(cells), ...(facing ? { facing_defined: true } : {}), ...(empty_area ? { empty_area: true } : {}) };
} // summarize()


// Compact: [x, y, z] or [x, y, z, "+x"]
function list_cells(cells) {
    return cells.map((cell) => {
        const facing = direction_name(cell.vx ?? 0, cell.vy ?? 0, cell.vz ?? 0);
        return [Number(cell.x), Number(cell.y), Number(cell.z), ...(facing === 'unknown' ? [] : [facing])];
    });
} // list_cells()


function count_filled(controller, cells) {
    const occupied = new Set(controller.bots.map(key_of));
    return cells.filter((cell) => occupied.has(key_of(cell))).length;
} // count_filled()


// Bots in the empty area that do not belong to the structure
function get_surplus_bots(controller, { cells, empty_area: area }) {
    if (!area) return [];

    const box = normalize_region({ from: area, to: { x: area.x2, y: area.y2, z: area.z2 } });
    const wanted = new Set(cells.map(key_of));
    return controller.bots.filter((bot) => is_in_region(bot, box) && !wanted.has(key_of(bot))).map((bot) => String(bot.id));
} // get_surplus_bots()


module.exports = { get_surplus_bots, build_cells, assess, save, load, get_names, summarize, list_cells, count_filled };
