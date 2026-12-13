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
import {
  MaxRecordingBytes,
  MaxReplayBatches,
  RecordingError,
  RecordingFormat,
  createRecording,
  importBannerText,
  parseRecording,
  recordingFileName,
  serializeRecording,
} from '../src/devtools/recording';

const events = [
  [
    {
      type: 'local-change',
      source: 'local',
      value: {
        big: 9007199254740993n,
        negative: -12n,
        nested: [{ n: 1n }],
        // Values a user can store that look like the encoding.
        lookalike: { '$yorkie.bigint': '5' },
        literal: { '$yorkie.literal': { a: 1 } },
        suffix: '12n',
      },
    },
  ],
] as any;
const notifications = [
  { event: { type: 'connection-changed', value: 'connected' }, timestamp: 1 },
] as any;

const make = () =>
  createRecording(
    {
      docKey: 'room/1',
      events,
      notifications,
      checkpoint: { clientSeq: 3, serverSeq: '12' },
      sdkVersion: '0.7.32',
    },
    { devtoolsVersion: '0.7.32', now: new Date('2026-12-13T01:02:03.000Z') },
  );

const withField = (patch: Record<string, unknown>) =>
  serializeRecording({ ...make(), ...patch } as any);

describe('recording format', () => {
  it('writes the header', () => {
    const recording = make();
    expect(recording.format).toBe(RecordingFormat);
    expect(recording.version).toBe(1);
    expect(recording.exportedAt).toBe('2026-12-13T01:02:03.000Z');
    expect(recording.devtoolsVersion).toBe('0.7.32');
  });

  it('round-trips bigints and lookalike values exactly', () => {
    const text = serializeRecording(make());
    expect(() => JSON.parse(text)).not.toThrow();
    const parsed = parseRecording(text);
    expect(parsed).toEqual(make());
    const value = parsed.events[0][0].value as any;
    expect(value.big).toBe(9007199254740993n);
    expect(value.negative).toBe(-12n);
    expect(value.nested[0].n).toBe(1n);
    expect(value.lookalike).toEqual({ '$yorkie.bigint': '5' });
    expect(value.literal).toEqual({ '$yorkie.literal': { a: 1 } });
    expect(value.suffix).toBe('12n');
  });
});

describe('parseRecording', () => {
  const rejects = (text: string, message: RegExp) => {
    expect(() => parseRecording(text)).toThrow(RecordingError);
    expect(() => parseRecording(text)).toThrow(message);
  };

  it('rejects files that are not recordings', () => {
    rejects('not json', /not valid JSON/);
    rejects('[]', /not a Yorkie Devtools recording/);
    rejects('null', /not a Yorkie Devtools recording/);
    rejects(JSON.stringify({ format: 'har', version: 1 }), /not a Yorkie/);
  });

  it('rejects a newer format version with a way out', () => {
    rejects(withField({ version: 2 }), /version 2.*Update Yorkie Devtools/);
    rejects(withField({ version: 'one' }), /no valid format version/);
  });

  it('rejects malformed fields with the same guards as the port', () => {
    rejects(withField({ docKey: '' }), /does not name its document/);
    rejects(withField({ exportedAt: 'yesterday' }), /export time/);
    rejects(withField({ events: {} }), /no list of changes/);
    rejects(
      withField({ events: [[{ type: 'a' }], []] }),
      /Change 2 .*malformed/,
    );
    rejects(withField({ events: [[null]] }), /Change 1 .*malformed/);
    rejects(
      withField({ notifications: [{ event: 1 }] }),
      /Event 1 .*malformed/,
    );
    rejects(
      withField({ checkpoint: { clientSeq: -1, serverSeq: '1' } }),
      /checkpoint/,
    );
    rejects(
      withField({ checkpoint: { clientSeq: 1, serverSeq: 'x' } }),
      /checkpoint/,
    );
    rejects(
      JSON.stringify({
        ...JSON.parse(serializeRecording(make())),
        events: [[{ type: 'x', value: { '$yorkie.bigint': '1e3' } }]],
      }),
      /malformed number/,
    );
  });

  it('refuses more changes than the replay opens instead of cutting them', () => {
    const batch = [{ type: 'local-change', source: 'local', value: {} }];
    const at = (n: number) =>
      withField({ events: Array.from({ length: n }, () => batch) });
    expect(parseRecording(at(MaxReplayBatches)).events).toHaveLength(
      MaxReplayBatches,
    );
    rejects(
      at(MaxReplayBatches + 1),
      /^This recording has 1,001 changes; Devtools opens up to 1,000\.$/,
    );
  });

  it('keeps a __proto__ key as an own key both ways', () => {
    const value = JSON.parse('{"__proto__":{"a":1},"b":2}');
    const text = withField({
      events: [[{ type: 'local-change', source: 'local', value }]],
    });
    expect(JSON.parse(text).events[0][0].value).toEqual(
      JSON.parse('{"__proto__":{"a":1},"b":2}'),
    );
    const read = parseRecording(text).events[0][0].value as any;
    expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
    expect(Object.keys(read)).toEqual(['__proto__', 'b']);
    expect(Object.getOwnPropertyDescriptor(read, '__proto__')?.value).toEqual({
      a: 1,
    });
    expect(read.b).toBe(2);
  });

  it('gives an imported event no inherited fields', () => {
    const text = JSON.stringify({
      ...JSON.parse(serializeRecording(make())),
      events: [JSON.parse('[{"__proto__":{"type":"local-change"},"x":1}]')],
    });
    expect(text).toContain('"__proto__":{"type":"local-change"}');
    rejects(text, /Change 1 .*malformed/);
  });

  it('rejects a literal tag that Export would not write', () => {
    const withValue = (value: unknown) =>
      JSON.stringify({
        ...JSON.parse(serializeRecording(make())),
        events: [[{ type: 'x', value }]],
      });
    rejects(withValue({ '$yorkie.literal': [1, 2] }), /malformed value/);
    rejects(withValue({ '$yorkie.literal': 'a' }), /malformed value/);
    rejects(withValue({ '$yorkie.literal': null }), /malformed value/);
  });

  it('refuses to export a document nested past the stack', () => {
    let value: unknown = {};
    for (let i = 0; i < 200_000; i++) value = { a: value };
    expect(() =>
      withField({ events: [[{ type: 'x', source: 'local', value }]] }),
    ).toThrow(
      new RecordingError('This document is nested too deeply to export.'),
    );
  });

  it('rejects files past the size cap and deep nesting', () => {
    rejects(' '.repeat(MaxRecordingBytes + 1), /larger than 20 MB/);
    const deep = '['.repeat(200_000) + ']'.repeat(200_000);
    const text = serializeRecording(make()).replace(
      '"notifications":',
      `"deep":${deep},"notifications":`,
    );
    rejects(text, /nested too deeply|not valid JSON/);
  });
});

describe('recordingFileName', () => {
  const date = new Date(2026, 11, 13, 9, 5, 7);

  it('names the file after the key and local time', () => {
    expect(recordingFileName('my-doc', date)).toBe(
      'yorkie-my-doc-20261213-090507.json',
    );
  });

  it('replaces characters a file system may refuse', () => {
    expect(recordingFileName('team/room: 1?', date)).toBe(
      'yorkie-team-room-1-20261213-090507.json',
    );
    expect(recordingFileName('../..', date)).toBe(
      'yorkie-document-20261213-090507.json',
    );
    expect(recordingFileName('a'.repeat(200), date)).toHaveLength(
      'yorkie-'.length + 64 + '-20261213-090507.json'.length,
    );
  });
});

describe('importBannerText', () => {
  it('names the file, the time and the SDK', () => {
    expect(
      importBannerText(
        {
          fileName: 'a.json',
          exportedAt: '2026-12-13T01:02:03Z',
          sdkVersion: 'v0.7.32',
        },
        () => 'Dec 13',
      ),
    ).toBe(
      "Viewing an imported recording: a.json, exported Dec 13 from @yorkie-js/sdk v0.7.32. The page's live document is paused here.",
    );
    expect(
      importBannerText(
        { fileName: 'a.json', exportedAt: '2026-12-13T01:02:03Z' },
        () => 'Dec 13',
      ),
    ).toBe(
      "Viewing an imported recording: a.json, exported Dec 13. The page's live document is paused here.",
    );
  });
});
