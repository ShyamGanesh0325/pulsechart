import { describe, expect, it } from 'vitest';
import { PriceScale } from '../src/core/price-scale';
import { TimeScale } from '../src/core/time-scale';
import { buildTimeTicks, chooseTimeStepMs } from '../src/core/time-ticks';

const MIN = 60_000;

describe('TimeScale', () => {
  it('round-trips L(x(L)) == L', () => {
    const ts = new TimeScale(MIN);
    ts.setPlotBounds(8, 720);
    ts.scrollToLive(1000);

    for (const l of [950, 999.5, 1000, 1004.25]) {
      expect(ts.L(ts.x(l))).toBeCloseTo(l, 10);
    }
  });

  it('zoomAt keeps the anchor time under the same x', () => {
    const ts = new TimeScale(MIN);
    ts.setPlotBounds(10, 800);
    ts.scrollToLive(500);

    const anchorX = 320;
    const anchorTimeBefore = ts.lToTime(ts.L(anchorX));

    ts.zoomAt(anchorX, 1.8);
    const anchorTimeAfter = ts.lToTime(ts.L(anchorX));
    expect(anchorTimeAfter).toBeCloseTo(anchorTimeBefore, 6);

    ts.zoomAt(anchorX, 0.5);
    expect(ts.lToTime(ts.L(anchorX))).toBeCloseTo(anchorTimeBefore, 6);
  });

  it('appending while detached does not change rightL and increments newSinceDetached', () => {
    const ts = new TimeScale(MIN);
    ts.setPlotBounds(0, 800);
    ts.scrollToLive(100);
    expect(ts.followLive).toBe(true);

    // Append while following live -> rightL shifts by 1
    const rightFollowing = ts.rightL;
    ts.onBarAppended(101);
    expect(ts.rightL).toBe(rightFollowing + 1);
    expect(ts.newSinceDetached).toBe(0);

    // Pan left into history -> detaches from live
    ts.pan(200, 0, 101);
    expect(ts.followLive).toBe(false);
    const rightDetached = ts.rightL;

    ts.onBarAppended(102);
    ts.onBarAppended(103);
    expect(ts.rightL).toBe(rightDetached);
    expect(ts.newSinceDetached).toBe(2);

    // scrollToLive resets newSinceDetached
    ts.scrollToLive(103);
    expect(ts.followLive).toBe(true);
    expect(ts.newSinceDetached).toBe(0);
  });

  it('switchTimeframe keeps the centre time fixed when detached', () => {
    const ts = new TimeScale(MIN);
    ts.setPlotBounds(0, 800);
    ts.scrollToLive(1000);
    ts.pan(300, 0, 1000); // detach
    expect(ts.followLive).toBe(false);

    const centerX = ts.plotLeft + ts.plotW / 2;
    const centerTimeBefore = ts.lToTime(ts.L(centerX));

    ts.switchTimeframe(5 * MIN, 1000 * MIN);
    const centerTimeAfter = ts.lToTime(ts.L(centerX));
    expect(centerTimeAfter).toBeCloseTo(centerTimeBefore, 6);
  });

  it('resize keeps the right-edge time fixed', () => {
    const ts = new TimeScale(MIN);
    ts.setPlotBounds(8, 700);
    ts.scrollToLive(500);

    const rightTimeBefore = ts.lToTime(ts.rightL);
    ts.resize(8, 1100);
    const rightTimeAfter = ts.lToTime(ts.rightL);

    expect(rightTimeAfter).toBe(rightTimeBefore);
  });
});

describe('TimeTicks', () => {
  it('chooses the smallest step with labels >= 80px apart and formats day boundaries', () => {
    // 10px per 1m bar -> 1m = 10px, 5m = 50px, 15m = 150px >= 80px
    expect(chooseTimeStepMs(10 / MIN)).toBe(15 * MIN);
    // 2px per 1m bar -> 15m = 30px, 30m = 60px, 1h = 120px >= 80px
    expect(chooseTimeStepMs(2 / MIN)).toBe(60 * MIN);

    const ts = new TimeScale(MIN);
    ts.setPlotBounds(0, 800);
    const dayStart = Date.UTC(2026, 0, 10, 23, 30);
    ts.scrollToLive(dayStart / MIN + 40);
    const labels = buildTimeTicks(ts, 0, 80);
    expect(labels.length).toBeGreaterThan(0);
    // Day boundary 00:00 UTC formats as date ('Jan 11')
    expect(labels.some((l) => l.text === 'Jan 11')).toBe(true);
  });
});

describe('PriceScale', () => {
  it('generates nice ticks {1,2,2.5,5}*10^k for several ranges and handles flat range', () => {
    const ps = new PriceScale();
    ps.setPlotBounds(0, 400); // ~8 ticks (50px apart)

    for (const [low, high] of [
      [0.0012, 0.0028],
      [98.4, 104.6],
      [41_200, 43_800],
    ]) {
      ps.autoscale(low, high, 100);
      const { step, ticks } = ps.computeNiceTicks(50);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
      const exp = Math.floor(Math.log10(step));
      const norm = Number((step / Math.pow(10, exp)).toPrecision(6));
      expect([1, 2, 2.5, 5, 10]).toContain(norm);
    }

    // Flat range uses ±1%
    ps.autoscale(100, 100, 0);
    expect(ps.minDisplay).toBeCloseTo(99, 6);
    expect(ps.maxDisplay).toBeCloseTo(101, 6);
  });

  it('supports label-width hysteresis (grows immediately, shrinks only after >12px narrower for 2s)', () => {
    const ps = new PriceScale();
    const measure = (s: string) => s.length * 10;

    // Initial grow: '100000.00' = 9 chars * 10 + 14 pad = 104
    const w1 = ps.updateAxisWidth(['100000.00'], measure, 1000);
    expect(w1).toBe(104);

    // Narrower by > 12px: '10.00' = 5*10 + 14 = 64 (< 104 - 12 = 92)
    // At t=1500 starts the 2000ms timer -> must NOT shrink yet
    expect(ps.updateAxisWidth(['10.00'], measure, 1500)).toBe(104);
    // At t=3499 (1999ms elapsed) -> still must NOT shrink
    expect(ps.updateAxisWidth(['10.00'], measure, 3499)).toBe(104);
    // At t=3500 (2000ms elapsed) -> shrinks!
    expect(ps.updateAxisWidth(['10.00'], measure, 3500)).toBe(64);
  });

  it('computes percent mode relative to anchorClose', () => {
    const ps = new PriceScale();
    ps.setPlotBounds(0, 200);
    ps.setPercentAnchor(100);
    ps.autoscale(95, 110, 0);

    expect(ps.toDisplayValue(110)).toBeCloseTo(10, 6);
    expect(ps.toDisplayValue(95)).toBeCloseTo(-5, 6);
    expect(ps.formatValue(110, 2)).toBe('+10.00%');
  });
});
