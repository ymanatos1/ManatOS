import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UiDelayedActivityPresentation } from '../../src/index.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('surface-scoped delayed activity presentation', () => {
  it('does not flash for a fast operation, including at 199 ms', () => {
    const show = vi.fn();
    const activity = new UiDelayedActivityPresentation(show);
    activity.setPending(true);
    vi.advanceTimersByTime(199);
    expect(activity.snapshot).toEqual({ visible: false, covering: true });
    activity.setPending(false);
    vi.advanceTimersByTime(500);
    expect(activity.snapshot).toEqual({ visible: false, covering: false });
    expect(show).not.toHaveBeenCalledWith({ visible: true, covering: true });
    activity.dispose();
  });

  it('shows at 200 ms, then observes minimum visibility', () => {
    const activity = new UiDelayedActivityPresentation(() => {});
    activity.setPending(true);
    vi.advanceTimersByTime(200);
    expect(activity.snapshot).toEqual({ visible: true, covering: true });
    vi.advanceTimersByTime(1);
    activity.setPending(false);
    vi.advanceTimersByTime(158);
    expect(activity.snapshot.covering).toBe(true);
    vi.advanceTimersByTime(1);
    expect(activity.snapshot).toEqual({ visible: false, covering: false });
    activity.dispose();
  });

  it('reveals errors immediately even after the spinner is visible', () => {
    const activity = new UiDelayedActivityPresentation(() => {});
    activity.setPending(true);
    vi.advanceTimersByTime(201);
    activity.setPending(false, true);
    expect(activity.snapshot).toEqual({ visible: false, covering: false });
    activity.dispose();
  });

  it('cancels obsolete timers when a surface activity restarts or is disposed', () => {
    const show = vi.fn();
    const activity = new UiDelayedActivityPresentation(show);
    activity.setPending(true);
    vi.advanceTimersByTime(200);
    activity.setPending(false);
    vi.advanceTimersByTime(20);
    activity.setPending(true);
    vi.advanceTimersByTime(500);
    expect(activity.snapshot).toEqual({ visible: true, covering: true });
    const count = show.mock.calls.length;
    activity.dispose();
    vi.runAllTimers();
    expect(show).toHaveBeenCalledTimes(count);
  });

  it('reveals an error immediately even during minimum visible time', () => {
    const activity = new UiDelayedActivityPresentation(() => {});
    activity.setPending(true);
    vi.advanceTimersByTime(200);
    activity.setPending(false);
    vi.advanceTimersByTime(40);
    activity.setPending(false, true);
    expect(activity.snapshot).toEqual({ visible: false, covering: false });
    vi.advanceTimersByTime(200);
    expect(activity.snapshot).toEqual({ visible: false, covering: false });
    activity.dispose();
  });

  it('cleans an aborted opening without notifications after disposal', () => {
    const changed = vi.fn();
    const activity = new UiDelayedActivityPresentation(changed);
    activity.setPending(true);
    const count = changed.mock.calls.length;
    activity.dispose();
    vi.runAllTimers();
    activity.setPending(false);
    expect(changed).toHaveBeenCalledTimes(count);
  });

  it('starts a fresh opening delay when one Surface replaces another', () => {
    const activity = new UiDelayedActivityPresentation(() => {});
    activity.setPending(true);
    vi.advanceTimersByTime(150);
    activity.setPending(false, true);
    activity.setPending(true);
    vi.advanceTimersByTime(50);
    expect(activity.snapshot.visible).toBe(false);
    vi.advanceTimersByTime(150);
    expect(activity.snapshot).toEqual({ visible: true, covering: true });
    activity.dispose();
  });

  it('supports a second operation without reference counting or inherited timers', () => {
    const activity = new UiDelayedActivityPresentation(() => {});
    activity.setPending(true);
    activity.setPending(false);
    vi.advanceTimersByTime(200);
    activity.setPending(true);
    vi.advanceTimersByTime(200);
    expect(activity.snapshot.visible).toBe(true);
    activity.dispose();
  });
});
