const SIZE = 15;
const BLACK = 0;
const WHITE = 1;

const boardEl = document.getElementById("board");
const restartBtn = document.getElementById("restartBtn");
const turnTextEl = document.getElementById("turnText");
const messageTextEl = document.getElementById("messageText");
const blackTimeEl = document.getElementById("blackTime");
const whiteTimeEl = document.getElementById("whiteTime");
const blackCardEl = document.getElementById("blackCard");
const whiteCardEl = document.getElementById("whiteCard");

const state = {
  board: [],
  currentPlayer: BLACK,
  gameStatus: "playing",
  winner: null,
  winningCells: [],
  timers: {
    black: 0,
    white: 0,
  },
  timerId: null,
};

function createEmptyBoard() {
  return Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
}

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

function resetGame() {
  state.board = createEmptyBoard();
  state.currentPlayer = BLACK;
  state.gameStatus = "playing";
  state.winner = null;
  state.winningCells = [];
  state.timers.black = 0;
  state.timers.white = 0;

  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }

  startTimer();
  render();
}

function isInside(row, col) {
  return row >= 0 && row < SIZE && col >= 0 && col < SIZE;
}

function isValidMove(row, col) {
  if (!isInside(row, col)) return false;
  if (state.gameStatus !== "playing") return false;
  return state.board[row][col] === null;
}

function getDirectionLine(row, col, dr, dc, player) {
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

function checkWin(row, col, player) {
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  for (const [dr, dc] of dirs) {
    const line = getDirectionLine(row, col, dr, dc, player);
    if (line.length >= 5) {
      const idx = line.findIndex(([r, c]) => r === row && c === col);
      const start = Math.max(0, idx - 4);
      const end = Math.min(line.length, start + 5);
      return { win: true, cells: line.slice(end - 5, end) };
    }
  }

  return { win: false, cells: [] };
}

function formatTime(totalSeconds) {
  const min = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const sec = String(totalSeconds % 60).padStart(2, "0");
  return `${min}:${sec}`;
}

function updateTimerDisplay() {
  blackTimeEl.textContent = formatTime(state.timers.black);
  whiteTimeEl.textContent = formatTime(state.timers.white);
}

function startTimer() {
  updateTimerDisplay();
  state.timerId = setInterval(() => {
    if (state.gameStatus !== "playing") return;
    if (state.currentPlayer === BLACK) {
      state.timers.black += 1;
    } else {
      state.timers.white += 1;
    }
    updateTimerDisplay();
  }, 1000);
}

function renderBoard() {
  const winningSet = new Set(state.winningCells.map(([r, c]) => `${r},${c}`));
  for (const cell of boardEl.children) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    const value = state.board[row][col];
    cell.innerHTML = "";
    if (value === null) continue;

    const stone = document.createElement("span");
    stone.className = `stone ${value === BLACK ? "black" : "white"}`;
    if (winningSet.has(`${row},${col}`)) {
      stone.classList.add("win");
    }
    cell.appendChild(stone);
  }
}

function renderStatus() {
  blackCardEl.classList.toggle("active", state.currentPlayer === BLACK && state.gameStatus === "playing");
  whiteCardEl.classList.toggle("active", state.currentPlayer === WHITE && state.gameStatus === "playing");

  if (state.gameStatus === "finished") {
    const winner = state.winner === BLACK ? "黑棋" : "白棋";
    turnTextEl.textContent = "對局結束";
    messageTextEl.textContent = `${winner} 獲勝！`;
    return;
  }

  turnTextEl.textContent = `目前回合：${state.currentPlayer === BLACK ? "黑棋" : "白棋"}`;
  messageTextEl.textContent = "對局進行中";
}

function render() {
  renderBoard();
  renderStatus();
  updateTimerDisplay();
}

function handleMove(row, col) {
  if (!isValidMove(row, col)) {
    if (state.gameStatus === "finished") {
      messageTextEl.textContent = "對局已結束，請按重新開始。";
      return;
    }
    messageTextEl.textContent = "此位置已有棋子。";
    return;
  }

  const player = state.currentPlayer;
  state.board[row][col] = player;

  const result = checkWin(row, col, player);
  if (result.win) {
    state.gameStatus = "finished";
    state.winner = player;
    state.winningCells = result.cells;
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    render();
    return;
  }

  state.currentPlayer = player === BLACK ? WHITE : BLACK;
  render();
}

boardEl.addEventListener("click", (event) => {
  const target = event.target.closest(".cell");
  if (!target) return;
  const row = Number(target.dataset.row);
  const col = Number(target.dataset.col);
  handleMove(row, col);
});

restartBtn.addEventListener("click", () => {
  resetGame();
  messageTextEl.textContent = "新對局開始，黑棋先手。";
});

initBoardCells();
resetGame();
