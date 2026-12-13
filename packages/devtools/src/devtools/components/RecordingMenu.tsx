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

import { useRef } from 'react';
import type { ChangeEvent, ComponentProps } from 'react';
import { useRecordingControl } from '../contexts/YorkieSource';
import { getExtensionVersion } from './VersionNotice';
import {
  MaxRecordingBytes,
  createRecording,
  parseRecording,
  recordingFileName,
  serializeRecording,
} from '../recording';
import type { ImportedRecordingInfo } from '../recording';
import { CloseIcon, ErrorIcon } from '../icons';

/**
 * `RecordingIcon` draws the 16px line icons the menu shows in place of its
 * labels when the panel is narrow.
 */
function RecordingIcon({ d, ...props }: { d: string } & ComponentProps<'svg'>) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <path d={d} />
    </svg>
  );
}

// An arrow into a tray, and an arrow out of one.
const ExportPath = 'M8 2.75v7M5 7l3 3 3-3M3 11v2.25h10V11';
const ImportPath = 'M8 10.25v-7M5 6l3-3 3 3M3 11v2.25h10V11';

/** `RecordingErrorId` is the id of the error banner the buttons describe. */
export const RecordingErrorId = 'devtools-recording-error';

/**
 * `downloadText` saves text as a file through a temporary object URL.
 */
function downloadText(text: string, fileName: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // NOTE(hackerwins): The download reads the URL after `click` returns, so
  // it is revoked on the next task rather than right away.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

type Props = {
  /** Called with a message to show, or `undefined` to clear it. */
  onError: (message: string | undefined) => void;
  /** Called with what the import banner says once a file is opened. */
  onImported: (info: ImportedRecordingInfo) => void;
  /** Whether an error is shown, so the buttons can point at it. */
  hasError?: boolean;
};

/**
 * `RecordingMenu` saves what the panel shows to a file and opens a saved
 * file in its place.
 */
export function RecordingMenu({ onError, onImported, hasError }: Props) {
  const { importRecording, exportCurrent } = useRecordingControl();
  const inputRef = useRef<HTMLInputElement>(null);
  const describedBy = hasError ? RecordingErrorId : undefined;

  const onExport = () => {
    try {
      const current = exportCurrent();
      const recording = createRecording(current, {
        devtoolsVersion: getExtensionVersion(),
      });
      downloadText(
        serializeRecording(recording),
        recordingFileName(current.docKey, new Date()),
      );
      onError(undefined);
    } catch (error) {
      onError(`Could not export this recording: ${messageOf(error)}`);
    }
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // NOTE(hackerwins): Clearing the input lets the same file be chosen
    // again, which fires no change event otherwise.
    input.value = '';
    if (!file) return;
    if (file.size > MaxRecordingBytes) {
      onError(
        `${file.name} is larger than ${MaxRecordingBytes / 1024 / 1024} MB. Open a smaller recording.`,
      );
      return;
    }
    try {
      const recording = parseRecording(await file.text());
      importRecording({
        docKey: recording.docKey,
        events: recording.events,
        notifications: recording.notifications,
        checkpoint: recording.checkpoint,
        source: file.name,
      });
      onImported({
        fileName: file.name,
        exportedAt: recording.exportedAt,
        sdkVersion: recording.sdkVersion,
      });
      onError(undefined);
    } catch (error) {
      onError(`Could not open ${file.name}: ${messageOf(error)}`);
    }
  };

  return (
    <div
      className="devtools-recording-menu"
      role="group"
      aria-label="Recording"
    >
      <button
        type="button"
        className="text-btn"
        title="Save the changes and events shown here to a file"
        aria-label="Export"
        aria-describedby={describedBy}
        onClick={onExport}
      >
        <RecordingIcon d={ExportPath} />
        <span className="recording-label">Export</span>
      </button>
      <button
        type="button"
        className="text-btn"
        title="Open a recording saved with Export"
        aria-label="Import…"
        aria-describedby={describedBy}
        onClick={() => inputRef.current?.click()}
      >
        <RecordingIcon d={ImportPath} />
        <span className="recording-label">Import…</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        hidden
        tabIndex={-1}
        aria-label="Recording file"
        data-testid="recording-file-input"
        onChange={onFile}
      />
    </div>
  );
}

/**
 * `RecordingErrorBanner` shows why an export or import failed.
 */
export function RecordingErrorBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div className="banner banner--error banner--wrap" id={RecordingErrorId}>
      <span className="banner-icon" aria-hidden="true">
        <ErrorIcon />
      </span>
      <span className="banner-text" role="alert">
        {message}
      </span>
      <span className="banner-action">
        <button
          type="button"
          className="icon-btn"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={onDismiss}
        >
          <CloseIcon aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}
