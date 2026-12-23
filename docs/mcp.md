[⬅️ Prev: LLM Collaboration](llm_collaboration.md)  —  [Back to Overview](../README.md)  —  [Next: Resilience & Error Recovery ➡️](resilience.md)

# 🔌 MCP – Control the Cluster with an LLM

The BotController contains an **MCP server** (*Model Context Protocol*). An LLM client such as Claude Code or GPT Astra can
connect to it and look at the cluster, move bots, design structures and build them – in plain language.

<p align="center">
  <img src="img/mcp_view_tree.png" width="800"/><br>
  <sub>A small Christmas tree, designed from four boxes and built via MCP. The picture itself comes from the MCP tool <code>view_cluster</code>.</sub>
</p>

---

## 🧭 MCP or API?

Both run in parallel and use the same world model.

| | MCP | [API](api.md) |
|---|---|---|
| Made for | LLM clients | humans, scripts, LLMs with shell access |
| Access | HTTP, port **3110** | `node api.js …`, TCP port **3100** |
| Scope | 15 tools for the common tasks | the full command set |
| Pictures | yes, `view_cluster` | – |
| Failure injection | deliberately not included | ClusterSim API, port 3101 |

---

## 🚀 Quickstart

1. Install the packages in the root folder (once, also after an update):

```bash
npm install
```

2. Check that MCP is enabled in `botcontroller/config.cfg`:

```
mcp               = true
mcp_config        = mcp.cfg
```

3. Start ClusterSim and BotController. The console shows:

```
[MCP] listening on http://127.0.0.1:3110/mcp (level: move)
```

4. Register the server in your LLM client, for example Claude Code:

```bash
claude mcp add --transport http cellbots http://127.0.0.1:3110/mcp
```

5. Start a new session and just ask:

> *Show me the cluster as a picture.*  
> *Put B53 on top of B61.*  
> *Build a gate, 3 wide and 3 high.*  
> *Rebuild the platform `base_72`.*

---

## 🧰 The 15 Tools

| Area | Tool | Purpose |
|------|------|---------|
| **Look** | `get_status` | Number of bots, mobility mode, running activities |
| | `find_bots` | Bots by ID or region |
| | `get_bot` | One bot in detail: position, facing, neighbors, payload |
| | `view_cluster` | The cluster as text map or as picture |
| **Move** | `move_bot` | Move one bot, the path is found automatically |
| | `run_steps` | Up to 30 steps in order: `move`, `turn`, `grab`, `release` |
| | `stop` | Halt a step sequence or a morph |
| **Build** | `list_structures` | All saved target structures |
| | `design_structure` | Design a structure from boxes, check and save it |
| | `start_morph` | Rebuild the cluster into a structure |
| | `get_progress` | Progress, or wait for the end |
| **Maintain** | `scan_cluster` | Ask the bots where they are and update the world model |
| | `locate_bot` | Find one bot and correct its position |
| | `show_markers` | Show cells or bots to the user in the WebGUI |
| | `get_help` | Background knowledge for the LLM |

### Conventions

- The primary MasterBot `MB` is at `(0,0,0)`. **+x** is right, **+y** is up, **+z** points away from the viewer.
- `facing` is the direction of the front side (F-slot), for example `+x` or `-z`.
- `move_bot`, `run_steps` and `design_structure` accept `check_only: true`: everything is checked, nothing moves.
- `stop` is not an emergency stop: a bot always finishes the command it has already received.

---

## 👁️ How the LLM Sees the Cluster

`view_cluster` draws the world model directly in the BotController. No browser is needed.

<p align="center">
  <img src="img/mcp_view_base.png" width="800"/><br>
  <sub><code>view_cluster {"format":"image","views":["top","oblique"]}</code> – the platform <code>base_72</code></sub>
</p>

- **Blue** = bot, **purple** = MasterBot, **grey** = inactive bot, **yellow** = highlighted
- A **red-orange face** is the front side of a bot; on the other faces an arrow points to the front side
- The numbers at the edges are the grid coordinates

For exact work the same view is available as text (`"format":"text"`):

```
Level y=0 (39 bots)
x=      0     1     2     3     4     5     6
z=5 hMB2→  B43→  B44↓  B46↓  B47↓  B48↓  B49↓
z=4     .  B42→  B58→  B67→  B63←  B59←  B50←
z=3     .  B41→  B72→  B68→  B64←  B60←  B51←
z=2 hMB1→  B40→  B73→  B69→  B65←  B61←  B52←
z=1     .  B39→  B71→  B70→  B66←  B62←  B53←
z=0   MB→  B30→  B45↑  B57↑  B56↑  B55↑  B54↑
```

---

## 🧪 Example 1: Move a Bot

Mark the bot and its target for the user:

```
show_markers {"markers":[{"id":"B53","color":"yellow"},{"x":5,"y":1,"z":2,"color":"green"}]}
```

<p align="center">
  <img src="img/mcp_webgui_markers.png" width="640"/><br>
  <sub>BotController WebGUI: B53 (yellow) and its target cell (green)</sub>
</p>

First check, then move:

```
move_bot {"id":"B53","x":5,"y":1,"z":2,"facing":"+z","check_only":true}
→ {"possible":true,"expected":{"id":"B53","x":5,"y":1,"z":2,"facing":"+z"},
   "path":[[6,0,1],[6,1,1],[5,1,1],[5,1,1],[5,1,2]]}

move_bot {"id":"B53","x":5,"y":1,"z":2,"facing":"+z"}
→ {"moved":true,"now":{"id":"B53","x":5,"y":1,"z":2,"facing":"+z"}}
```

`moved: true` means that the bot has confirmed the move. Several steps in one call:

```
run_steps {"steps":[
  {"action":"turn","id":"B53","facing":"-x"},
  {"action":"move","id":"B53","x":6,"y":0,"z":1,"facing":"-x"}]}
→ {"completed":true,"steps":2,"done":[…]}
```

---

## 🧪 Example 2: Build a Gate (Live from December 23, 2026)

A fresh Claude instance without any previous knowledge, connected via MCP only:

**👤 Human:**  
> Please build a gate in the middle of the platform: 3 wide, 3 high, with a doorway one bot wide and two bots high.
> Check the design first, and look at a picture at the end.

**🤖 LLM:** *(looks at the cluster, then designs the gate from two boxes, the second one cuts out the doorway)*

```
get_status {}
view_cluster {"format":"image","views":["oblique"]}

design_structure {"name":"gate","check_only":true,"boxes":[
  {"from":{"x":2,"y":1,"z":2},"to":{"x":4,"y":3,"z":2}},
  {"from":{"x":3,"y":1,"z":2},"to":{"x":3,"y":2,"z":2},"remove":true}]}
→ {"possible":true,"cells":7,"already_filled":0,"movable_bots":71}

design_structure { … the same without check_only … }
→ {"saved_as":"mcp_gate","replaced_older_version":false,"cells":7, …}

start_morph {"structure":"mcp_gate"}
→ {"started":true,"structure":"mcp_gate","algorithm":"parallel_vehicle_kinematics_2", …}

get_progress {"wait_seconds":45}
→ {"idle":true, … "phase":"finished","cells_filled":"7 of 7","structure_complete":true}

view_cluster {"format":"image","views":["oblique","front"]}
```

<p align="center">
  <img src="img/mcp_view_gate.png" width="800"/><br>
  <sub>The finished gate, seen through <code>view_cluster</code></sub>
</p>

> The gate is built — 3 wide (x=2–4), 3 high (y=1–3), centered on the platform at z=2, with a 1×2 doorway clearly visible in the front view.

---

## 🎄 Example 3: The Christmas Tree

Four boxes are enough for the tree at the top of this page:

```
design_structure {"name":"christmas_tree","boxes":[
  {"from":{"x":3,"y":1,"z":2},"to":{"x":3,"y":1,"z":2}},
  {"from":{"x":1,"y":2,"z":2},"to":{"x":5,"y":2,"z":2}},
  {"from":{"x":2,"y":3,"z":2},"to":{"x":4,"y":3,"z":2}},
  {"from":{"x":3,"y":4,"z":2},"to":{"x":3,"y":4,"z":2}}]}
start_morph  {"structure":"mcp_christmas_tree"}
get_progress {"wait_seconds":45}
```

<p align="center">
  <img src="img/mcp_webgui_tree.png" width="640"/><br>
  <sub>The same tree in the BotController WebGUI</sub>
</p>

Back to the platform:

```
start_morph {"structure":"base_72"}
```

Designs are saved as `botcontroller/structures/mcp_<name>.json`. Because of the prefix they never overwrite other
structures, and they can also be used in the WebGUI and with `node api.js morph_start`.

---

## 🛟 If a Bot Does Not Confirm

A bot cannot be reached while it travels. If its confirmation is missing, the tool says so instead of guessing:

```
move_bot → Move not completed. B53 got the command (move) but did not confirm it. …
locate_bot {"id":"B53"}
```

- `locate_bot` asks the expected cell and the free cells around it who is there, and corrects the world model
- `scan_cluster` with `extend` looks for unknown bots and keeps all known ones
- `scan_cluster` with `full` forgets the world model and builds it again

More about faults: [Resilience & Error Recovery](resilience.md)

---

## ⚙️ Configuration – `botcontroller/mcp.cfg`

| Setting | Meaning |
|---------|---------|
| `mcp_host` | `127.0.0.1` = this computer only (default) |
| `mcp_port` | Default `3110` |
| `mcp_level` | `read` = look only (8 tools), `move` = also move, build and scan (all 15 tools) |
| `mcp_remote` | `true` = access from other computers, see below (default `false`) |
| `mcp_allowed_hosts` | Names and addresses the clients use, separated by commas |

With `mcp = false` in `config.cfg` the server is not started at all.

---

## 🔐 Access from Other Computers

By default only programs on the same computer can use MCP. For a single other computer an SSH tunnel is the simplest way,
nothing has to be changed on the BotController:

```bash
ssh -N -L 3110:127.0.0.1:3110 <user>@<botcontroller-computer>
```

Direct access uses HTTPS and a token:

1. Create token and certificate in the folder `botcontroller` (needs `openssl`). The token is shown only once:

```bash
node libs/mcp/create_access.js my-computer.local
```

2. Close the classic API for the network in `config.cfg` – it has no login. `node api.js` still works on the same computer:

```
api_host          = 127.0.0.1
```

3. Switch on remote access in `mcp.cfg` and restart the BotController:

```
mcp_host          = 0.0.0.0
mcp_remote        = true
mcp_allowed_hosts = my-computer.local
```

4. Copy `mcp_access/cert.pem` to the other computer and register there:

```bash
export NODE_EXTRA_CA_CERTS=/path/to/cert.pem
claude mcp add --transport http cellbots https://my-computer.local:3110/mcp --header "Authorization: Bearer <token>"
```

If a protection is missing, the MCP server does not start and names the reason in the console.

> ⚠️ Never publish the folder `mcp_access/` and never pass on `key.pem`.  
> ⚠️ Open only port 3110 to the outside. The WebGUIs and the ClusterSim ports have no login.

---

## 💡 Good to Know

- The LLM sees the **world model** of the BotController, not the real bots. Only `scan_cluster` and `locate_bot` ask the bots.
- The first command shortly after a start sometimes reached a wrong bot. If a move is not confirmed, use `locate_bot`.
- `grab` uses the B-slot in `vehicle_kinematics` mode, the payload has to be directly behind the carrier.
- Morphs use the algorithms described in [Morphing](morphing.md). If no plan is found, the phase is `stuck`.
- The code is in `botcontroller/libs/mcp/`.

---

[⬅️ Back to Overview](../README.md)  
**Previous chapter:** [LLM Collaboration](llm_collaboration.md) | **Next chapter:** [Resilience & Error Recovery](resilience.md)
