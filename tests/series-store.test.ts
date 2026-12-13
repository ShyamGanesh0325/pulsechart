import { describe, expect, it } from 'vitest';
import { SeriesStore } from '../src/core/series-store';
import { Provenance } from '../src/core/types';

describe('K. SeriesStore unit tests', () => {
  it('grows capacity past initial size while preserving all data', () => {
    const store = new SeriesStore(1000, 4);
    expect(store.capacity).toBe(4);

    for (let i = 0; i < 20; i++) {
      store.append(i * 60_000, 10 + i, 15 + i, 5 + i, 12 + i, 100 + i, i * 60_000, i * 60_000, Provenance.HISTORY);
    }

    expect(store.length).toBe(20);
    expect(store.capacity).toBeGreaterThanOrEqual(20);
    for (let i = 0; i < 20; i++) {
      expect(store.getBar(i)).toEqual({
        time: i * 60_000,
        open: 10 + i,
        high: 15 + i,
        low: 5 + i,
        close: 12 + i,
        volume: 100 + i,
      });
    }
  });

  it('supports insertAt at index 0, middle, and end', () => {
    const store = new SeriesStore(100, 4);

    // End (empty -> index 0)
    store.insertAt(0, 200, 2, 2, 2, 2, 2, 200, 200, Provenance.LIVE);
    // Beginning (index 0)
    store.insertAt(0, 100, 1, 1, 1, 1, 1, 100, 100, Provenance.LIVE);
    // End (index 2)
    store.insertAt(2, 400, 4, 4, 4, 4, 4, 400, 400, Provenance.LIVE);
    // Middle (index 2)
    store.insertAt(2, 300, 3, 3, 3, 3, 3, 300, 300, Provenance.LIVE);

    expect(store.length).toBe(4);
    expect([store.timeAt(0), store.timeAt(1), store.timeAt(2), store.timeAt(3)]).toEqual([100, 200, 300, 400]);
  });

  it('indexOf returns -(insertionPoint + 1) for missing times', () => {
    const store = new SeriesStore();
    store.append(100, 1, 1, 1, 1, 1, 100, 100, Provenance.HISTORY);
    store.append(200, 2, 2, 2, 2, 2, 200, 200, Provenance.HISTORY);
    store.append(400, 4, 4, 4, 4, 4, 400, 400, Provenance.HISTORY);

    expect(store.indexOf(50)).toBe(-1); // insertionPoint 0 -> -(0+1)
    expect(store.indexOf(150)).toBe(-2); // insertionPoint 1 -> -(1+1)
    expect(store.indexOf(300)).toBe(-3); // insertionPoint 2 -> -(2+1)
    expect(store.indexOf(500)).toBe(-4); // insertionPoint 3 -> -(3+1)
    expect(store.indexOf(200)).toBe(1);
  });
});
