const SIZE = 15;
const BLACK = 0;
const WHITE = 1;
const DEFAULT_BROKER_URL = "wss://broker.emqx.io:8084/mqtt";
const LOCAL_PLAYER_ID_KEY = "gomoku-local-player-id";

const boardEl = document.getElementById("board");
const restartBtn = document.getElementById("restartBtn");
const leaveBtn = document.getElementById("leaveBtn");
const createRoomBtn = document.getElementById("createRoomBtn");
const joinRoomBtn = document.getElementById("joinRoomBtn");
const brokerUrlInput = document.getElementById("brokerUrl");
const roomIdInput = document.getElementById("roomId");
const nicknameInput = document.getElementById("nickname");
const assignPanelEl = document.getElementById("assignPanel");
const assignPromptEl = document.getElementById("assignPrompt");
const hostBlackBtn = document.getElementById("hostBlackBtn");
const hostWhiteBtn = document.getElementById("hostWhiteBtn");
const connectionTextEl = document.getElementById("connectionText");
const roomTextEl = document.getElementById("roomText");
const roleTextEl = document.getElementById("roleText");
const turnTextEl = document.getElementById("turnText");
const messageTextEl = document.getElementById("messageText");
const blackTimeEl = document.getElementById("blackTime");
const whiteTimeEl = document.getElementById("whiteTime");
const blackCardEl = document.getElementById("blackCard");
const whiteCardEl = document.getElementById("whiteCard");

function createEmptyBoard() {
  return Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
}

function cloneState(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function getLocalPlayerId() {
  let playerId = localStorage.getItem(LOCAL_PLAYER_ID_KEY);
  if (!playerId) {
    playerId = crypto.randomUUID();
    localStorage.setItem(LOCAL_PLAYER_ID_KEY, playerId);
  }
  return playerId;
}

function createRoomId() {
  return `room-${Math.random().toString(36).slice(2, 8)}`;
}

function decodePayload(payload) {
  if (typeof payload === "string") {
    return payload;
  }

  if (payload instanceof Uint8Array) {
    return new TextDecoder().decode(payload);
  }

  return String(payload);
}

function buildTopics(roomId) {
  return {
    presence: `gomoku/rooms/${roomId}/presence`,
    moves: `gomoku/rooms/${roomId}/moves`,
    state: `gomoku/rooms/${roomId}/state`,
    control: `gomoku/rooms/${roomId}/control`,
  };
}

function formatTime(totalSeconds) {
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function isInside(row, col) {
  return row >= 0 && row < SIZE && col >= 0 && col < SIZE;
}

function getDirectionLine(state, row, col, dr, dc, player) {
  const cells = [[row, col]];

  let r = row + dr;
  let c = col + dc;
  while (isInside(r, c) && state.board[r][c] === player) {
    cells.push([r, c]);
    r += dr;
    c += dc;
  }

  r = row - dr;
  c = col - dc;
  while (isInside(r, c) && state.board[r][c] === player) {
    cells.unshift([r, c]);
    r -= dr;
    c -= dc;
  }

  return cells;
}

function checkWin(state, row, col, player) {
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  for (const [dr, dc] of dirs) {
    const line = getDirectionLine(state, row, col, dr, dc, player);
    if (line.length >= 5) {
      const idx = line.findIndex(([r, c]) => r === row && c === col);
      const start = Math.max(0, idx - 4);
      const end = Math.min(line.length, start + 5);
      return { win: true, cells: line.slice(end - 5, end) };
    }
  }

  return { win: false, cells: [] };
}

function createInitialRoomState(roomId, hostId, hostName) {
  return {
    roomId,
    hostId,
    players: {
      black: { id: hostId, name: hostName },
      white: null,
    },
    board: createEmptyBoard(),
    currentPlayer: BLACK,
    gameStatus: "waiting",
    winner: null,
    winningCells: [],
    timers: { black: 0, white: 0 },
    lastSeqBySession: {},
    updatedAt: Date.now(),
  };
}

function createMqttBridge(config) {
  const client = mqtt.connect(config.url, {
    clientId: config.clientId,
    clean: true,
    reconnectPeriod: 2000,
    connectTimeout: 10000,
    keepalive: 30,
  });

  const subscriptions = new Set();
  const listeners = {
    connect: [],
    reconnect: [],
    close: [],
    error: [],
    message: [],
  };

  client.on("connect", () => {
    for (const topic of subscriptions) {
      client.subscribe(topic, { qos: 1 });
    }

    for (const handler of listeners.connect) {
      handler();
    }
  });

  client.on("reconnect", () => {
    for (const handler of listeners.reconnect) {
      handler();
    }
  });

  client.on("close", () => {
    for (const handler of listeners.close) {
      handler();
    }
  });

  client.on("error", (error) => {
    for (const handler of listeners.error) {
      handler(error);
    }
  });

  client.on("message", (topic, payload, packet) => {
    for (const handler of listeners.message) {
      handler(topic, payload, packet);
    }
  });

  return {
    client,
    on(eventName, handler) {
      if (listeners[eventName]) {
        listeners[eventName].push(handler);
      }
    },
    subscribe(topic) {
      subscriptions.add(topic);
      if (client.connected) {
        client.subscribe(topic, { qos: 1 });
      }
    },
    publish(topic, payload, options = {}) {
      const message = typeof payload === "string" ? payload : JSON.stringify(payload);
      client.publish(topic, message, {
        qos: 1,
        retain: Boolean(options.retain),
      });
    },
    end() {
      client.end(true);
    },
  };
}

class GomokuRoom extends EventTarget {
  constructor({ brokerUrl, roomId, playerName, mode }) {
    super();
    this.brokerUrl = brokerUrl.trim();
    this.roomId = roomId.trim();
    this.playerName = playerName.trim() || "玩家";
    this.localPlayerId = getLocalPlayerId();
    this.localSessionId = crypto.randomUUID();
    this.localMoveSeq = 0;
    this.isHost = mode === "host";
    this.connected = false;
    this.bridge = null;
    this.timerId = null;
    this.pendingGuest = null;
    this.topics = buildTopics(this.roomId);
    this.state = createInitialRoomState(this.roomId, this.localPlayerId, this.playerName);
  }

  connect() {
    this.bridge = createMqttBridge({
      url: this.brokerUrl,
      clientId: `${this.roomId}-${this.localPlayerId.slice(0, 8)}-${Date.now().toString(36)}`,
    });

    this.bridge.on("connect", () => {
      this.connected = true;
      this.dispatchStatus("connected", "已連線到 MQTT Broker");
      this.subscribeTopics();

      if (this.isHost) {
        this.state = createInitialRoomState(this.roomId, this.localPlayerId, this.playerName);
        this.publishState(true);
        this.publishPresence("host-ready");
        this.startTimerLoop();
        this.dispatchNotice("已建立房間，等待對手加入。");
      } else {
        this.publishPresence("join");
        this.bridge.publish(this.topics.control, {
          type: "join-request",
          roomId: this.roomId,
          playerId: this.localPlayerId,
          sourcePlayerId: this.localPlayerId,
          sessionId: this.localSessionId,
          playerName: this.playerName,
        });
        this.dispatchNotice("已送出加入請求，等待房主設定黑白。");
      }
    });

    this.bridge.on("reconnect", () => {
      this.dispatchStatus("reconnecting", "正在重新連線...");
    });

    this.bridge.on("close", () => {
      this.connected = false;
      this.stopTimerLoop();
      this.dispatchStatus("disconnected", "已離線");
    });

    this.bridge.on("error", (error) => {
      this.dispatchError(error?.message || "MQTT 連線發生錯誤");
    });

    this.bridge.on("message", (topic, payload, packet) => {
      const message = this.safeParseMessage(payload);
      if (!message || message.sourcePlayerId === this.localPlayerId) {
        return;
      }

      if (topic === this.topics.state) {
        this.handleStateMessage(message, packet?.retain);
      } else if (topic === this.topics.presence) {
        this.handlePresenceMessage(message);
      } else if (topic === this.topics.moves) {
        this.handleMoveMessage(message);
      } else if (topic === this.topics.control) {
        this.handleControlMessage(message);
      }
    });
  }

  disconnect() {
    this.stopTimerLoop();
    if (this.bridge) {
      this.publishPresence("leave");
      this.bridge.end();
      this.bridge = null;
    }
    this.connected = false;
    this.dispatchStatus("disconnected", "已離開房間");
  }

  requestMove(row, col) {
    if (!this.connected) {
      this.dispatchError("尚未連線到房間");
      return;
    }

    if (this.state.gameStatus !== "playing") {
      if (this.state.gameStatus === "waiting") {
        this.dispatchNotice(this.isHost ? "等待對手加入。" : "等待房主設定黑白。");
      } else if (this.state.gameStatus === "assigning") {
        this.dispatchNotice("等待房主設定黑白。");
      } else {
        this.dispatchNotice("目前不是對局進行中。");
      }
      return;
    }

    const localColor = this.getLocalColor();
    if (localColor === null) {
      this.dispatchNotice("尚未分配玩家角色。");
      return;
    }

    if (this.state.currentPlayer !== localColor) {
      this.dispatchNotice("現在不是你的回合。");
      return;
    }

    if (this.isHost) {
      this.localMoveSeq += 1;
      const accepted = this.processMoveRequest({
        roomId: this.roomId,
        playerId: this.localPlayerId,
        sourcePlayerId: this.localPlayerId,
        sessionId: this.localSessionId,
        seq: this.localMoveSeq,
        row,
        col,
      });

      if (!accepted) {
        this.dispatchNotice("落子失敗。");
      }
      return;
    }

    this.localMoveSeq += 1;
    this.bridge.publish(this.topics.moves, {
      type: "move",
      roomId: this.roomId,
      playerId: this.localPlayerId,
      sourcePlayerId: this.localPlayerId,
      sessionId: this.localSessionId,
      seq: this.localMoveSeq,
      row,
      col,
    });

    this.dispatchNotice("已送出落子請求，等待同步結果。");
  }

  requestRestart() {
    if (!this.connected) {
      this.dispatchError("尚未連線到房間");
      return;
    }

    if (this.isHost) {
      this.resetRoomState();
      this.publishState(true);
      this.dispatchNotice("已重新開局。");
      return;
    }

    this.bridge.publish(this.topics.control, {
      type: "restart-request",
      roomId: this.roomId,
      playerId: this.localPlayerId,
      sourcePlayerId: this.localPlayerId,
      sessionId: this.localSessionId,
    });

    this.dispatchNotice("已送出重新開始請求，等待房主確認。");
  }

  subscribeTopics() {
    this.bridge.subscribe(this.topics.presence);
    this.bridge.subscribe(this.topics.moves);
    this.bridge.subscribe(this.topics.state);
    this.bridge.subscribe(this.topics.control);
  }

  publishPresence(type, extra = {}) {
    if (!this.bridge) {
      return;
    }

    this.bridge.publish(this.topics.presence, {
      type,
      roomId: this.roomId,
      playerId: this.localPlayerId,
      sourcePlayerId: this.localPlayerId,
      sessionId: this.localSessionId,
      playerName: this.playerName,
      ...extra,
    });
  }

  publishState(retain = false) {
    if (!this.bridge) {
      return;
    }

    this.state.roomId = this.roomId;
    this.state.updatedAt = Date.now();
    this.bridge.publish(this.topics.state, {
      type: "state",
      roomId: this.roomId,
      sourcePlayerId: this.localPlayerId,
      state: cloneState(this.state),
    }, { retain });

    this.dispatchState();
  }

  safeParseMessage(payload) {
    try {
      return JSON.parse(decodePayload(payload));
    } catch {
      return null;
    }
  }

  dispatchState() {
    this.dispatchEvent(new CustomEvent("state", {
      detail: cloneState(this.state),
    }));
  }

  dispatchNotice(text) {
    this.dispatchEvent(new CustomEvent("notice", {
      detail: { text },
    }));
  }

  dispatchError(text) {
    this.dispatchEvent(new CustomEvent("error", {
      detail: { text },
    }));
  }

  dispatchStatus(phase, text) {
    this.dispatchEvent(new CustomEvent("status", {
      detail: { phase, text },
    }));
  }

  handleStateMessage(message) {
    if (!message.state) {
      return;
    }

    const incoming = cloneState(message.state);
    if (incoming.updatedAt && this.state.updatedAt && incoming.updatedAt < this.state.updatedAt) {
      return;
    }

    this.state = incoming;
    this.dispatchState();

    if (this.state.gameStatus === "playing") {
      this.startTimerLoop();
    } else if (this.state.gameStatus === "finished") {
      this.stopTimerLoop();
    }
  }

  handlePresenceMessage(message) {
    if (!this.isHost) {
      return;
    }

    if (message.type === "join") {
      if (this.state.players.white && this.state.players.white.id !== message.playerId) {
        this.bridge.publish(this.topics.control, {
          type: "room-full",
          roomId: this.roomId,
          playerId: message.playerId,
          sourcePlayerId: this.localPlayerId,
          message: "房間已滿",
        });
        return;
      }

      this.pendingGuest = {
        playerId: message.playerId,
        playerName: message.playerName || "玩家",
        sessionId: message.sessionId,
      };

      this.state.gameStatus = "assigning";
      this.dispatchState();
      this.dispatchNotice(`${message.playerName || "新玩家"} 已登入房間，請由房主設定黑白。`);
      return;
    }

    if (message.type === "leave" && this.state.players.white?.id === message.playerId) {
      this.state.players.white = null;
      this.state.board = createEmptyBoard();
      this.state.currentPlayer = BLACK;
      this.state.gameStatus = "waiting";
      this.state.winner = null;
      this.state.winningCells = [];
      this.state.timers.black = 0;
      this.state.timers.white = 0;
      this.state.lastSeqBySession = {};
      this.pendingGuest = null;
      this.stopTimerLoop();
      this.publishState(true);
      this.dispatchNotice("對手已離開，等待新玩家加入。");
    }
  }

  handleMoveMessage(message) {
    if (!this.isHost) {
      return;
    }

    const accepted = this.processMoveRequest(message);
    this.bridge.publish(this.topics.control, {
      type: "move-result",
      roomId: this.roomId,
      playerId: message.playerId,
      sourcePlayerId: this.localPlayerId,
      sessionId: message.sessionId,
      seq: message.seq,
      accepted,
      reason: accepted ? null : "落子被拒絕",
    });
  }

  handleControlMessage(message) {
    if (message.type === "join-request" && this.isHost) {
      const guestName = message.playerName || "玩家";

      if (this.state.players.white && this.state.players.white.id !== message.playerId) {
        this.bridge.publish(this.topics.control, {
          type: "room-full",
          roomId: this.roomId,
          playerId: message.playerId,
          sourcePlayerId: this.localPlayerId,
          message: "房間已滿",
        });
        return;
      }

      this.pendingGuest = {
        playerId: message.playerId,
        playerName: guestName,
        sessionId: message.sessionId,
      };
      this.state.gameStatus = "assigning";
      this.dispatchState();
      this.dispatchNotice(`${guestName} 已登入房間，請設定黑白。`);
      return;
    }

    if (message.type === "assign-role" && message.roomId === this.roomId && !this.isHost) {
      const blackPlayer = message.blackPlayer;
      const whitePlayer = message.whitePlayer;
      if (!blackPlayer || !whitePlayer) {
        return;
      }

      this.state.players.black = blackPlayer;
      this.state.players.white = whitePlayer;
      this.state.hostId = message.hostId || this.state.hostId;
      this.state.board = createEmptyBoard();
      this.state.currentPlayer = BLACK;
      this.state.gameStatus = "playing";
      this.state.winner = null;
      this.state.winningCells = [];
      this.state.timers.black = 0;
      this.state.timers.white = 0;
      this.state.lastSeqBySession = {};
      this.dispatchState();

      const myColor = this.getLocalColor();
      const roleText = myColor === BLACK ? "黑棋" : myColor === WHITE ? "白棋" : "觀戰";
      this.dispatchNotice(`房主已設定黑白，你是${roleText}。`);
      return;
    }

    if (message.type === "restart-request" && this.isHost) {
      this.resetRoomState();
      this.publishState(true);
      this.dispatchNotice("已重置房間狀態。");
      return;
    }

    if (message.type === "move-result" && message.playerId === this.localPlayerId) {
      this.dispatchNotice(message.accepted ? "落子已同步完成。" : message.reason || "落子被拒絕。");
      return;
    }

    if (message.type === "room-full" && message.playerId === this.localPlayerId) {
      this.dispatchError("房間已滿，請更換房間代碼。");
    }
  }

  processMoveRequest(message) {
    const movingColor = this.getColorByPlayerId(message.playerId);
    if (movingColor === null) {
      return false;
    }

    if (this.state.gameStatus !== "playing") {
      return false;
    }

    if (this.state.currentPlayer !== movingColor) {
      return false;
    }

    const lastSeq = this.state.lastSeqBySession[message.sessionId] || 0;
    if (message.seq <= lastSeq) {
      return false;
    }

    if (!isInside(message.row, message.col)) {
      return false;
    }

    if (this.state.board[message.row][message.col] !== null) {
      return false;
    }

    this.state.lastSeqBySession[message.sessionId] = message.seq;
    this.state.board[message.row][message.col] = movingColor;

    const result = checkWin(this.state, message.row, message.col, movingColor);
    if (result.win) {
      this.state.gameStatus = "finished";
      this.state.winner = movingColor;
      this.state.winningCells = result.cells;
      this.stopTimerLoop();
    } else {
      this.state.currentPlayer = movingColor === BLACK ? WHITE : BLACK;
    }

    this.publishState(true);
    return true;
  }

  resetRoomState() {
    const hasWhitePlayer = Boolean(this.state.players.white);
    this.state.board = createEmptyBoard();
    this.state.currentPlayer = BLACK;
    this.state.gameStatus = hasWhitePlayer ? "playing" : "waiting";
    this.state.winner = null;
    this.state.winningCells = [];
    this.state.timers.black = 0;
    this.state.timers.white = 0;
    this.state.lastSeqBySession = {};
    this.state.updatedAt = Date.now();

    if (this.state.gameStatus === "playing") {
      this.startTimerLoop();
    } else {
      this.stopTimerLoop();
    }
  }

  assignRolesForPendingGuest(hostRole) {
    if (!this.isHost || !this.pendingGuest) {
      return false;
    }

    const guest = this.pendingGuest;
    const hostPlayer = { id: this.localPlayerId, name: this.playerName };
    const guestPlayer = { id: guest.playerId, name: guest.playerName || "玩家" };

    const blackPlayer = hostRole === "black" ? hostPlayer : guestPlayer;
    const whitePlayer = hostRole === "black" ? guestPlayer : hostPlayer;

    this.state.players.black = blackPlayer;
    this.state.players.white = whitePlayer;
    this.state.board = createEmptyBoard();
    this.state.currentPlayer = BLACK;
    this.state.gameStatus = "playing";
    this.state.winner = null;
    this.state.winningCells = [];
    this.state.timers.black = 0;
    this.state.timers.white = 0;
    this.state.lastSeqBySession = {};
    this.localMoveSeq = 0;
    this.startTimerLoop();

    this.bridge.publish(this.topics.control, {
      type: "assign-role",
      roomId: this.roomId,
      playerId: guest.playerId,
      sourcePlayerId: this.localPlayerId,
      sessionId: guest.sessionId,
      hostId: this.localPlayerId,
      hostName: this.playerName,
      assignedRole: hostRole,
      blackPlayer,
      whitePlayer,
    });

    this.pendingGuest = null;
    this.publishState(true);
    this.dispatchNotice(`黑白設定完成：黑棋 ${blackPlayer.name}，白棋 ${whitePlayer.name}。`);
    return true;
  }

  startTimerLoop() {
    if (!this.isHost || this.timerId) {
      return;
    }

    this.timerId = window.setInterval(() => {
      if (this.state.gameStatus !== "playing") {
        return;
      }

      if (this.state.currentPlayer === BLACK) {
        this.state.timers.black += 1;
      } else {
        this.state.timers.white += 1;
      }

      this.publishState(true);
    }, 1000);
  }

  stopTimerLoop() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  getLocalColor() {
    return this.getColorByPlayerId(this.localPlayerId);
  }

  getColorByPlayerId(playerId) {
    if (this.state.players.black?.id === playerId) {
      return BLACK;
    }

    if (this.state.players.white?.id === playerId) {
      return WHITE;
    }

    return null;
  }
}

let activeRoom = null;
let currentSnapshot = {
  board: createEmptyBoard(),
  currentPlayer: BLACK,
  gameStatus: "idle",
  winner: null,
  winningCells: [],
  timers: { black: 0, white: 0 },
  players: { black: null, white: null },
  roomId: null,
};

function initBoardCells() {
  boardEl.innerHTML = "";
  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      const cell = document.createElement("button");
      cell.className = "cell";
      cell.type = "button";
      cell.dataset.row = String(row);
      cell.dataset.col = String(col);
      cell.setAttribute("aria-label", `第 ${row + 1} 列 第 ${col + 1} 欄`);
      boardEl.appendChild(cell);
    }
  }
}

function deriveMessage(snapshot) {
  if (!activeRoom) {
    return "請先建立或加入房間。";
  }

  if (snapshot.gameStatus === "assigning") {
    return activeRoom.isHost ? "玩家已登入，請由房主按下黑白分配。" : "等待房主設定黑白。";
  }

  if (snapshot.gameStatus === "waiting") {
    if (activeRoom.isHost) {
      return snapshot.players.white ? "等待對局開始。" : "等待對手加入。";
    }

    return snapshot.players.white ? "等待對局開始。" : "等待房主設定黑白。";
  }

  if (snapshot.gameStatus === "finished") {
    return `${snapshot.winner === BLACK ? "黑棋" : "白棋"} 獲勝！`;
  }

  const localColor = activeRoom.getLocalColor();
  if (localColor !== null && snapshot.currentPlayer === localColor) {
    return "輪到你下棋。";
  }

  return "等待對手落子。";
}

function updateConnectionBadges(snapshot) {
  const connected = Boolean(activeRoom?.connected);
  connectionTextEl.textContent = connected ? "已連線" : "未連線";
  connectionTextEl.className = connected ? "state-connected" : "state-warn";

  const localColor = activeRoom?.getLocalColor();
  const roleName = localColor === BLACK ? "黑棋" : localColor === WHITE ? "白棋" : "未分配";
  const roleLabel = activeRoom?.isHost ? `角色：房主 / ${roleName}` : `角色：${roleName}`;
  roleTextEl.textContent = roleLabel;
  roleTextEl.className = localColor !== null || activeRoom?.isHost ? "state-connected" : "state-warn";

  const blackName = snapshot.players.black?.name || "未設定";
  const whiteName = snapshot.players.white?.name || "等待中";
  roomTextEl.textContent = `房間：${snapshot.roomId || "-"} ｜ 黑棋：${blackName} ｜ 白棋：${whiteName}`;
  roomTextEl.className = snapshot.gameStatus === "finished" ? "state-warn" : connected ? "state-connected" : "state-warn";
}

function renderBoard(snapshot) {
  const winningSet = new Set(snapshot.winningCells.map(([row, col]) => `${row},${col}`));

  for (const cell of boardEl.children) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    const value = snapshot.board[row][col];
    cell.innerHTML = "";

    if (value === null) {
      continue;
    }

    const stone = document.createElement("span");
    stone.className = `stone ${value === BLACK ? "black" : "white"}`;
    if (winningSet.has(`${row},${col}`)) {
      stone.classList.add("win");
    }
    cell.appendChild(stone);
  }
}

function renderStatus(snapshot) {
  blackCardEl.classList.toggle("active", snapshot.currentPlayer === BLACK && snapshot.gameStatus === "playing");
  whiteCardEl.classList.toggle("active", snapshot.currentPlayer === WHITE && snapshot.gameStatus === "playing");

  if (snapshot.gameStatus === "finished") {
    turnTextEl.textContent = "對局結束";
  } else if (snapshot.gameStatus === "assigning") {
    turnTextEl.textContent = "等待房主設定黑白";
  } else if (snapshot.gameStatus === "waiting") {
    turnTextEl.textContent = "等待配對";
  } else {
    turnTextEl.textContent = `目前回合：${snapshot.currentPlayer === BLACK ? "黑棋" : "白棋"}`;
  }

  blackTimeEl.textContent = formatTime(snapshot.timers.black || 0);
  whiteTimeEl.textContent = formatTime(snapshot.timers.white || 0);
  messageTextEl.textContent = deriveMessage(snapshot);
}

function render(snapshot = currentSnapshot) {
  currentSnapshot = snapshot;
  renderBoard(snapshot);
  renderStatus(snapshot);
  updateConnectionBadges(snapshot);
  updateAssignPanel(snapshot);
}

function updateAssignPanel(snapshot) {
  if (!assignPanelEl) {
    return;
  }

  const showAssign = Boolean(activeRoom?.isHost && snapshot.gameStatus === "assigning" && activeRoom.pendingGuest);
  assignPanelEl.classList.toggle("hidden", !showAssign);

  if (showAssign) {
    const guestName = activeRoom.pendingGuest.playerName || "玩家";
    assignPromptEl.textContent = `${guestName} 已登入，請由房主設定黑白。`;
  }
}

function attachRoom(room) {
  activeRoom = room;

  room.addEventListener("state", (event) => {
    render(event.detail);
  });

  room.addEventListener("status", (event) => {
    connectionTextEl.textContent = event.detail.text;
    connectionTextEl.className = event.detail.phase === "connected" ? "state-connected" : event.detail.phase === "reconnecting" ? "state-warn" : "state-warn";
  });

  room.addEventListener("notice", (event) => {
    messageTextEl.textContent = event.detail.text;
  });

  room.addEventListener("error", (event) => {
    messageTextEl.textContent = event.detail.text;
    connectionTextEl.textContent = event.detail.text;
    connectionTextEl.className = "state-error";
  });
}

function disconnectActiveRoom(resetUi = true) {
  if (activeRoom) {
    activeRoom.disconnect();
    activeRoom = null;
  }

  if (resetUi) {
    currentSnapshot = {
      board: createEmptyBoard(),
      currentPlayer: BLACK,
      gameStatus: "idle",
      winner: null,
      winningCells: [],
      timers: { black: 0, white: 0 },
      players: { black: null, white: null },
      roomId: null,
    };
    render();
  }
}

function connectRoom(mode) {
  const brokerUrl = brokerUrlInput.value.trim() || DEFAULT_BROKER_URL;
  let roomId = roomIdInput.value.trim();
  const playerName = nicknameInput.value.trim() || "玩家";

  if (mode === "host" && !roomId) {
    roomId = createRoomId();
    roomIdInput.value = roomId;
  }

  if (!roomId) {
    messageTextEl.textContent = "請先輸入房間代碼。";
    return;
  }

  disconnectActiveRoom(false);

  const room = new GomokuRoom({ brokerUrl, roomId, playerName, mode });
  attachRoom(room);
  room.connect();
  render(room.state);
}

boardEl.addEventListener("click", (event) => {
  const target = event.target.closest(".cell");
  if (!target) {
    return;
  }

  if (!activeRoom) {
    messageTextEl.textContent = "請先建立或加入房間。";
    return;
  }

  const row = Number(target.dataset.row);
  const col = Number(target.dataset.col);
  activeRoom.requestMove(row, col);
});

restartBtn.addEventListener("click", () => {
  if (!activeRoom) {
    messageTextEl.textContent = "請先建立或加入房間。";
    return;
  }

  activeRoom.requestRestart();
});

leaveBtn.addEventListener("click", () => {
  disconnectActiveRoom();
  connectionTextEl.textContent = "未連線";
  connectionTextEl.className = "state-warn";
  roleTextEl.textContent = "角色：未分配";
  roomTextEl.textContent = "未加入房間";
  messageTextEl.textContent = "已離開房間。";
});

createRoomBtn.addEventListener("click", () => connectRoom("host"));
joinRoomBtn.addEventListener("click", () => connectRoom("guest"));

hostBlackBtn.addEventListener("click", () => {
  if (!activeRoom || !activeRoom.isHost) {
    return;
  }

  const ok = activeRoom.assignRolesForPendingGuest("black");
  if (!ok) {
    messageTextEl.textContent = "目前沒有可分配的玩家。";
  }
});

hostWhiteBtn.addEventListener("click", () => {
  if (!activeRoom || !activeRoom.isHost) {
    return;
  }

  const ok = activeRoom.assignRolesForPendingGuest("white");
  if (!ok) {
    messageTextEl.textContent = "目前沒有可分配的玩家。";
  }
});

roomIdInput.value = createRoomId();
nicknameInput.value = `玩家${Math.floor(Math.random() * 90 + 10)}`;

initBoardCells();
render();