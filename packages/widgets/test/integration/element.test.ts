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
import { afterEach, describe, expect, it } from 'vitest';
import '../../src/index';

const rpcAddr = process.env.TEST_RPC_ADDR || 'http://127.0.0.1:8080';

/**
 * `waitFor` polls until `check` passes.
 */
async function waitFor(check: () => boolean, timeout = 15000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * `mount` adds a widget for `documentKey` to the page.
 */
function mount(documentKey: string): ShadowRoot {
  const node = document.createElement('yorkie-comments') as HTMLElement;
  node.setAttribute('rpc-addr', rpcAddr);
  node.setAttribute('document-key', documentKey);
  document.body.append(node);
  return node.shadowRoot!;
}

const rows = (root: ShadowRoot) => [...root.querySelectorAll('.row')];

describe('<yorkie-comments> on two pages', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('shows a comment and a reaction from the other reader', async ({
    task,
  }) => {
    const key = `comments-el-${task.id}-${Date.now()}`.replace(/[^\w.-]/g, '-');
    const a = mount(key);
    const b = mount(key);
    const phase = (root: ShadowRoot) =>
      root.querySelector('.w')!.getAttribute('data-phase');
    await waitFor(() => phase(a) === 'live' && phase(b) === 'live');
    expect(b.querySelector('.notice')!.textContent).toContain(
      'No comments yet',
    );

    (a.querySelector('#name') as HTMLInputElement).value = 'mina';
    const body = a.querySelector('#body') as HTMLTextAreaElement;
    body.value = '<img src=x onerror=alert(1)> Does this hold for Tree edits?';
    body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
    );

    // The author's row shows at once, pending, then settles.
    await waitFor(() => rows(a).length === 1);
    expect(body.value).toBe('');
    await waitFor(() => !rows(a)[0].classList.contains('pending'));

    await waitFor(() => rows(b).length === 1);
    const row = rows(b)[0];
    expect(row.querySelector('.who')!.textContent).toBe('mina');
    expect(row.querySelector('.body')!.textContent).toBe(
      '<img src=x onerror=alert(1)> Does this hold for Tree edits?',
    );
    expect(row.querySelector('img')).toBeNull();
    expect(row.classList.contains('arrived')).toBe(true);

    const chip = row.querySelector('.chip') as HTMLButtonElement;
    expect(chip.hidden).toBe(true);
    chip.click();
    await waitFor(() => {
      const theirs = rows(a)[0].querySelector('.chip') as HTMLButtonElement;
      return !theirs.hidden && theirs.textContent!.includes('1');
    });
    // Both widgets share this browser's identity, so both mark it as own.
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });
});
