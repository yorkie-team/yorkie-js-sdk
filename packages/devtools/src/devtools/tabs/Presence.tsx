/*
 * Copyright 2024 The Yorkie Authors. All rights reserved.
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

import { useEffect, useState } from 'react';
import { PresenceTree } from '../components/Tree';
import type { PresenceJsonNode } from '../components/Tree';
import { JSONDetail } from '../components/Detail';
import { useSelectedPresence } from '../contexts/SelectedPresence';
import { useYorkieDoc } from '../contexts/YorkieSource';
import { CloseIcon } from '../icons';
import { stringifyValue } from '../stringify';

/**
 * `readSelectedPresence` looks the selected presence entry up again in the
 * document, so the detail view follows the latest value.
 *
 * NOTE(hackerwins): The owner and the key come from their own fields, not from
 * splitting `id`: a presence key may contain `-`.
 *
 * @returns The current value of the entry, or `undefined` when its client is
 * gone.
 */
export function readSelectedPresence(
  doc: {
    getPresence(clientID: string): Record<string, unknown> | undefined;
  },
  selected: PresenceJsonNode,
): { value: PresenceJsonNode['value'] } | undefined {
  const presence = doc.getPresence(selected.clientID);
  if (!presence) return undefined;
  return { value: presence[selected.key] as PresenceJsonNode['value'] };
}

/**
 * Displays the Presence tab, listing self and others, and shows details
 * of the currently selected presence entry.
 *
 * @returns A React element rendering the presence list and selected details.
 */
export function Presence() {
  const [doc] = useYorkieDoc();
  const [selectedPresence, setSelectedPresence] = useSelectedPresence();
  const [presences, setPresences] = useState([]);
  useEffect(() => {
    if (!doc) {
      // NOTE(hackerwins): While switching documents the replayed document is
      // null for one round trip. Clearing here keeps the previous document's
      // presences from being rendered under the newly selected key.
      setPresences([]);
      setSelectedPresence(null);
      return;
    }
    // TODO(chacha912): Enhance to prevent updates when there are no changes in the presences.
    const presences = [doc.getSelfForTest(), ...doc.getOthersForTest()];
    setPresences(presences);

    // NOTE(chacha912): When the presence changes, also update the currently selected presence.
    if (!selectedPresence) return;
    const next = readSelectedPresence(doc, selectedPresence);
    if (!next) {
      setSelectedPresence(null);
      return;
    }
    setSelectedPresence((prev) => ({ ...prev, value: next.value }));
  }, [doc]);

  return (
    <div className="yorkie-presence content-wrap">
      <div className="title">Presence</div>
      <div className="content">
        <PresenceTree presences={presences} />
        {selectedPresence && (
          <div className="selected-content">
            <div className="selected-title">
              {selectedPresence.key}
              <button
                className="selected-close-btn"
                onClick={() => {
                  setSelectedPresence(null);
                }}
              >
                <CloseIcon />
              </button>
            </div>
            <JSONDetail json={stringifyValue(selectedPresence.value, 2)} />
          </div>
        )}
      </div>
    </div>
  );
}
