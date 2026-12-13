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

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../src/port', () => ({ connectPort: vi.fn(), sendToSDK: vi.fn() }));

const control = {
  isImported: false,
  importedFrom: undefined as string | undefined,
  importRecording: vi.fn(),
  leaveImport: vi.fn(),
  exportCurrent: vi.fn(() => ({
    docKey: 'doc',
    events: [[{ type: 'initialized', source: 'local', value: {} }]],
    notifications: [],
    sdkVersion: '0.7.32',
  })),
};
vi.mock('../src/devtools/contexts/YorkieSource', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRecordingControl: () => control,
}));

import {
  RecordingErrorBanner,
  RecordingMenu,
} from '../src/devtools/components/RecordingMenu';
import { ImportBanner } from '../src/devtools/components/ImportBanner';
import { createRecording, serializeRecording } from '../src/devtools/recording';

/**
 * `Harness` wires the menu to the error banner the way the shell does.
 */
function Harness() {
  const [error, setError] = useState<string>();
  return (
    <>
      <RecordingMenu
        onError={setError}
        onImported={() => undefined}
        hasError={error !== undefined}
      />
      {error && (
        <RecordingErrorBanner
          message={error}
          onDismiss={() => setError(undefined)}
        />
      )}
    </>
  );
}

const choose = (text: string, name = 'rec.json') => {
  const input = screen.getByTestId('recording-file-input') as HTMLInputElement;
  const file = new File([text], name, { type: 'application/json' });
  // NOTE(hackerwins): jsdom's File has no `text`; Chrome's does.
  Object.assign(file, { text: async () => text });
  fireEvent.change(input, { target: { files: [file] } });
};

describe('RecordingMenu', () => {
  beforeEach(() => {
    control.importRecording.mockClear();
  });

  it('names both buttons', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import…' })).toBeTruthy();
  });

  it('shows the parser message inline and dismisses it', async () => {
    render(<Harness />);
    choose('{"format":"har"}', 'trace.har.json');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(
      /Could not open trace\.har\.json: This file is not a Yorkie Devtools recording/,
    );
    expect(alert.closest('.banner--error')).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: 'Import…' })
        .getAttribute('aria-describedby'),
    ).toBe('devtools-recording-error');
    expect(control.importRecording).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses a file past the size limit before reading it', async () => {
    render(<Harness />);
    const input = screen.getByTestId('recording-file-input');
    const file = new File(['{}'], 'huge.json');
    Object.defineProperty(file, 'size', { value: 21 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [file] } });
    expect((await screen.findByRole('alert')).textContent).toBe(
      'huge.json is larger than 20 MB. Open a smaller recording.',
    );
  });

  it('hands a valid file to the source', async () => {
    render(<Harness />);
    choose(
      serializeRecording(
        createRecording({
          docKey: 'doc',
          events: [
            [{ type: 'initialized', source: 'local', value: {} }],
          ] as any,
          notifications: [],
        }),
      ),
    );
    await waitFor(() => expect(control.importRecording).toHaveBeenCalled());
    expect(control.importRecording.mock.calls[0][0]).toMatchObject({
      docKey: 'doc',
      source: 'rec.json',
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows why a document too deep to export cannot be saved', () => {
    let value: unknown = {};
    for (let i = 0; i < 200_000; i++) value = { a: value };
    control.exportCurrent.mockReturnValueOnce({
      docKey: 'doc',
      events: [[{ type: 'initialized', source: 'local', value }]] as any,
      notifications: [],
      sdkVersion: '0.7.32',
    });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(
      screen.getByText(/This document is nested too deeply to export\./),
    ).toBeTruthy();
  });

  it('downloads the export through an object URL and revokes it', async () => {
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(create).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:x'));
    click.mockRestore();
  });
});

describe('ImportBanner', () => {
  it('shows only while a recording is open', () => {
    const { rerender } = render(<ImportBanner />);
    expect(screen.queryByRole('status')).toBeNull();
    control.isImported = true;
    rerender(
      <ImportBanner
        info={{
          fileName: 'rec.json',
          exportedAt: '2026-12-13T01:02:03Z',
          sdkVersion: '0.7.32',
        }}
      />,
    );
    expect(screen.getByRole('status').textContent).toMatch(
      /^Viewing an imported recording: rec\.json, exported .* from @yorkie-js\/sdk v0\.7\.32\./,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Return to live page' }),
    );
    expect(control.leaveImport).toHaveBeenCalledOnce();
    control.isImported = false;
  });
});
