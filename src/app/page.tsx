'use client';

import React, { useState, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';

const BabylonGame = dynamic(() => import('../components/BabylonGame'), {
  ssr: false,
});

import {
  BoardState,
  generateLevel,
  solveBoard,
  isSolved,
  isStuck,
  Move,
  executePour
} from '../utils/gameLogic';
import {
  playClickSound,
  playSuccessSound,
  playWinSound,
  playPourSound,
  playErrorSound
} from '../utils/sound';

export default function Home() {
  // Game States
  const [level, setLevel] = useState<number>(1);
  const [board, setBoard] = useState<BoardState>([]);
  const [selectedBottle, setSelectedBottle] = useState<number | null>(null);
  const [history, setHistory] = useState<BoardState[]>([]);
  const [extraBottlesUsed, setExtraBottlesUsed] = useState<number>(0);
  const [isAnimating, setIsAnimating] = useState<boolean>(false);
  
  // Custom Popups & UI States
  const [showVictory, setShowVictory] = useState<boolean>(false);
  const [showStuck, setShowStuck] = useState<boolean>(false);
  const [activeHint, setActiveHint] = useState<Move | null>(null);
  const [coins, setCoins] = useState<number>(100);
  const [isMuted, setIsMuted] = useState<boolean>(false);

  // Reference to avoid stale closures in listeners
  const boardRef = useRef<BoardState>([]);
  useEffect(() => {
    boardRef.current = board;
  }, [board]);

  // Load progression from localStorage on mount
  useEffect(() => {
    const savedLevel = localStorage.getItem('magic-sort-level');
    const savedCoins = localStorage.getItem('magic-sort-coins');
    const savedMuted = localStorage.getItem('magic-sort-muted');

    if (savedLevel) setLevel(parseInt(savedLevel, 10));
    if (savedCoins) setCoins(parseInt(savedCoins, 10));
    if (savedMuted) setIsMuted(savedMuted === 'true');
  }, []);

  // Initialize level
  useEffect(() => {
    const freshBoard = generateLevel(level);
    setBoard(freshBoard);
    setSelectedBottle(null);
    setHistory([]);
    setExtraBottlesUsed(0);
    setShowVictory(false);
    setShowStuck(false);
    setActiveHint(null);
  }, [level]);

  // Check Stuck/Win conditions on board updates (when not animating)
  useEffect(() => {
    if (isAnimating || board.length === 0) return;

    if (isSolved(board)) {
      if (!isMuted) playWinSound();
      setShowVictory(true);
      const newCoins = coins + 15;
      setCoins(newCoins);
      localStorage.setItem('magic-sort-coins', newCoins.toString());
      
      // Save progression
      const nextLevel = level + 1;
      localStorage.setItem('magic-sort-level', nextLevel.toString());
    } else if (isStuck(board)) {
      setShowStuck(true);
    }
  }, [board, isAnimating]);

  // Click on a bottle
  const handleBottleClick = (idx: number) => {
    if (idx === -1) {
      setSelectedBottle(null);
      return;
    }
    if (!isMuted) playClickSound();
    setSelectedBottle(idx);
    setActiveHint(null); // Clear hint on interaction
  };

  // Completed move from GameCanvas
  const handleMoveComplete = (nextBoard: BoardState, fromIdx: number) => {
    if (!isMuted) playPourSound(0.4);
    // Push previous state to history
    setHistory(prev => [...prev, board]);
    setBoard(nextBoard);
    setSelectedBottle(prev => prev === fromIdx ? null : prev);
    setActiveHint(null);
  };

  // Booster: Undo Move
  const handleUndo = () => {
    if (history.length === 0 || isAnimating) return;
    if (coins < 5) {
      if (!isMuted) playErrorSound();
      alert('Not enough coins! (Undo costs 5 coins)');
      return;
    }

    if (!isMuted) playClickSound();
    const prevBoard = history[history.length - 1];
    setBoard(prevBoard);
    setHistory(prev => prev.slice(0, prev.length - 1));
    setSelectedBottle(null);
    setShowStuck(false);
    setActiveHint(null);
    
    const newCoins = coins - 5;
    setCoins(newCoins);
    localStorage.setItem('magic-sort-coins', newCoins.toString());
  };

  // Booster: Reset Level
  const handleReset = () => {
    if (isAnimating) return;
    if (!isMuted) playClickSound();
    const freshBoard = generateLevel(level);
    setBoard(freshBoard);
    setSelectedBottle(null);
    setHistory([]);
    setExtraBottlesUsed(0);
    setShowStuck(false);
    setActiveHint(null);
  };

  // Booster: Add Bottle
  const handleAddBottle = () => {
    if (isAnimating) return;
    if (extraBottlesUsed >= 1) {
      alert('Only 1 extra bottle allowed per level!');
      return;
    }
    if (coins < 25) {
      if (!isMuted) playErrorSound();
      alert('Not enough coins! (+Bottle costs 25 coins)');
      return;
    }

    if (!isMuted) playClickSound();
    // Add an empty bottle
    setBoard(prev => [...prev, []]);
    setExtraBottlesUsed(prev => prev + 1);
    setShowStuck(false);
    setActiveHint(null);

    const newCoins = coins - 25;
    setCoins(newCoins);
    localStorage.setItem('magic-sort-coins', newCoins.toString());
  };

  // Booster: Solve / Hint
  const handleHint = () => {
    if (isAnimating || showVictory) return;
    if (coins < 10) {
      if (!isMuted) playErrorSound();
      alert('Not enough coins! (Hint costs 10 coins)');
      return;
    }

    if (!isMuted) playClickSound();
    const solution = solveBoard(board);
    if (solution && solution.length > 0) {
      setActiveHint(solution[0]);
      
      const newCoins = coins - 10;
      setCoins(newCoins);
      localStorage.setItem('magic-sort-coins', newCoins.toString());
    } else {
      alert('This board layout is unsolvable from this state. Try to Undo or Reset!');
    }
  };

  // Stuck Booster: Shuffle
  const handleShuffle = () => {
    if (isAnimating) return;
    if (coins < 15) {
      if (!isMuted) playErrorSound();
      alert('Not enough coins! (Shuffle costs 15 coins)');
      return;
    }

    if (!isMuted) playClickSound();

    // Re-shuffle color layers dynamically to find a solvable state
    let attempts = 0;
    let shuffledBoard = [...board];
    const completedBottles: number[] = [];

    // Identify completed bottles
    board.forEach((bottle, idx) => {
      if (bottle.length === 4 && bottle.every(c => c === bottle[0])) {
        completedBottles.push(idx);
      }
    });

    while (attempts < 100) {
      attempts++;
      // Collect all liquid blocks from non-completed bottles
      const blocks: string[] = [];
      board.forEach((bottle, idx) => {
        if (completedBottles.includes(idx)) return;
        blocks.push(...bottle);
      });

      // Simple pseudo-random shuffle of these blocks
      for (let i = blocks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
      }

      // Re-distribute blocks back to non-completed bottles
      let blockIdx = 0;
      shuffledBoard = board.map((bottle, idx) => {
        if (completedBottles.includes(idx)) return [...bottle];
        
        const originalSize = bottle.length;
        const newBottle = [];
        for (let s = 0; s < originalSize; s++) {
          if (blockIdx < blocks.length) {
            newBottle.push(blocks[blockIdx++]);
          }
        }
        return newBottle;
      });

      // Verify that this new configuration is solvable
      const solution = solveBoard(shuffledBoard);
      if (solution !== null && solution.length > 0) {
        setBoard(shuffledBoard);
        setHistory([]); // Reset history to avoid issues
        setShowStuck(false);
        setActiveHint(null);
        
        const newCoins = coins - 15;
        setCoins(newCoins);
        localStorage.setItem('magic-sort-coins', newCoins.toString());
        return;
      }
    }

    alert('Could not find a solvable shuffle. Please use Undo or Reset!');
  };

  const handleNextLevel = () => {
    if (!isMuted) playSuccessSound();
    setLevel(prev => prev + 1);
  };

  const toggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    localStorage.setItem('magic-sort-muted', nextMuted.toString());
  };

  return (
    <div className="relative h-[100dvh] w-full flex flex-col items-center bg-gradient-to-br from-[#0c0d14] via-[#141624] to-[#0c0d14] text-white select-none overflow-hidden py-3 px-3 sm:py-6 sm:px-4">
      {/* Background magical glows */}
      <div className="absolute top-[-10%] left-[-10%] w-[50%] h-[50%] bg-[#4f46e5]/10 rounded-full blur-[100px] pointer-events-none" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[50%] h-[50%] bg-[#ec4899]/10 rounded-full blur-[100px] pointer-events-none" />

      {/* Header Panel */}
      <header className="w-full max-w-md flex justify-between items-center bg-white/5 backdrop-blur-md rounded-2xl px-4 py-2.5 sm:px-5 sm:py-3.5 border border-white/10 shadow-2xl mb-2 sm:mb-4 shrink-0">
        <div className="flex flex-col">
          <span className="text-xs font-semibold uppercase tracking-wider text-[#a78bfa] drop-shadow">Alchemy Sort</span>
          <h1 className="text-xl font-bold tracking-tight bg-gradient-to-r from-white via-[#d8b4fe] to-[#ec4899] bg-clip-text text-transparent">Level {level}</h1>
        </div>

        <div className="flex items-center gap-4">
          {/* Coin Counter */}
          <div className="flex items-center gap-1.5 bg-yellow-500/10 border border-yellow-500/30 rounded-full py-1 px-3.5 text-yellow-400 font-bold text-sm shadow-inner shadow-yellow-500/5">
            <span className="text-base">🪙</span>
            <span>{coins}</span>
          </div>

          {/* Sound Button */}
          <button
            onClick={toggleMute}
            className="w-9 h-9 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-lg hover:bg-white/10 active:scale-95 transition-all cursor-pointer shadow-lg"
          >
            {isMuted ? '🔇' : '🔊'}
          </button>
        </div>
      </header>

      {/* Helper Hint Display */}
      {activeHint && (
        <div className="mb-4 bg-[#8b5cf6]/20 border border-[#8b5cf6]/40 text-[#c084fc] px-4 py-2 rounded-xl text-sm font-semibold animate-pulse shadow-lg flex items-center gap-2">
          <span>🔮</span>
          <span>Hint: Pour bottle {activeHint.from + 1} to bottle {activeHint.to + 1}</span>
        </div>
      )}

      {/* Game Canvas Area */}
      <main className="flex-1 w-full max-w-md min-h-0 flex flex-col justify-center items-center">
        <BabylonGame
          board={board}
          selectedBottle={selectedBottle}
          onBottleClick={handleBottleClick}
          isAnimating={isAnimating}
          setIsAnimating={setIsAnimating}
          onMoveComplete={handleMoveComplete}
          isMuted={isMuted}
        />
      </main>

      {/* Control Buttons Bar */}
      <footer className="w-full max-w-md grid grid-cols-4 gap-2 sm:gap-3 bg-white/5 backdrop-blur-md rounded-2xl p-3 sm:p-4 border border-white/10 shadow-2xl mt-2 sm:mt-4 shrink-0">
        {/* Reset */}
        <button
          onClick={handleReset}
          disabled={isAnimating}
          className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 active:scale-95 transition-all cursor-pointer disabled:opacity-50 disabled:pointer-events-none shadow"
        >
          <span className="text-xl">🔄</span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">Reset</span>
        </button>

        {/* Undo */}
        <button
          onClick={handleUndo}
          disabled={history.length === 0 || isAnimating}
          className="relative flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 active:scale-95 transition-all cursor-pointer disabled:opacity-30 disabled:pointer-events-none shadow"
        >
          <span className="text-xl">↩️</span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">Undo</span>
          <div className="absolute top-1.5 right-1.5 bg-yellow-500 text-black font-extrabold text-[8px] px-1 rounded-full border border-black">5</div>
        </button>

        {/* Add Bottle */}
        <button
          onClick={handleAddBottle}
          disabled={extraBottlesUsed >= 1 || isAnimating}
          className="relative flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 active:scale-95 transition-all cursor-pointer disabled:opacity-30 disabled:pointer-events-none shadow"
        >
          <span className="text-xl">🧪</span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">+Tube</span>
          <div className="absolute top-1.5 right-1.5 bg-yellow-500 text-black font-extrabold text-[8px] px-1 rounded-full border border-black">25</div>
        </button>

        {/* Hint */}
        <button
          onClick={handleHint}
          disabled={isAnimating || showVictory}
          className="relative flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 active:scale-95 transition-all cursor-pointer disabled:opacity-30 disabled:pointer-events-none shadow"
        >
          <span className="text-xl">🔮</span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">Hint</span>
          <div className="absolute top-1.5 right-1.5 bg-yellow-500 text-black font-extrabold text-[8px] px-1 rounded-full border border-black">10</div>
        </button>
      </footer>

      {/* Stuck Modal Overlay */}
      {showStuck && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-fade-in">
          <div className="bg-gradient-to-b from-[#1c1f35] to-[#111322] border border-white/10 w-full max-w-xs rounded-3xl p-6 text-center shadow-2xl flex flex-col gap-4 animate-scale-up">
            <span className="text-4xl">⚠️</span>
            <h2 className="text-2xl font-bold bg-gradient-to-r from-red-400 to-[#ec4899] bg-clip-text text-transparent">No Moves Left!</h2>
            <p className="text-xs text-zinc-400 leading-relaxed">The board has reached an unsolvable layout. Use magic tool to shuffle the tubes and continue!</p>
            
            <div className="flex flex-col gap-2.5 mt-2">
              <button
                onClick={handleShuffle}
                className="w-full py-3 bg-gradient-to-r from-[#8b5cf6] to-[#ec4899] hover:brightness-110 active:scale-[0.98] transition-all font-bold text-sm rounded-xl cursor-pointer shadow-lg shadow-[#8b5cf6]/20 relative"
              >
                🔮 Magic Shuffle
                <div className="absolute top-1/2 -translate-y-1/2 right-4 bg-yellow-500 text-black font-extrabold text-[9px] px-1.5 py-0.5 rounded-full border border-black">15</div>
              </button>
              <button
                onClick={handleReset}
                className="w-full py-2.5 bg-white/5 border border-white/10 hover:bg-white/10 active:scale-[0.98] transition-all font-bold text-sm rounded-xl cursor-pointer"
              >
                Restart Level
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Victory Modal Overlay */}
      {showVictory && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-fade-in">
          <div className="bg-gradient-to-b from-[#1c1f35] to-[#111322] border border-yellow-500/20 w-full max-w-xs rounded-3xl p-6 text-center shadow-2xl flex flex-col gap-4 animate-scale-up">
            <span className="text-5xl animate-bounce">🏆</span>
            <h2 className="text-2xl font-black bg-gradient-to-r from-yellow-400 via-amber-300 to-yellow-500 bg-clip-text text-transparent uppercase tracking-wide">Excellent!</h2>
            <p className="text-xs text-zinc-300">Level {level} completed successfully!</p>
            
            <div className="bg-yellow-500/10 border border-yellow-500/20 py-2 rounded-2xl flex items-center justify-center gap-2 text-yellow-400 font-bold text-sm">
              <span>🪙 Reward:</span>
              <span>+15 Coins</span>
            </div>

            <button
              onClick={handleNextLevel}
              className="w-full py-3.5 bg-gradient-to-r from-yellow-500 via-amber-400 to-yellow-600 hover:brightness-110 active:scale-[0.98] text-black font-extrabold text-sm rounded-xl transition-all cursor-pointer shadow-lg shadow-yellow-500/20"
            >
              Continue
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
