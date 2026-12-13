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

/**
 * `RetryBaseDelay` is the wait before the first retry of a failed activate or
 * attach, in milliseconds. Each failure in a row doubles it.
 */
export const RetryBaseDelay = 1000;

/**
 * `RetryMaxDelay` caps the wait between retries, in milliseconds.
 */
export const RetryMaxDelay = 30_000;

/**
 * `retryDelay` returns the wait before the next attempt after `failures`
 * failures in a row (1 for the first). It doubles from `RetryBaseDelay` up to
 * `RetryMaxDelay`, then picks a random point in its upper half, so that the
 * clients of a server that just came back do not all retry at once.
 */
export function retryDelay(failures: number): number {
  const ceiling = Math.min(
    RetryMaxDelay,
    RetryBaseDelay * 2 ** Math.max(0, failures - 1),
  );
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

/**
 * `scheduleRetry` calls `run` once, after `retryDelay(failures)`, or earlier
 * when the browser comes back online or the page becomes visible again:
 * the moments a device that slept or lost its network is most likely to
 * succeed. It returns a function that cancels the call; cancelling after
 * `run` was called does nothing.
 *
 * It schedules one call and keeps no count: there is no cap on attempts.
 * Callers schedule again after each retryable failure, and stop by not
 * scheduling or by cancelling, as `YorkieProvider` and `DocumentProvider` do
 * on unmount.
 */
export function scheduleRetry(failures: number, run: () => void): () => void {
  let settled = false;

  const cancel = () => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', fire);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };

  /**
   * `fire` calls `run` unless the retry was already cancelled or fired.
   */
  function fire() {
    if (settled) {
      return;
    }
    cancel();
    run();
  }

  /**
   * `onVisibilityChange` fires the retry when the page becomes visible.
   */
  function onVisibilityChange() {
    if (document.visibilityState === 'visible') {
      fire();
    }
  }

  const timer = setTimeout(fire, retryDelay(failures));
  if (typeof window !== 'undefined') {
    window.addEventListener('online', fire);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return cancel;
}
