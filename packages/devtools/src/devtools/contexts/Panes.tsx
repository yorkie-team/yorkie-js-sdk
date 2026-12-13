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

import { createContext, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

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
};

const PanesContext = createContext<Panes | undefined>(undefined);

/**
 * `PanesProvider` holds the open state of the History and Notifications panes.
 */
export function PanesProvider({ children }: { children: ReactNode }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const value = useMemo(
    () => ({
      historyOpen,
      setHistoryOpen,
      notificationsOpen,
      setNotificationsOpen,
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
