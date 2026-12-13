/*
 * Copyright 2026 The Yorkie Authors. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RetryMaxDelay, retryDelay, scheduleRetry } from '../../src/retry';

// The ceiling of each wait for failures 1..10: doubling from 1s, capped at 30s.
const Ceilings = [
  1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000, 30_000, 30_000,
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('retryDelay', () => {
  it('waits the lower half of each ceiling when Math.random is 0', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    Ceilings.forEach((ceiling, i) => {
      expect(retryDelay(i + 1)).toBe(ceiling / 2);
    });
  });

  it('waits up to each ceiling when Math.random is 1', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    Ceilings.forEach((ceiling, i) => {
      expect(retryDelay(i + 1)).toBe(ceiling);
    });
  });

  it('starts between 500ms and 1s and never exceeds 30s', () => {
    for (const random of [0, 0.5, 1]) {
      vi.spyOn(Math, 'random').mockReturnValue(random);
      expect(retryDelay(1)).toBeGreaterThanOrEqual(500);
      expect(retryDelay(1)).toBeLessThanOrEqual(1000);
      for (let failures = 1; failures <= 100; failures++) {
        expect(retryDelay(failures)).toBeLessThanOrEqual(RetryMaxDelay);
      }
    }
    expect(RetryMaxDelay).toBe(30_000);
  });
});

describe('scheduleRetry', () => {
  let visibility: DocumentVisibilityState = 'visible';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Pin the first wait to 500ms.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    // Drop the own property so the jsdom getter on the prototype is back.
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  /**
   * `setVisibility` changes the page visibility and dispatches the event.
   */
  function setVisibility(state: DocumentVisibilityState) {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  }

  /**
   * `fireEverything` sets off every trigger `scheduleRetry` listens to.
   */
  function fireEverything() {
    window.dispatchEvent(new Event('online'));
    setVisibility('visible');
    vi.advanceTimersByTime(RetryMaxDelay * 2);
  }

  it('fires when the backoff elapses', () => {
    const run = vi.fn();
    scheduleRetry(1, run);

    vi.advanceTimersByTime(499);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('fires right away when the browser comes back online', () => {
    const run = vi.fn();
    scheduleRetry(1, run);

    window.dispatchEvent(new Event('online'));
    expect(run).toHaveBeenCalledTimes(1);
    // The backoff timer is cleared, not just ignored when it fires.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fires when the page becomes visible, not when it is hidden', () => {
    const run = vi.fn();
    scheduleRetry(1, run);

    setVisibility('hidden');
    expect(run).not.toHaveBeenCalled();

    setVisibility('visible');
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fires once, whichever trigger comes first', () => {
    const run = vi.fn();
    scheduleRetry(1, run);

    window.dispatchEvent(new Event('online'));
    fireEverything();
    window.dispatchEvent(new Event('online'));

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('removes its timer and listeners when it fires', () => {
    const addWindow = vi.spyOn(window, 'addEventListener');
    const removeWindow = vi.spyOn(window, 'removeEventListener');
    const addDocument = vi.spyOn(document, 'addEventListener');
    const removeDocument = vi.spyOn(document, 'removeEventListener');
    scheduleRetry(1, vi.fn());

    vi.advanceTimersByTime(500);

    expect(removeWindow).toHaveBeenCalledWith(
      'online',
      addWindow.mock.calls.find(([type]) => type === 'online')![1],
    );
    expect(removeDocument).toHaveBeenCalledWith(
      'visibilitychange',
      addDocument.mock.calls.find(([type]) => type === 'visibilitychange')![1],
    );
  });

  it('never fires once cancelled, and removes its timer and listeners', () => {
    const addWindow = vi.spyOn(window, 'addEventListener');
    const removeWindow = vi.spyOn(window, 'removeEventListener');
    const addDocument = vi.spyOn(document, 'addEventListener');
    const removeDocument = vi.spyOn(document, 'removeEventListener');
    const run = vi.fn();
    const cancel = scheduleRetry(1, run);
    expect(vi.getTimerCount()).toBe(1);

    cancel();

    expect(vi.getTimerCount()).toBe(0);
    expect(removeWindow).toHaveBeenCalledWith(
      'online',
      addWindow.mock.calls.find(([type]) => type === 'online')![1],
    );
    expect(removeDocument).toHaveBeenCalledWith(
      'visibilitychange',
      addDocument.mock.calls.find(([type]) => type === 'visibilitychange')![1],
    );
    fireEverything();
    expect(run).not.toHaveBeenCalled();

    // Cancelling again, or after firing, does nothing.
    cancel();
    expect(run).not.toHaveBeenCalled();
  });
});
