/**
 * A seeded pseudo-random number generator (PRNG) using the Mulberry32 algorithm.
 * Guarantees that any given seed produces the exact same sequence of numbers.
 */
export class SeededRandom {
  private state: number;

  constructor(seed: number) {
    // Ensure the seed is an integer and not 0
    this.state = Math.floor(seed) || 12345;
  }

  /**
   * Returns a float between 0 (inclusive) and 1 (exclusive)
   */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Returns an integer between min (inclusive) and max (exclusive)
   */
  nextInt(min: number, max: number): number {
    return Math.floor(min + this.next() * (max - min));
  }

  /**
   * Shuffles a shallow copy of an array using Fisher-Yates shuffle
   */
  shuffle<T>(array: T[]): T[] {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.nextInt(0, i + 1);
      const temp = arr[i];
      arr[i] = arr[j];
      arr[j] = temp;
    }
    return arr;
  }

  /**
   * Picks a random element from an array
   */
  pick<T>(array: T[]): T {
    const idx = this.nextInt(0, array.length);
    return array[idx];
  }
}
