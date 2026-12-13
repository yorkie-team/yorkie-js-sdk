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

import { createContext, useContext, useMemo, useRef, useState } from 'react';
import type { MutableRefObject, ReactNode } from 'react';

/**
 * `Panes` is which collapsible panes are open. The shell sizes the History
 * pane from it, and the status bar opens Notifications when it reports a
 * problem, so the state lives above the panes rather than inside each one.
 */
export type Panes = {
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  notificationsOpen: boolean;
  setNotificationsOpen: (open: boolean) => void;
  /** The History height the user last chose, or `undefined` for 45%. */
  historyHeight: MutableRefObject<number | undefined>;
  /** Keys of the errors that already opened Notifications once. */
  seenErrors: MutableRefObject<Set<string>>;
};

const PanesContext = createContext<Panes | undefined>(undefined);

/**
 * `PanesProvider` holds the open state of the History and Notifications panes.
 *
 * NOTE(hackerwins): The panes remount when the page reloads (the panel shows
 * the empty state in between), but this provider does not. The History
 * height and the errors already seen live here so a reload keeps them. They
 * are refs: a drag writes the height on every move, and no render needs it.
 */
export function PanesProvider({ children }: { children: ReactNode }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const historyHeight = useRef<number | undefined>(undefined);
  const seenErrors = useRef(new Set<string>());
  const value = useMemo(
    () => ({
      historyOpen,
      setHistoryOpen,
      notificationsOpen,
      setNotificationsOpen,
      historyHeight,
      seenErrors,
    }),
    [historyOpen, notificationsOpen],
  );
  return (
    <PanesContext.Provider value={value}>{children}</PanesContext.Provider>
  );
}

/**
 * `usePanes` returns the open state of the collapsible panes.
 */
export function usePanes(): Panes {
  const value = useContext(PanesContext);
  if (!value) {
    throw new Error('usePanes should be used within PanesProvider');
  }
  return value;
}
