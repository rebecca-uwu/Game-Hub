/**
 * ============================================================================
 * MULTI-GAME ARCADE + WEBSOCKET MULTIPLAYER SERVER (server.js)
 * ============================================================================
 * Supports:
 *   • Crazy Cattle 3D Multiplayer Rooms
 *   • Gartic Phone Multiplayer Rooms (gp_* events)
 *   • Gartic.io Multiplayer Rooms (gio_* events)
 *   • Automatic HTTP routing for all 19 games in /games/
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_ROOM_SIZE = 12;

function resolveHtmlFile(candidates) {
    for (const relPath of candidates) {
        const fullPath = path.join(__dirname, relPath);
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
            return fullPath;
        }
    }
    return null;
}

// ============================================================================
// 1. MULTI-ROUTE HTTP SERVER
// ============================================================================
const server = http.createServer((req, res) => {
    try {
        const rawUrl = (req.url || '/').split('?')[0];
        const cleanRoute = rawUrl.replace(/\/+$/, '') || '/';

        if (cleanRoute === '/health') {
            const totalActive = rooms.size + gpRooms.size + gioRooms.size;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'ok', activeRooms: totalActive }));
            return;
        }

        let targetFile = null;

        if (cleanRoute === '/' || cleanRoute === '/index.html') {
            targetFile = resolveHtmlFile([
                path.join('games', 'index.html'),
                'index.html'
            ]);
        } else if (cleanRoute === '/crazy-cattle') {
            targetFile = resolveHtmlFile([
                path.join('games', 'crazy-cattle.html'),
                'crazy-cattle.html',
                'Crazy Cattle v2.5 - Ranked.html'
            ]);
        } else if (cleanRoute === '/aethelgard') {
            targetFile = resolveHtmlFile([
                path.join('games', 'aethelgard.html'),
                path.join('games', 'aethelgard_wave_survival_rpg_2.html'),
                'aethelgard.html'
            ]);
        } else if (cleanRoute === '/aether-core' || cleanRoute === '/game-3') {
            targetFile = resolveHtmlFile([
                path.join('games', 'aether-core.html'),
                path.join('games', 'aether_core_futuristic_incremental_simulation_3.html'),
                'aether-core.html'
            ]);
        } else if (cleanRoute === '/gartic-phone') {
            targetFile = resolveHtmlFile([
                path.join('games', 'gartic-phone.html'),
                path.join('games', 'gartic_phone_multiplayer.html'),
                'gartic-phone.html',
                'gartic_phone_multiplayer.html'
            ]);
        } else if (cleanRoute === '/gartic-io' || cleanRoute === '/gartic.io') {
            targetFile = resolveHtmlFile([
                path.join('games', 'gartic-io.html'),
                path.join('games', 'gartic_io_multiplayer.html'),
                'gartic-io.html',
                'gartic_io_multiplayer.html'
            ]);
        } else {
            // Allow letters, numbers, underscores, hyphens, and single dots (e.g., agar.io)
            const slug = cleanRoute.replace(/^\//, '').replace(/[^a-zA-Z0-9_.-]/g, '');
            if (slug && !slug.includes('..')) {
                const fileName = slug.endsWith('.html') ? slug : `${slug}.html`;
                const hyphenName = fileName.replace(/\./g, '-').replace(/-html$/, '.html');
                targetFile = resolveHtmlFile([
                    path.join('games', fileName),
                    path.join('games', hyphenName),
                    fileName,
                    hyphenName
                ]);
            }
        }

        if (targetFile) {
            const html = fs.readFileSync(targetFile, 'utf8');
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-cache'
            });
            res.end(html);
            return;
        }

        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
            <body style="font-family:sans-serif;background:#121512;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;">
                <div>
                    <h1 style="color:#fbbf24;">404 — Game Not Found</h1>
                    <p style="color:#d6d3d1;">Place your HTML game file inside the <code>games/</code> folder and refresh!</p>
                    <a href="/" style="display:inline-block;margin-top:12px;padding:10px 20px;background:#f59e0b;color:#000;font-weight:bold;border-radius:12px;text-decoration:none;">← Back to Arcade Hub</a>
                </div>
            </body>
        `);
    } catch (err) {
        console.error('HTTP Server Error:', err);
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
    }
});

// ============================================================================
// 2. SHARED WEBSOCKET UTILITIES
// ============================================================================
const wss = new WebSocketServer({ server });
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(existingMap, length = 4) {
    for (let attempt = 0; attempt < 60; attempt++) {
        let code = '';
        for (let i = 0; i < length; i++) {
            code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
        }
        if (!existingMap.has(code)) return code;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, length);
}

function sanitizeString(val, fallback, maxLen = 18) {
    if (typeof val !== 'string') return fallback;
    const cleaned = val.replace(/[<>]/g, '').trim();
    return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function sendJson(ws, payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        try {
            ws.send(JSON.stringify(payload));
        } catch (err) {
            console.warn('WebSocket send error:', err.message);
        }
    }
}

function broadcastToMapMembers(membersMap, payload, excludeClientId = null) {
    if (!membersMap) return;
    const raw = JSON.stringify(payload);
    for (const [id, member] of membersMap.entries()) {
        if (excludeClientId && id === excludeClientId) continue;
        if (member.ws && member.ws.readyState === WebSocket.OPEN) {
            try {
                member.ws.send(raw);
            } catch (err) {
                console.warn(`Broadcast error to ${id}:`, err.message);
            }
        }
    }
}

// ============================================================================
// 3. CRAZY CATTLE 3D ROOMS
// ============================================================================
const rooms = new Map();

function serializeRoster(room) {
    const list = [];
    for (const [id, m] of room.members.entries()) {
        list.push({
            id,
            name: m.name,
            breed: m.breed,
            skinStyle: m.skinStyle,
            hatId: m.hatId,
            isHost: id === room.hostId
        });
    }
    return list;
}

function broadcastLobbyState(room) {
    if (!room) return;
    broadcastToMapMembers(room.members, {
        type: 'lobby_state',
        code: room.code,
        hostId: room.hostId,
        biome: room.biome,
        inMatch: room.inMatch,
        players: serializeRoster(room)
    });
}

function removeClientFromRoom(client) {
    if (!client.roomCode) return;
    const room = rooms.get(client.roomCode);
    client.roomCode = null;
    if (!room) return;

    room.members.delete(client.id);
    if (room.members.size === 0) {
        rooms.delete(room.code);
        return;
    }
    if (room.hostId === client.id) {
        room.hostId = room.members.keys().next().value;
    }
    broadcastToMapMembers(room.members, {
        type: 'player_left',
        id: client.id,
        newHostId: room.hostId
    });
    broadcastLobbyState(room);
}

// ============================================================================
// 4. GARTIC PHONE MULTIPLAYER ROOMS (gp_* protocol)
// ============================================================================
const gpRooms = new Map();

function broadcastGpState(room) {
    if (!room) return;
    broadcastToMapMembers(room.members, {
        type: 'gp_state',
        room: room.state,
        entries: room.entries
    });
}

function removeClientFromGpRoom(client) {
    if (!client.gpRoomCode) return;
    const room = gpRooms.get(client.gpRoomCode);
    client.gpRoomCode = null;
    if (!room) return;

    room.members.delete(client.id);
    const st = room.state;
    if (st.players && st.players[client.id]) {
        delete st.players[client.id];
    }
    st.playerOrder = (st.playerOrder || []).filter(uid => uid !== client.id);

    const remainingHumans = st.playerOrder.filter(uid => st.players[uid] && !st.players[uid].isBot);
    if (remainingHumans.length === 0) {
        gpRooms.delete(room.code);
        return;
    }
    if (!remainingHumans.includes(st.hostId)) {
        st.hostId = remainingHumans[0];
    }
    broadcastGpState(room);
}

// ============================================================================
// 5. GARTIC.IO MULTIPLAYER ROOMS (gio_* protocol)
// ============================================================================
const gioRooms = new Map();

function broadcastGioState(room) {
    if (!room) return;
    broadcastToMapMembers(room.members, {
        type: 'gio_state',
        room: room.state
    });
}

function removeClientFromGioRoom(client) {
    if (!client.gioRoomCode) return;
    const room = gioRooms.get(client.gioRoomCode);
    client.gioRoomCode = null;
    if (!room) return;

    room.members.delete(client.id);
    const st = room.state;
    const leavingName = st.players?.[client.id]?.name || 'Player';
    if (st.players && st.players[client.id]) {
        delete st.players[client.id];
    }

    const remainingHumans = Object.keys(st.players || {}).filter(uid => !st.players[uid].isBot);
    if (remainingHumans.length === 0) {
        gioRooms.delete(room.code);
        return;
    }
    if (!remainingHumans.includes(st.hostId)) {
        st.hostId = remainingHumans[0];
    }
    broadcastToMapMembers(room.members, {
        type: 'gio_chat',
        msg: { sender: 'System', text: `${leavingName} left the room.`, kind: 'system', ts: Date.now() }
    });
    broadcastGioState(room);
}

// ============================================================================
// 6. WEBSOCKET MESSAGE ROUTER
// ============================================================================
wss.on('connection', (ws) => {
    const client = {
        id: crypto.randomBytes(6).toString('hex'),
        ws,
        roomCode: null,
        gpRoomCode: null,
        gioRoomCode: null
    };

    sendJson(ws, { type: 'welcome', id: client.id });

    ws.on('message', (rawBuffer) => {
        let msg;
        try {
            msg = JSON.parse(rawBuffer.toString());
        } catch (_err) {
            return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        switch (msg.type) {
            // ---------------- CRAZY CATTLE 3D ----------------
            case 'create_room': {
                removeClientFromRoom(client);
                const code = generateRoomCode(rooms, 4);
                const biome = ['meadow', 'alpine', 'volcanic'].includes(msg.biome) ? msg.biome : 'meadow';
                const room = {
                    code,
                    hostId: client.id,
                    biome,
                    inMatch: false,
                    members: new Map()
                };
                room.members.set(client.id, {
                    ws,
                    name: sanitizeString(msg.name, 'Rancher', 16),
                    breed: sanitizeString(msg.breed, 'holstein', 16),
                    skinStyle: sanitizeString(msg.skinStyle, 'holstein', 24),
                    hatId: sanitizeString(msg.hatId, 'none', 24)
                });
                rooms.set(code, room);
                client.roomCode = code;
                broadcastLobbyState(room);
                break;
            }

            case 'join_room': {
                const targetCode = sanitizeString(msg.code, '', 4).toUpperCase();
                const room = rooms.get(targetCode);
                if (!room) {
                    sendJson(ws, { type: 'error', message: `Room "${targetCode}" not found.` });
                    return;
                }
                if (room.inMatch) {
                    sendJson(ws, { type: 'error', message: `Room "${targetCode}" is already in a match!` });
                    return;
                }
                if (room.members.size >= MAX_ROOM_SIZE) {
                    sendJson(ws, { type: 'error', message: `Room "${targetCode}" is full (12/12).` });
                    return;
                }
                removeClientFromRoom(client);
                room.members.set(client.id, {
                    ws,
                    name: sanitizeString(msg.name, 'Rancher', 16),
                    breed: sanitizeString(msg.breed, 'holstein', 16),
                    skinStyle: sanitizeString(msg.skinStyle, 'holstein', 24),
                    hatId: sanitizeString(msg.hatId, 'none', 24)
                });
                client.roomCode = targetCode;
                broadcastLobbyState(room);
                break;
            }

            case 'leave_room':
                removeClientFromRoom(client);
                break;

            case 'update_loadout': {
                if (!client.roomCode) return;
                const room = rooms.get(client.roomCode);
                if (!room) return;
                const member = room.members.get(client.id);
                if (!member) return;

                member.name = sanitizeString(msg.name, member.name, 16);
                member.breed = sanitizeString(msg.breed, member.breed, 16);
                member.skinStyle = sanitizeString(msg.skinStyle, member.skinStyle, 24);
                member.hatId = sanitizeString(msg.hatId, member.hatId, 24);

                if (room.hostId === client.id && ['meadow', 'alpine', 'volcanic'].includes(msg.biome)) {
                    room.biome = msg.biome;
                }
                broadcastLobbyState(room);
                break;
            }

            case 'start_match': {
                if (!client.roomCode) return;
                const room = rooms.get(client.roomCode);
                if (!room || room.hostId !== client.id) return;

                if (['meadow', 'alpine', 'volcanic'].includes(msg.biome)) {
                    room.biome = msg.biome;
                }
                room.inMatch = true;
                broadcastToMapMembers(room.members, {
                    type: 'match_started',
                    biome: room.biome,
                    roster: serializeRoster(room)
                });
                break;
            }

            case 'return_lobby': {
                if (!client.roomCode) return;
                const room = rooms.get(client.roomCode);
                if (!room || room.hostId !== client.id) return;
                room.inMatch = false;
                broadcastLobbyState(room);
                break;
            }

            case 'state': {
                if (!client.roomCode) return;
                const room = rooms.get(client.roomCode);
                if (!room || !room.inMatch) return;
                broadcastToMapMembers(
                    room.members,
                    {
                        type: 'state',
                        id: client.id,
                        x: Number(msg.x) || 0,
                        y: Number(msg.y) || 0,
                        z: Number(msg.z) || 0,
                        vx: Number(msg.vx) || 0,
                        vy: Number(msg.vy) || 0,
                        vz: Number(msg.vz) || 0,
                        yaw: Number(msg.yaw) || 0,
                        pitch: Number(msg.pitch) || 0,
                        roll: Number(msg.roll) || 0,
                        isCharging: Boolean(msg.isCharging),
                        grounded: Boolean(msg.grounded)
                    },
                    client.id
                );
                break;
            }

            case 'impulse': {
                if (!client.roomCode || typeof msg.targetId !== 'string') return;
                const room = rooms.get(client.roomCode);
                if (!room || !room.inMatch) return;
                const target = room.members.get(msg.targetId);
                if (target) {
                    sendJson(target.ws, {
                        type: 'impulse',
                        fromId: client.id,
                        ix: Number(msg.ix) || 0,
                        iy: Number(msg.iy) || 0,
                        iz: Number(msg.iz) || 0,
                        ragdoll: Boolean(msg.ragdoll)
                    });
                }
                break;
            }

            case 'eliminated': {
                if (!client.roomCode) return;
                const room = rooms.get(client.roomCode);
                if (!room || !room.inMatch) return;
                broadcastToMapMembers(
                    room.members,
                    {
                        type: 'eliminated',
                        id: client.id,
                        killerId: typeof msg.killerId === 'string' ? msg.killerId : null
                    },
                    client.id
                );
                break;
            }

            // ---------------- GARTIC PHONE ----------------
            case 'gp_create': {
                removeClientFromGpRoom(client);
                const code = generateRoomCode(gpRooms, 5);
                const nick = sanitizeString(msg.name, 'HostPlayer', 16);
                const avatar = sanitizeString(msg.avatar, '🦊', 6);
                const roomState = {
                    code,
                    hostId: client.id,
                    mode: 'normal',
                    status: 'lobby',
                    playerOrder: [client.id],
                    currentStep: 0,
                    totalSteps: 1,
                    stepStartTime: Date.now(),
                    stepDuration: 60,
                    submittedUids: [],
                    albumBookIndex: 0,
                    albumRevealStep: 0,
                    matchEpoch: 1,
                    players: {
                        [client.id]: {
                            uid: client.id,
                            name: nick,
                            avatar,
                            isBot: false,
                            joinedAt: Date.now()
                        }
                    }
                };
                const room = { code, state: roomState, entries: {}, members: new Map() };
                room.members.set(client.id, { ws });
                gpRooms.set(code, room);
                client.gpRoomCode = code;
                broadcastGpState(room);
                break;
            }

            case 'gp_join': {
                const code = sanitizeString(msg.code, '', 6).toUpperCase();
                const room = gpRooms.get(code);
                if (!room) {
                    sendJson(ws, { type: 'gp_error', message: `Room "${code}" not found!` });
                    return;
                }
                if (room.state.status !== 'lobby' && !room.state.players?.[client.id]) {
                    sendJson(ws, { type: 'gp_error', message: 'That match is already in progress!' });
                    return;
                }
                if ((room.state.playerOrder || []).length >= MAX_ROOM_SIZE) {
                    sendJson(ws, { type: 'gp_error', message: 'Room is full (12/12)!' });
                    return;
                }
                removeClientFromGpRoom(client);
                const nick = sanitizeString(msg.name, 'Friend', 16);
                const avatar = sanitizeString(msg.avatar, '🐼', 6);
                room.state.players[client.id] = {
                    uid: client.id,
                    name: nick,
                    avatar,
                    isBot: false,
                    joinedAt: Date.now()
                };
                if (!room.state.playerOrder.includes(client.id)) {
                    room.state.playerOrder.push(client.id);
                }
                room.members.set(client.id, { ws });
                client.gpRoomCode = code;
                broadcastGpState(room);
                break;
            }

            case 'gp_update': {
                if (!client.gpRoomCode) return;
                const room = gpRooms.get(client.gpRoomCode);
                if (!room || !msg.patch || typeof msg.patch !== 'object') return;
                if (msg.resetEntries) {
                    room.entries = {};
                }
                Object.assign(room.state, msg.patch);
                broadcastGpState(room);
                break;
            }

            case 'gp_entry': {
                if (!client.gpRoomCode || !msg.entry) return;
                const room = gpRooms.get(client.gpRoomCode);
                if (!room) return;
                const e = msg.entry;
                const key = `${e.bookOwnerId}_${e.step}`;
                room.entries[key] = e;

                if (msg.markSubmittedUid) {
                    const set = new Set(room.state.submittedUids || []);
                    set.add(msg.markSubmittedUid);
                    room.state.submittedUids = Array.from(set);
                }
                broadcastGpState(room);
                break;
            }

            case 'gp_leave':
                removeClientFromGpRoom(client);
                break;

            // ---------------- GARTIC.IO ----------------
            case 'gio_create': {
                removeClientFromGioRoom(client);
                const code = generateRoomCode(gioRooms, 5);
                const nick = sanitizeString(msg.name, 'Artist', 16);
                const avatar = sanitizeString(msg.avatar, '🦊', 6);
                const theme = sanitizeString(msg.theme, 'general', 20);
                const goalScore = Number(msg.goalScore) || 120;

                const roomState = {
                    code,
                    hostId: client.id,
                    theme,
                    goalScore,
                    status: 'waiting',
                    roundNumber: 0,
                    drawerId: client.id,
                    wordChoices: [],
                    currentWord: '',
                    revealedIndices: [],
                    turnStartTime: Date.now(),
                    turnDuration: 80,
                    guessedPlayerIds: [],
                    strokeEpoch: 1,
                    players: {
                        [client.id]: {
                            uid: client.id,
                            name: nick,
                            avatar,
                            score: 0,
                            isBot: false,
                            joinedAt: Date.now()
                        }
                    }
                };
                const room = { code, state: roomState, strokes: [], members: new Map() };
                room.members.set(client.id, { ws });
                gioRooms.set(code, room);
                client.gioRoomCode = code;
                broadcastGioState(room);
                broadcastToMapMembers(room.members, {
                    type: 'gio_chat',
                    msg: { sender: 'System', text: `${avatar} ${nick} created room ${code}!`, kind: 'system', ts: Date.now() }
                });
                break;
            }

            case 'gio_join': {
                const code = sanitizeString(msg.code, '', 6).toUpperCase();
                const room = gioRooms.get(code);
                if (!room) {
                    sendJson(ws, { type: 'gio_error', message: `Room "${code}" was not found!` });
                    return;
                }
                if (Object.keys(room.state.players || {}).length >= MAX_ROOM_SIZE) {
                    sendJson(ws, { type: 'gio_error', message: 'Room is full (12/12)!' });
                    return;
                }
                removeClientFromGioRoom(client);
                const nick = sanitizeString(msg.name, 'Guesser', 16);
                const avatar = sanitizeString(msg.avatar, '🐼', 6);
                room.state.players[client.id] = {
                    uid: client.id,
                    name: nick,
                    avatar,
                    score: 0,
                    isBot: false,
                    joinedAt: Date.now()
                };
                room.members.set(client.id, { ws });
                client.gioRoomCode = code;
                broadcastGioState(room);
                if (room.strokes.length > 0) {
                    sendJson(ws, { type: 'gio_strokes_batch', strokes: room.strokes });
                }
                broadcastToMapMembers(room.members, {
                    type: 'gio_chat',
                    msg: { sender: 'System', text: `${avatar} ${nick} joined the room!`, kind: 'system', ts: Date.now() }
                });
                break;
            }

            case 'gio_update': {
                if (!client.gioRoomCode) return;
                const room = gioRooms.get(client.gioRoomCode);
                if (!room || !msg.patch || typeof msg.patch !== 'object') return;
                if (msg.patch.strokeEpoch && msg.patch.strokeEpoch !== room.state.strokeEpoch) {
                    room.strokes = [];
                }
                Object.assign(room.state, msg.patch);
                broadcastGioState(room);
                break;
            }

            case 'gio_stroke': {
                if (!client.gioRoomCode || !msg.action) return;
                const room = gioRooms.get(client.gioRoomCode);
                if (!room) return;
                const action = { ...msg.action, epoch: room.state.strokeEpoch || 1, ts: Date.now() };
                room.strokes.push(action);
                broadcastToMapMembers(room.members, { type: 'gio_stroke', action }, client.id);
                break;
            }

            case 'gio_chat': {
                if (!client.gioRoomCode || !msg.msg) return;
                const room = gioRooms.get(client.gioRoomCode);
                if (!room) return;
                const cleanMsg = {
                    sender: sanitizeString(msg.msg.sender, 'Player', 18),
                    senderId: client.id,
                    text: sanitizeString(msg.msg.text, '', 80),
                    kind: sanitizeString(msg.msg.kind, 'chat', 16),
                    ts: Date.now()
                };
                broadcastToMapMembers(room.members, { type: 'gio_chat', msg: cleanMsg });
                break;
            }

            case 'gio_leave':
                removeClientFromGioRoom(client);
                break;

            default:
                break;
        }
    });

    ws.on('close', () => {
        removeClientFromRoom(client);
        removeClientFromGpRoom(client);
        removeClientFromGioRoom(client);
    });
    ws.on('error', () => {
        removeClientFromRoom(client);
        removeClientFromGpRoom(client);
        removeClientFromGioRoom(client);
    });
});

const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
    });
}, 25000);

wss.on('close', () => clearInterval(heartbeatInterval));

server.listen(PORT, () => {
    console.log(`🕹️  Multi-Game Arcade Server running on http://localhost:${PORT}`);
    console.log(`   • Arcade Hub:    http://localhost:${PORT}/`);
    console.log(`   • Crazy Cattle:  http://localhost:${PORT}/crazy-cattle`);
    console.log(`   • Gartic Phone:  http://localhost:${PORT}/gartic-phone`);
    console.log(`   • Gartic.io:     http://localhost:${PORT}/gartic-io`);
});
