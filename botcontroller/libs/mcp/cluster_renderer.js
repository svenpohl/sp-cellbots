/**
 * cluster_renderer.js – draws a bot cluster as PNG image
 *
 * Stand-alone: knows neither MCP nor the BotController nor Three.js and only
 * needs Node.js itself. Can be used by other tools as well:
 *
 *   const { render_cluster } = require('./cluster_renderer');
 *   const png = render_cluster(bots, { views: ['oblique', 'top'], highlight: ['B56'] });
 *
 *   node cluster_renderer.js bots.json out.png oblique,top
 *
 * bots: [{ id, x, y, z, facing: "+x" | "-x" | "+y" | "-y" | "+z" | "-z", masterbot?, inactive? }]
 *
 * Axes as in the BotController WebGUI (left-handed): +x right, +y up, +z away from the viewer.
 * Projection is orthographic, so equal distances look equal everywhere.
 */

const zlib = require('zlib');

// yaw: viewer walks around the cluster (0 = in front, 90 = at the +x side), pitch: looks down
const VIEWS = {
    front:        { yaw: 0,   pitch: 0 },
    right:        { yaw: 90,  pitch: 0 },
    back:         { yaw: 180, pitch: 0 },
    left:         { yaw: 270, pitch: 0 },
    top:          { yaw: 0,   pitch: 90 },
    oblique:      { yaw: 35,  pitch: 32 },
    oblique_back: { yaw: 215, pitch: 32 }
};
const MAX_VIEWS = 4;

const COLORS = {
    background: [246, 247, 249], text: [40, 44, 52], frame: [200, 204, 210], edge: [38, 44, 54],
    bot: [142, 176, 212], masterbot: [168, 138, 214], inactive: [172, 172, 172], highlight: [250, 212, 60],
    front: [222, 78, 40],
    x: [200, 40, 40], y: [30, 140, 50], z: [40, 80, 210]
};

const FACE_NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const FACING = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };

const SUPERSAMPLING = 2;
const ARROW_LENGTH = 0.4;       // arrow towards the front side, on the neighboring faces (face = 2)
const ARROW_WIDTH = 0.55;
const MARGIN = { left: 46, right: 18, top: 32, bottom: 40 };

// 5x7 pixel font, one number per row, highest bit = left pixel
const FONT = {
    '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
    '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8],
    '8': [14, 17, 17, 14, 17, 17, 14], '9': [14, 17, 17, 15, 1, 2, 12],
    A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28],
    E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
    I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
    M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
    Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
    U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
    Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
    ' ': [0, 0, 0, 0, 0, 0, 0], '-': [0, 0, 0, 31, 0, 0, 0], '+': [0, 4, 4, 31, 4, 4, 0], '_': [0, 0, 0, 0, 0, 0, 31],
    '?': [14, 17, 1, 2, 4, 0, 4]
};

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];


class Canvas {
    constructor(width, height, color) {
        this.width = width;
        this.height = height;
        this.data = new Uint8Array(width * height * 3);
        this.fill(0, 0, width, height, color);
    } // constructor()

    set(x, y, color) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
        this.data.set(color, (y * this.width + x) * 3);
    } // set()

    fill(x0, y0, width, height, color) {
        for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) this.set(x, y, color);
    } // fill()

    line(x0, y0, x1, y1, color) {
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
        for (let i = 0; i <= steps; i++) {
            const x = Math.round(x0 + (x1 - x0) * i / steps), y = Math.round(y0 + (y1 - y0) * i / steps);
            this.fill(x, y, 2, 2, color);
        }
    } // line()

    // Centered at (cx, cy)
    text(text, cx, cy, scale, color) {
        const left = Math.round(cx - text_width(text, scale) / 2), top = Math.round(cy - 3.5 * scale);
        [...text.toUpperCase()].forEach((char, i) => {
            (FONT[char] ?? FONT['?']).forEach((bits, row) => {
                for (let col = 0; col < 5; col++) {
                    if (bits & (16 >> col)) this.fill(left + (i * 6 + col) * scale, top + row * scale, scale, scale, color);
                }
            });
        });
    } // text()

    to_png() {
        const stride = this.width * 3;
        const raw = Buffer.alloc((stride + 1) * this.height);
        for (let y = 0; y < this.height; y++) raw.set(this.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);

        const chunk = (type, data) => {
            const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
            const out = Buffer.alloc(body.length + 8);
            out.writeUInt32BE(data.length, 0);
            body.copy(out, 4);
            out.writeUInt32BE(zlib.crc32(body), body.length + 4);
            return out;
        };
        const header = Buffer.alloc(13);
        header.writeUInt32BE(this.width, 0);
        header.writeUInt32BE(this.height, 4);
        header.set([8, 2, 0, 0, 0], 8);     // 8 bit, RGB

        return Buffer.concat([
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
            chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
        ]);
    } // to_png()

} // class Canvas


function text_width(text, scale) {
    return (text.length * 6 - 1) * scale;
} // text_width()


// right / up: picture directions, depth: away from the viewer (all in world coordinates)
function get_camera({ yaw, pitch }) {
    const a = yaw * Math.PI / 180, p = pitch * Math.PI / 180;
    const clean = (v) => v.map((n) => (Math.abs(n) < 1e-9 ? 0 : n));
    return {
        right: clean([Math.cos(a), 0, Math.sin(a)]),
        up:    clean([-Math.sin(a) * Math.sin(p), Math.cos(p), Math.cos(a) * Math.sin(p)]),
        depth: clean([-Math.sin(a) * Math.cos(p), -Math.sin(p), Math.cos(a) * Math.cos(p)])
    };
} // get_camera()


function body_color(bot, highlight) {
    if (highlight.has(String(bot.id).toUpperCase())) return COLORS.highlight;
    if (bot.inactive) return COLORS.inactive;
    return bot.masterbot ? COLORS.masterbot : COLORS.bot;
} // body_color()


// Visible faces of all bots. Faces between two touching bots are skipped.
// darken_depth: bots further away get darker, otherwise straight views would hide gaps and steps
function collect_faces(bots, camera, highlight, darken_depth) {
    const depth_of = (bot) => dot([bot.x, bot.y, bot.z], camera.depth);
    const nearest = bots.reduce((n, bot) => Math.min(n, depth_of(bot)), Infinity);
    const occupied = new Set(bots.map((bot) => `${bot.x},${bot.y},${bot.z}`));
    const faces = [];

    bots.forEach((bot, bot_index) => {
        const facing = FACING[bot.facing] ?? [0, 0, 0];
        const color = body_color(bot, highlight);
        const depth_light = darken_depth ? Math.max(0.4, 1 - 0.18 * (depth_of(bot) - nearest)) : 1;

        for (const normal of FACE_NORMALS) {
            const towards_viewer = -dot(normal, camera.depth);
            if (towards_viewer < 1e-6) continue;
            if (occupied.has(`${bot.x + normal[0]},${bot.y + normal[1]},${bot.z + normal[2]}`)) continue;

            const [side_a, side_b] = FACE_NORMALS.filter((n) => n[0] + n[1] + n[2] > 0 && dot(n, normal) === 0);
            // Upper faces are brightest, faces along z slightly darker than along x
            const light = depth_light * (darken_depth || normal[1] !== 0 ? 1 : (normal[0] !== 0 ? 0.9 : 0.8));
            const is_front = dot(normal, facing) === 1;

            faces.push({
                bot_index, side_a, side_b, towards_viewer,
                center: [bot.x + normal[0] / 2, bot.y + normal[1] / 2, bot.z + normal[2] / 2],
                color: (is_front ? COLORS.front : color).map((c) => c * light),
                arrow_color: darken_depth ? COLORS.front : COLORS.front.map((c) => c * light),
                arrow_a: dot(side_a, facing), arrow_b: dot(side_b, facing)
            });
        }
    });
    return faces;
} // collect_faces()


// Draws the faces with a depth buffer. Returns which face is seen at each pixel (-1 = none).
function draw_faces(canvas, faces, camera, project, px) {
    const depth_buffer = new Float64Array(canvas.width * canvas.height).fill(Infinity);
    const face_buffer = new Int32Array(canvas.width * canvas.height).fill(-1);
    const edge_px = Math.max(1, Math.min(SUPERSAMPLING * 1.5, px * 0.05));

    faces.forEach((face, face_index) => {
        const [cx, cy] = project(face.center);
        const half = (v) => [dot(v, camera.right) * px / 2, -dot(v, camera.up) * px / 2];
        const [ax, ay] = half(face.side_a), [bx, by] = half(face.side_b);
        const det = ax * by - ay * bx;
        if (Math.abs(det) < 1e-6) return;

        const edge_a = 1 - edge_px * Math.hypot(bx, by) / Math.abs(det), edge_b = 1 - edge_px * Math.hypot(ax, ay) / Math.abs(det);
        const depth = dot(face.center, camera.depth);
        const depth_a = dot(face.side_a, camera.depth) / 2, depth_b = dot(face.side_b, camera.depth) / 2;
        const reach_x = Math.abs(ax) + Math.abs(bx), reach_y = Math.abs(ay) + Math.abs(by);

        for (let y = Math.max(0, Math.floor(cy - reach_y)); y <= Math.min(canvas.height - 1, Math.ceil(cy + reach_y)); y++) {
            for (let x = Math.max(0, Math.floor(cx - reach_x)); x <= Math.min(canvas.width - 1, Math.ceil(cx + reach_x)); x++) {
                const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
                const s = (dx * by - dy * bx) / det, t = (dy * ax - dx * ay) / det;     // -1..1 on the face
                if (Math.abs(s) > 1 || Math.abs(t) > 1) continue;

                const index = y * canvas.width + x;
                const d = depth + s * depth_a + t * depth_b;
                if (d >= depth_buffer[index]) continue;
                depth_buffer[index] = d;
                face_buffer[index] = face_index;

                let color = face.color;
                // Triangle with its tip at the edge towards the front side
                const along = s * face.arrow_a + t * face.arrow_b, across = face.arrow_a !== 0 ? t : s;
                if ((face.arrow_a !== 0 || face.arrow_b !== 0) && along > 1 - ARROW_LENGTH
                    && Math.abs(across) < ARROW_WIDTH * (1 - along) / ARROW_LENGTH) color = face.arrow_color;
                if (Math.abs(s) > edge_a || Math.abs(t) > edge_b) color = COLORS.edge;
                canvas.set(x, y, color);
            }
        }
    });
    return face_buffer;
} // draw_faces()


function downsample(canvas, factor) {
    const out = new Canvas(canvas.width / factor, canvas.height / factor, COLORS.background);
    for (let y = 0; y < out.height; y++) {
        for (let x = 0; x < out.width; x++) {
            for (let c = 0; c < 3; c++) {
                let sum = 0;
                for (let j = 0; j < factor; j++) {
                    for (let i = 0; i < factor; i++) sum += canvas.data[((y * factor + j) * canvas.width + x * factor + i) * 3 + c];
                }
                out.data[(y * out.width + x) * 3 + c] = sum / (factor * factor);
            }
        }
    }
    return out;
} // downsample()


// The value of this axis that most visible bots share
function most_common_visible(bots, faces, face_buffer, axis) {
    const visible = new Set();
    for (const index of face_buffer) if (index >= 0) visible.add(faces[index].bot_index);

    const counts = new Map();
    for (const i of visible) counts.set(bots[i][axis], (counts.get(bots[i][axis]) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0][0];
} // most_common_visible()


// Writes each ID on the best visible face, as large as it fits.
// depth_axis (straight views only): the coordinate that the picture cannot show is written below the ID,
// but only where it differs from the usual value. Returns this usual value.
function draw_labels(canvas, bots, faces, face_buffer, camera, project, px, depth_axis) {
    const done = new Set();
    const usual_depth = depth_axis === null ? null : most_common_visible(bots, faces, face_buffer, depth_axis);
    const order = faces.map((face, index) => ({ face, index })).sort((a, b) => b.face.towards_viewer - a.face.towards_viewer);

    for (const { face, index } of order) {
        if (done.has(face.bot_index)) continue;

        const [x, y] = project(face.center);
        if (face_buffer[Math.floor(y) * canvas.width * SUPERSAMPLING + Math.floor(x)] !== index) continue;

        const extent = (v) => Math.abs(dot(face.side_a, v)) + Math.abs(dot(face.side_b, v));
        const label = String(bots[face.bot_index].id);
        const scale = Math.min(3, Math.floor(Math.min(
            extent(camera.right) * px * 0.6 / text_width(label, 1), extent(camera.up) * px * 0.6 / 7)));
        if (scale < 1) continue;

        const brightness = face.color[0] * 0.3 + face.color[1] * 0.6 + face.color[2] * 0.1;
        const color = brightness > 115 ? [16, 20, 28] : [255, 255, 255];
        const left = x / SUPERSAMPLING, top = y / SUPERSAMPLING;
        const depth = depth_axis === null ? null : bots[face.bot_index][depth_axis];
        const with_depth = depth !== usual_depth && px >= 40;
        canvas.text(label, left, with_depth ? top - 8 : top, scale, color);
        if (with_depth) canvas.text(depth_axis + depth, left, top + 11, 2, color);
        done.add(face.bot_index);
    }
    return usual_depth;
} // draw_labels()


const AXES = [['x', [1, 0, 0]], ['y', [0, 1, 0]], ['z', [0, 0, 1]]];

// Straight views: coordinates along the picture edges
function draw_ruler(canvas, camera, box, project_small, px_small) {
    const horizontal = AXES.findIndex(([, v]) => Math.abs(dot(v, camera.right)) > 0.999);
    const vertical = AXES.findIndex(([, v]) => Math.abs(dot(v, camera.up)) > 0.999);
    const step = Math.max(1, Math.ceil(26 / px_small));

    const ticks = (axis, draw) => {
        for (let n = box.min[axis]; n <= box.max[axis]; n += step) {
            const point = [...box.min];
            point[axis] = n;
            draw(String(n), project_small(point), COLORS[AXES[axis][0]]);
        }
    };
    ticks(horizontal, (label, [x], color) => canvas.text(label, x, canvas.height - 26, 2, color));
    ticks(vertical, (label, [, y], color) => canvas.text(label, 28, y, 2, color));
    canvas.text(AXES[horizontal][0], canvas.width - 10, canvas.height - 26, 2, COLORS[AXES[horizontal][0]]);
    canvas.text(AXES[vertical][0], 28, 16, 2, COLORS[AXES[vertical][0]]);
} // draw_ruler()


// Oblique views: small axis cross in the corner
function draw_axis_cross(canvas, camera) {
    const x0 = 58, y0 = canvas.height - 52, length = 32;
    for (const [name, v] of AXES) {
        const dx = dot(v, camera.right) * length, dy = -dot(v, camera.up) * length;
        canvas.line(x0, y0, x0 + dx, y0 + dy, COLORS[name]);
        canvas.text(name, x0 + dx * 1.4, y0 + dy * 1.4, 2, COLORS[name]);
    }
} // draw_axis_cross()


function render_view(bots, view_name, width, height, highlight) {
    const camera = get_camera(VIEWS[view_name]);
    const is_oblique = view_name.startsWith('oblique');
    const axis_range = (fn) => ['x', 'y', 'z'].map((axis) => bots.reduce((n, bot) => fn(n, bot[axis]), bots[0][axis]));
    const box = { min: axis_range(Math.min), max: axis_range(Math.max) };
    const center = box.min.map((n, i) => (n + box.max[i]) / 2);
    const size = box.min.map((n, i) => box.max[i] - n + 1);

    const extent = (v) => size.reduce((sum, n, i) => sum + n * Math.abs(v[i]), 0);
    const area = { width: width - MARGIN.left - MARGIN.right, height: height - MARGIN.top - MARGIN.bottom };
    const px_small = Math.min(110, area.width / extent(camera.right), area.height / extent(camera.up));

    const projector = (factor) => (point) => {
        const p = point.map((n, i) => n - center[i]);
        return [(MARGIN.left + area.width / 2 + dot(p, camera.right) * px_small) * factor,
                (MARGIN.top + area.height / 2 - dot(p, camera.up) * px_small) * factor];
    };
    const px = px_small * SUPERSAMPLING, project = projector(SUPERSAMPLING);

    const large = new Canvas(width * SUPERSAMPLING, height * SUPERSAMPLING, COLORS.background);
    const faces = collect_faces(bots, camera, highlight, !is_oblique);
    const face_buffer = draw_faces(large, faces, camera, project, px);

    const canvas = downsample(large, SUPERSAMPLING);
    const depth_axis = is_oblique ? null : AXES.find(([, v]) => Math.abs(dot(v, camera.depth)) > 0.999)[0];
    const usual_depth = draw_labels(canvas, bots, faces, face_buffer, camera, project, px_small, depth_axis);
    const title = view_name.replace('_', ' ') + (is_oblique ? '' : ` - ${depth_axis}${usual_depth} where not marked`);
    canvas.text(title, width / 2, 16, 2, COLORS.text);

    if (is_oblique) draw_axis_cross(canvas, camera);
    else draw_ruler(canvas, camera, box, projector(1), px_small);
    return canvas;
} // render_view()


/**
 * options.views:     names from VIEWS, 1 to 4 (default: oblique)
 * options.highlight: bot IDs to draw in yellow
 * Returns a Buffer with the PNG file.
 */
function render_cluster(bots, { views = ['oblique'], highlight = [] } = {}) {
    if (bots.length === 0) throw new Error('no bots to draw');
    if (views.length < 1 || views.length > MAX_VIEWS) throw new Error(`choose 1 to ${MAX_VIEWS} views`);
    for (const view of views) if (!VIEWS[view]) throw new Error(`unknown view "${view}", known: ${Object.keys(VIEWS).join(', ')}`);

    const columns = views.length === 1 ? 1 : 2, rows = Math.ceil(views.length / columns);
    // At most about 1.1 megapixels: LLM clients shrink larger images, which makes small text unreadable
    const [width, height] = views.length === 1 ? [960, 760] : [600, 470];
    const marked = new Set(highlight.map((id) => String(id).trim().toUpperCase()));

    const sheet = new Canvas(columns * width, rows * height, COLORS.background);
    views.forEach((view, i) => {
        const tile = render_view(bots, view, width, height, marked);
        const left = (i % columns) * width, top = Math.floor(i / columns) * height;
        for (let y = 0; y < height; y++) {
            sheet.data.set(tile.data.subarray(y * width * 3, (y + 1) * width * 3), ((top + y) * sheet.width + left) * 3);
        }
        if (left > 0) sheet.fill(left, top, 1, height, COLORS.frame);
        if (top > 0) sheet.fill(left, top, width, 1, COLORS.frame);
    });
    return sheet.to_png();
} // render_cluster()


module.exports = { render_cluster, VIEW_NAMES: Object.keys(VIEWS), MAX_VIEWS };


// Direct call: node cluster_renderer.js bots.json out.png [view,view,...]
if (require.main === module) {
    const fs = require('fs');
    const [input, output, views] = process.argv.slice(2);
    if (!input || !output) {
        console.error('Usage: node cluster_renderer.js <bots.json> <out.png> [' + Object.keys(VIEWS).join(',') + ']');
        process.exit(1);
    }
    const data = JSON.parse(fs.readFileSync(input, 'utf8'));
    fs.writeFileSync(output, render_cluster(data.bots ?? data, views ? { views: views.split(',') } : {}));
}
