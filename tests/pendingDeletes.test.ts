import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNDO_WINDOW_MS, flushPendingDeletes, isHidden, scheduleDelete } from '@/lib/client/pendingDeletes';

describe('Deletes with undo', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('hides at once, sends after the window, and stays hidden', async () => {
    const run = vi.fn(async () => true);
    scheduleDelete('a', run);
    expect(isHidden('a')).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(isHidden('a')).toBe(true);
  });

  it('undo cancels the request; undo after sending does nothing', async () => {
    const run = vi.fn(async () => true);
    const first = scheduleDelete('b', run);
    first.undo();
    expect(isHidden('b')).toBe(false);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2);
    expect(run).not.toHaveBeenCalled();

    const second = scheduleDelete('c', run);
    await flushPendingDeletes();
    second.undo();
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(isHidden('c')).toBe(true);
  });

  it('shows the record again when the delete fails', async () => {
    scheduleDelete('d', async () => false);
    scheduleDelete('e', async () => Promise.reject(new Error('offline')));
    await flushPendingDeletes();
    expect([isHidden('d'), isHidden('e')]).toEqual([false, false]);
  });
});
