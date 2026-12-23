/**
 * help.js – texts of the MCP tool get_help
 */

const HELP = {
    overview: `SP-CellBots are cube-shaped robots that hold on to each other and climb over each other.
The BotController keeps a world model (positions and facings) and sends commands through MasterBots.
All other bots are reached through their neighbors, so the cluster must never fall apart.
Usual way of working: get_status and view_cluster -> check_only -> act -> compare the result.
All answers come from the world model, not from cameras. Only scan_cluster and locate_bot ask the bots.
Topics: coordinates, moving, building, maintenance, api.`,

    coordinates: `Integer grid, one bot per cell. The MasterBot MB is at (0,0,0).
+x right, +y up, +z away from the viewer (left-handed). y=0 is not always the lowest level.
Facing = direction of the front slot F. Slots: F front, B back, R right, L left, T top, D down.
Facing +x: R is -z, L is +z. Facing +z: R is +x, L is -x.`,

    moving: `move_bot: one bot, path found automatically. run_steps: up to 30 steps in order (move, turn, grab, release).
A bot cannot be reached while it travels; the tools wait for its confirmation.
In vehicle_kinematics mode a bot drives and turns like a vehicle and grabs with its back side.
"Move not completed ... uncertain" means the confirmation is missing. Use locate_bot before the next command for this bot.
The first command after a start sometimes reached a wrong bot. If a move is not confirmed, check with locate_bot.`,

    building: `1. design_structure with boxes, e.g. a gate 3 wide, 3 high at z=2:
   boxes: [{from:{x:2,y:1,z:2}, to:{x:4,y:3,z:2}}, {from:{x:3,y:1,z:2}, to:{x:3,y:2,z:2}, remove:true}]
2. start_morph with the name from the answer. 3. get_progress with wait_seconds until idle.
The bots are taken from the rest of the cluster, usually from the platform. Leave enough bots there.
Phase "stuck" = no plan found, nothing moved: change size, place or shape, or first restore the platform.
To go back, start_morph with the structure of the platform. For single bots, move_bot is simpler.`,

    maintenance: `locate_bot: one bot, a few seconds. Try it first.
scan_cluster extend: finds unknown bots, keeps all known ones. scan_cluster full: new world model from scratch.
Inactive bots do not answer and cannot move, they are obstacles.
show_markers shows cells to the user in the WebGUI. stop halts sequences and morphs, it is not an emergency stop.`,

    api: `These tools cover the common tasks. The full command set is the classic API of the BotController,
in the folder botcontroller: node api.js describe all. It works in parallel to these tools.
Simulated faults (inactive bots, interrupted moves) are deliberately not available here:
use node api.js in the folder cluster_sim.`
};

module.exports = { HELP, TOPICS: Object.keys(HELP) };
