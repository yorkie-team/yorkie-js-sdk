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

// The layer sits above nearly any host UI but a step under the 32-bit
// maximum that browser extensions reach for, like the presence overlay.
export const layerZIndex = 2147483000;
export const layerZIndexProperty = '--yorkie-overlay-z-index';

// While `area` matches nothing (or its element left the page), lookups run
// at most this often (ms).
const areaRetry = 250;
const noRect = { left: 0, top: 0, width: 0, height: 0 };

export type AreaLayerOptions = {
  // The custom tag of the host element, unknown to the page's CSS.
  tag: string;
  styles: string;
  // Finds the element positions are relative to, or undefined while it is
  // not on the page.
  area: () => Element | undefined;
  // The widget's element, whose `--yorkie-overlay-z-index` stacks the layer.
  strip?: Element;
  // Something moved: the layer is placed on the next frame.
  onQueue: () => void;
  // The area was found, lost or replaced.
  onAreaChange?: () => void;
};

/**
 * `AreaLayer` is a host element appended to `document.body`, with its own
 * shadow root, kept over the `area` element's document rect. Its children
 * placed in area pixels scroll with the page for free. The host takes no
 * pointer events; children opt in. It follows the area the way the
 * presence overlay does: looked up again when it leaves the page or was
 * never found, observed for size, and re-placed on resizes and scrolls.
 */
export class AreaLayer {
  readonly host: HTMLElement;
  readonly shadow: ShadowRoot;
  area?: Element;
  width = 0;
  height = 0;

  private readonly options: AreaLayerOptions;
  private areaCheckedAt = -Infinity;
  private left = 0;
  private top = 0;
  private zIndex = '';
  private resize?: ResizeObserver;

  constructor(options: AreaLayerOptions) {
    this.options = options;
    this.host = document.createElement(options.tag);
    this.host.style.cssText = [
      'position:absolute!important',
      'left:0',
      'top:0',
      'width:0',
      'height:0',
      'margin:0!important',
      'padding:0!important',
      'border:0!important',
      'pointer-events:none!important',
      'display:block!important',
    ].join(';');
    this.shadow = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = options.styles;
    this.shadow.append(style);
    document.body.append(this.host);
    this.resize =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => options.onQueue())
        : undefined;
    this.area = this.find();
    this.areaCheckedAt = performance.now();
    this.observe();
  }

  /**
   * `currentArea` returns the area element, or undefined while there is
   * none. It looks the selector up again when the element it had left the
   * page or there was none, at most every 250 ms unless `force`d. There is
   * no fallback to the body: visitors whose positions were relative to
   * different elements would misplace each other's notes.
   */
  currentArea(force = false): Element | undefined {
    const area = this.area;
    if (area?.isConnected && !force) return area;
    const now = performance.now();
    if (!force && now - this.areaCheckedAt < areaRetry) return undefined;
    this.areaCheckedAt = now;
    const next = this.find();
    if (next !== area) {
      this.area = next;
      this.observe();
      this.options.onAreaChange?.();
      this.options.onQueue();
    }
    return next;
  }

  /**
   * `rect` is the area's client rect, empty while there is no area.
   */
  rect(): { left: number; top: number; width: number; height: number } {
    return this.area?.isConnected
      ? this.area.getBoundingClientRect()
      : { ...noRect };
  }

  /**
   * `place` puts the host over the area's document rect and reports
   * whether its size changed. It sets the size, then corrects the offset
   * by how far the host landed from the area, which holds whatever the
   * containing block is (a positioned or margined body, a scrolled page).
   */
  place(): boolean {
    this.stack();
    const area = this.currentArea(!this.area?.isConnected);
    const rect = area?.getBoundingClientRect() ?? noRect;
    const resized = rect.width !== this.width || rect.height !== this.height;
    this.width = rect.width;
    this.height = rect.height;
    this.host.style.width = `${rect.width}px`;
    this.host.style.height = `${rect.height}px`;
    const at = this.host.getBoundingClientRect();
    this.left += rect.left - at.left;
    this.top += rect.top - at.top;
    this.host.style.left = `${this.left}px`;
    this.host.style.top = `${this.top}px`;
    return resized;
  }

  /**
   * `destroy` removes the host.
   */
  destroy(): void {
    this.resize?.disconnect();
    this.host.remove();
  }

  private find(): Element | undefined {
    const found = this.options.area();
    return found?.isConnected ? found : undefined;
  }

  private observe(): void {
    this.resize?.disconnect();
    if (this.area) this.resize?.observe(this.area);
    // The area moves when content above it grows, and a page that renders
    // or replaces the area usually changes the body's size.
    if (this.area !== document.body) this.resize?.observe(document.body);
  }

  /**
   * `stack` applies the page's `--yorkie-overlay-z-index` from the widget
   * element, or the default, read at each placement.
   */
  private stack(): void {
    const raw = this.options.strip
      ? getComputedStyle(this.options.strip)
          .getPropertyValue(layerZIndexProperty)
          .trim()
      : '';
    const z = /^-?\d+$/.test(raw) ? raw : String(layerZIndex);
    if (z === this.zIndex) return;
    this.zIndex = z;
    this.host.style.setProperty('z-index', z, 'important');
  }
}
