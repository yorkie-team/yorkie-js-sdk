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

import { describe, it, expect } from 'vitest';
import { presenceChildAccessor } from '../src/devtools/components/Tree';
import type { UserNode } from '../src/devtools/components/Tree';

describe('presenceChildAccessor', () => {
  const user: UserNode = {
    id: '6729a1b2c3d4e5f60718293a',
    type: 'USER',
    clientID: '6729a1b2c3d4e5f60718293a',
    presence: { 'cursor-color': '#f27b2f', name: 'yorkie' },
  };

  it('keeps a presence key that contains a dash', () => {
    const nodes = presenceChildAccessor(user);
    const node = nodes.find((n) => n.key === 'cursor-color');
    expect(node).toBeDefined();
    expect(node.clientID).toBe(user.clientID);
    // NOTE(hackerwins): The panel looks the value up again from these two
    // fields when the presence changes, so they must round-trip.
    expect(user.presence[node.key]).toBe('#f27b2f');
  });

  it('gives each key of a client its own id', () => {
    const ids = presenceChildAccessor(user).map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has no children for a presence value', () => {
    const [child] = presenceChildAccessor(user);
    expect(presenceChildAccessor(child)).toBeNull();
  });
});
