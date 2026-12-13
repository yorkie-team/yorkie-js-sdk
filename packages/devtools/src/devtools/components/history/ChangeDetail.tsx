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

import { useMemo, useState } from 'react';
import { JSONView } from '../JsonView';
import { ChevronDownIcon, ChevronRightIcon } from '../../icons';
import {
  operationPath,
  toEventDetail,
  type ChangeSummary,
  type DocEventSummary,
} from '../../timeline';
import { eventLine, valuePreview } from './changes';

/**
 * `EventSummary` shows one event of the selected change.
 */
function EventSummary({ event }: { event: DocEventSummary }) {
  const isChange = event.operations !== undefined;
  // NOTE(hackerwins): A presence event's value repeats the client ID that
  // the summary line already shows, so only the presence itself is previewed.
  const value = event.value as { presence?: unknown } | undefined;
  const shown = value?.presence !== undefined ? value.presence : event.value;
  const preview = (max: number) =>
    valuePreview({ type: '', path: '', value: shown }, max);
  return (
    <section className="history-event">
      <p className="history-event-line">{eventLine(event).join(' · ')}</p>
      {event.error && <p className="history-event-error">{event.error}</p>}
      {isChange && event.operations.length > 0 && (
        <table className="history-ops">
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col">Path</th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            {event.operations.map((op, i) => (
              <tr key={i}>
                <td>{op.type}</td>
                <td className="mono">{operationPath(op)}</td>
                <td
                  className="mono history-ops-value"
                  title={valuePreview(op, 2000)}
                >
                  {valuePreview(op)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!isChange && shown !== undefined && (
        <p className="history-event-value mono" title={preview(2000)}>
          {preview(160)}
        </p>
      )}
    </section>
  );
}

/**
 * `ChangeDetail` shows the selected change in words: a line per event, its
 * operations and the paths it touched, with the raw event JSON behind a
 * disclosure.
 *
 * @param props.info - The selected change, read once for every pane.
 */
export function ChangeDetail({ info }: { info: ChangeSummary | undefined }) {
  const [rawOpen, setRawOpen] = useState(false);
  const raw = useMemo(
    () => (rawOpen && info ? toEventDetail(info) : []),
    [rawOpen, info],
  );
  if (!info) {
    return <p className="history-detail-empty muted">No changes yet.</p>;
  }
  return (
    <div className="history-detail-content">
      {info.events.map((event, i) => (
        <EventSummary key={i} event={event} />
      ))}
      {info.touchedPaths.length > 0 && (
        <p className="history-touched">
          <span className="muted">Touched paths </span>
          <span className="mono">{info.touchedPaths.join(', ')}</span>
        </p>
      )}
      <details
        className="history-raw"
        open={rawOpen}
        onToggle={(e) => setRawOpen(e.currentTarget.open)}
      >
        <summary>
          {rawOpen ? (
            <ChevronDownIcon aria-hidden="true" />
          ) : (
            <ChevronRightIcon aria-hidden="true" />
          )}
          Raw event
        </summary>
        {/* NOTE(hackerwins): The JSON tree is the costliest part of the pane,
            so it renders only while the disclosure is open. */}
        {rawOpen && <JSONView src={raw} />}
      </details>
    </div>
  );
}
