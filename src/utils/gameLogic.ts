import { SeededRandom } from './prng';

export type Color = string;
export type Bottle = Color[];
export type BoardState = Bottle[];

export interface Move {
  from: number;
  to: number;
}

export interface LevelConfig {
  level: number;
  colorsCount: number;
  bottlesCount: number;
  emptyBottlesCount: number;
}

export const PALETTE: Color[] = [
  '#EF1010', // Pure Red          (hue ~0°)
  '#FF6D00', // Deep Orange        (hue ~26°)
  '#FFD600', // Golden Yellow      (hue ~50°)
  '#76FF03', // Lime Chartreuse    (hue ~90°)
  '#00C853', // Emerald Green      (hue ~150°)
  '#00E5FF', // Electric Cyan      (hue ~190°)
  '#1565C0', // Deep Blue          (hue ~215°)
  '#AA00FF', // Vivid Purple       (hue ~275°)
  '#FF80AB', // Light Pink          (hue ~340°)
  '#8D6E63', // Warm Brown         (unique low-sat)
];

/**
 * Returns level config based on level index (1-indexed)
 */
export function getLevelConfig(level: number): LevelConfig {
  let colorsCount = 3;
  let emptyBottlesCount = 2;

  if (level === 1) {
    colorsCount = 2;
    emptyBottlesCount = 1;
  } else if (level === 2) {
    colorsCount = 2;
    emptyBottlesCount = 2;
  } else if (level <= 5) {
    colorsCount = 3;
    emptyBottlesCount = 2;
  } else if (level <= 10) {
    colorsCount = 4;
    emptyBottlesCount = 2;
  } else if (level <= 15) {
    colorsCount = 5;
    emptyBottlesCount = 2;
  } else if (level <= 25) {
    colorsCount = 6;
    emptyBottlesCount = 2;
  } else if (level <= 40) {
    colorsCount = 7;
    emptyBottlesCount = 2;
  } else if (level <= 60) {
    colorsCount = 8;
    emptyBottlesCount = 2;
  } else if (level <= 80) {
    colorsCount = 9;
    emptyBottlesCount = 2;
  } else {
    colorsCount = 10;
    emptyBottlesCount = 2;
  }

  return {
    level,
    colorsCount,
    bottlesCount: colorsCount + emptyBottlesCount,
    emptyBottlesCount,
  };
}

/**
 * Checks if a pour from one bottle index to another is valid
 */
export function isValidPour(board: BoardState, from: number, to: number): boolean {
  if (from === to) return false;
  if (from < 0 || from >= board.length || to < 0 || to >= board.length) return false;

  const source = board[from];
  const target = board[to];

  // Source has no liquid
  if (source.length === 0) return false;

  // Target is full
  if (target.length >= 4) return false;

  // Target has liquid, colors must match
  if (target.length > 0) {
    const sourceTopColor = source[source.length - 1];
    const targetTopColor = target[target.length - 1];
    if (sourceTopColor !== targetTopColor) return false;
  }

  return true;
}

/**
 * Calculates how many blocks of liquid would be poured from source to target
 */
export function getPourAmount(board: BoardState, from: number, to: number): number {
  if (!isValidPour(board, from, to)) return 0;

  const source = board[from];
  const target = board[to];

  const sourceTopColor = source[source.length - 1];
  const maxToPour = 4 - target.length;

  let pourCount = 0;
  for (let i = source.length - 1; i >= 0; i--) {
    if (source[i] === sourceTopColor && pourCount < maxToPour) {
      pourCount++;
    } else {
      break;
    }
  }

  return pourCount;
}

/**
 * Executes a pour, returns a new board state and number of units poured
 */
export function executePour(board: BoardState, from: number, to: number): { nextBoard: BoardState; amount: number } {
  const amount = getPourAmount(board, from, to);
  if (amount === 0) {
    return { nextBoard: board.map(b => [...b]), amount: 0 };
  }

  const nextBoard = board.map(b => [...b]);
  const pouredUnits = nextBoard[from].splice(nextBoard[from].length - amount, amount);
  nextBoard[to].push(...pouredUnits);

  return { nextBoard, amount };
}

/**
 * Check if the current board is in a solved state
 */
export function isSolved(board: BoardState): boolean {
  for (const bottle of board) {
    if (bottle.length === 0) continue;
    if (bottle.length !== 4) return false;
    const firstColor = bottle[0];
    if (bottle.some(c => c !== firstColor)) return false;
  }
  return true;
}

/**
 * Serializes board state into a canonical key (alphabetical sorting of bottles)
 * to allow state isomorphism and avoid redundant graph exploration.
 */
export function serializeBoard(board: BoardState): string {
  return board
    .map(bottle => bottle.join(','))
    .sort()
    .join('|');
}

/**
 * Normal BFS/DFS Solver with memoization to solve the board.
 * Returns the list of moves to solve, or null if unsolvable.
 */
export function solveBoard(board: BoardState): Move[] | null {
  const queue: { state: BoardState; path: Move[] }[] = [{ state: board, path: [] }];
  const visited = new Set<string>();
  visited.add(serializeBoard(board));

  // Cap nodes visited to avoid infinite loops on huge levels
  let iterations = 0;
  const maxIterations = 8000;

  while (queue.length > 0 && iterations < maxIterations) {
    iterations++;
    const current = queue.shift()!;
    const { state, path } = current;

    if (isSolved(state)) {
      return path;
    }

    // Find all valid moves
    for (let from = 0; from < state.length; from++) {
      if (state[from].length === 0) continue;
      
      // Optimization: If a bottle is already sorted (4 of same color), don't pour from it
      const bottle = state[from];
      if (bottle.length === 4 && bottle.every(c => c === bottle[0])) {
        continue;
      }

      for (let to = 0; to < state.length; to++) {
        if (from === to) continue;
        if (isValidPour(state, from, to)) {
          const { nextBoard } = executePour(state, from, to);
          const serialized = serializeBoard(nextBoard);

          if (!visited.has(serialized)) {
            visited.add(serialized);
            queue.push({
              state: nextBoard,
              path: [...path, { from, to }],
            });
          }
        }
      }
    }
  }

  return null;
}

/**
 * Check if the player is stuck (no valid moves possible from this state)
 */
export function isStuck(board: BoardState): boolean {
  if (isSolved(board)) return false;

  for (let from = 0; from < board.length; from++) {
    for (let to = 0; to < board.length; to++) {
      if (isValidPour(board, from, to)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Generate a solvable level layout dynamically based on level index.
 */
export function generateLevel(level: number): BoardState {
  const config = getLevelConfig(level);
  const rng = new SeededRandom(level * 1000 + 42); // Deterministic seed per level

  // Select random colors from palette
  const availableColors = rng.shuffle(PALETTE).slice(0, config.colorsCount);

  // Generate a random solved board and shuffle it, checking solvability
  let attempts = 0;
  while (attempts < 50) {
    attempts++;
    
    // Create a flat array of all color units (4 units per color)
    const blocks: Color[] = [];
    for (const color of availableColors) {
      for (let i = 0; i < 4; i++) {
        blocks.push(color);
      }
    }

    // Shuffle blocks
    const shuffledBlocks = rng.shuffle(blocks);

    // Fill bottles
    const board: BoardState = [];
    for (let i = 0; i < config.colorsCount; i++) {
      board.push(shuffledBlocks.slice(i * 4, (i + 1) * 4));
    }
    // Add empty bottles
    for (let i = 0; i < config.emptyBottlesCount; i++) {
      board.push([]);
    }

    // Verify it is solvable and requires at least some moves
    const solution = solveBoard(board);
    if (solution !== null && solution.length >= config.colorsCount * 2) {
      return board;
    }
  }

  // Fallback: If random shuffling fails, we do reverse pouring shuffling
  const board: BoardState = [];
  for (let i = 0; i < config.colorsCount; i++) {
    board.push(Array(4).fill(availableColors[i]));
  }
  for (let i = 0; i < config.emptyBottlesCount; i++) {
    board.push([]);
  }

  // Reverse pour shuffling
  let shuffles = 0;
  const maxShuffles = 40 + level * 2;
  while (shuffles < maxShuffles) {
    const from = rng.nextInt(0, board.length);
    const to = rng.nextInt(0, board.length);
    if (from !== to && board[from].length > 0 && board[to].length < 4) {
      // In reverse, we can pour any amount of the top color block
      const topColor = board[from][board[from].length - 1];
      let maxToMove = 4 - board[to].length;
      let count = 0;
      for (let i = board[from].length - 1; i >= 0; i--) {
        if (board[from][i] === topColor && count < maxToMove) {
          count++;
        } else {
          break;
        }
      }
      if (count > 0) {
        const units = board[from].splice(board[from].length - count, count);
        board[to].push(...units);
        shuffles++;
      }
    }
  }

  return board;
}
