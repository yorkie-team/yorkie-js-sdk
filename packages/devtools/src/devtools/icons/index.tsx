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

import type { ComponentProps } from 'react';

/**
 * Render an SVG icon for an object node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the object icon.
 */
export function ObjectIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34315 0 0 1.34315 0 3V13C0 14.6569 1.34315 16 3 16H13C14.6569 16 16 14.6569 16 13V3C16 1.34315 14.6569 0 13 0H3ZM5.29785 12.6107C5.56866 12.7869 5.86633 12.9181 6.17929 12.9993C6.17929 12.9993 6.5 12.0961 6.5 12.0994C6.37438 12.0541 6.26176 11.9789 6.1719 11.8803C6.08419 11.7815 6.01456 11.6681 5.96616 11.5453C5.91241 11.4088 5.87626 11.266 5.85858 11.1205C5.83772 10.956 5.82739 10.7904 5.82766 10.6246V9.58604C5.83242 9.26496 5.75465 8.94802 5.60175 8.66537C5.43752 8.37289 5.18414 8.14008 4.87831 8.00067C5.18289 7.86229 5.43601 7.63183 5.60175 7.342C5.75475 7.05698 5.83249 6.73785 5.82766 6.41463V5.37604C5.82739 5.21027 5.83772 5.04465 5.85858 4.88019C5.87581 4.73454 5.91197 4.59173 5.96616 4.45537C6.01526 4.33292 6.08482 4.21964 6.1719 4.12034C6.26169 4.02156 6.37431 3.94612 6.5 3.90056L6.17727 3C5.86444 3.08157 5.56682 3.2128 5.29583 3.38864C5.07399 3.53297 4.88109 3.71726 4.72703 3.93206C4.58372 4.13649 4.47935 4.36544 4.41909 4.60748C4.35976 4.85844 4.33042 5.11552 4.33169 5.37336V6.41195C4.34441 6.67272 4.27379 6.9308 4.12999 7.14902C4.05545 7.24218 3.95887 7.31544 3.84891 7.36222C3.73896 7.409 3.61906 7.42784 3.5 7.41705V8.57759C3.62864 8.57352 3.75664 8.59729 3.87517 8.64728C3.97697 8.6926 4.06541 8.76319 4.132 8.85232C4.20419 8.94419 4.25516 9.05081 4.28126 9.16457C4.31705 9.29965 4.33424 9.43896 4.33236 9.57867V10.6173C4.33109 10.8751 4.36043 11.1322 4.41977 11.3831C4.47965 11.6253 4.58406 11.8543 4.7277 12.0586C4.88169 12.2763 5.07504 12.4635 5.29785 12.6107ZM9.82803 11.8695C9.73776 11.9677 9.62531 12.043 9.5 12.0892V12.0946L9.82265 13C10.1354 12.9185 10.433 12.7873 10.7039 12.6116C10.9271 12.465 11.1205 12.2778 11.2739 12.0597C11.417 11.856 11.5197 11.6268 11.5764 11.3847C11.6393 11.1344 11.6705 10.8772 11.6692 10.6192V9.58117C11.6561 9.32481 11.7243 9.07085 11.8641 8.85521C11.9385 8.75987 12.0356 8.68465 12.1467 8.63644C12.2578 8.58824 12.3793 8.56859 12.5 8.57929V7.42004C12.37 7.42318 12.2408 7.399 12.1209 7.34905C12.0205 7.30328 11.9325 7.23442 11.8641 7.14814C11.7954 7.05224 11.7449 6.94467 11.7149 6.8307C11.683 6.69326 11.6677 6.55252 11.6692 6.41147V5.37343C11.6705 5.11541 11.6393 4.85824 11.5764 4.60796C11.52 4.36567 11.4173 4.13648 11.2739 3.9329C11.1207 3.7163 10.9272 3.53101 10.7039 3.38709C10.4331 3.21148 10.1355 3.08076 9.82265 3L9.5 3.89606C9.62566 3.94159 9.73826 4.017 9.82803 4.11572C9.91572 4.2145 9.98534 4.32784 10.0337 4.45058C10.0875 4.587 10.1236 4.72967 10.1413 4.87517C10.1621 5.03954 10.1725 5.20507 10.1722 5.37075V6.40879C10.1676 6.73137 10.2453 7.04984 10.3981 7.33432C10.5649 7.62501 10.8201 7.8555 11.1267 7.99263C10.8201 8.12977 10.5649 8.36025 10.3981 8.65095C10.2453 8.93542 10.1676 9.25389 10.1722 9.57648V10.6145C10.1725 10.7802 10.1621 10.9457 10.1413 11.1101C10.124 11.2557 10.0879 11.3984 10.0337 11.5347C9.98505 11.6573 9.91546 11.7706 9.82803 11.8695Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Render an SVG icon for an array node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the array icon.
 */
export function ArrayIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34315 0 0 1.34315 0 3V13C0 14.6569 1.34315 16 3 16H13C14.6569 16 16 14.6569 16 13V3C16 1.34315 14.6569 0 13 0H3ZM4.5 3.3C4.1134 3.3 3.8 3.6134 3.8 4V12C3.8 12.3866 4.1134 12.7 4.5 12.7H6C6.3866 12.7 6.7 12.3866 6.7 12C6.7 11.6134 6.3866 11.3 6 11.3H5.2V4.7H6C6.3866 4.7 6.7 4.3866 6.7 4C6.7 3.6134 6.3866 3.3 6 3.3H4.5ZM10 3.3C9.6134 3.3 9.3 3.6134 9.3 4C9.3 4.3866 9.6134 4.7 10 4.7H10.8L10.8 11.3H10C9.6134 11.3 9.3 11.6134 9.3 12C9.3 12.3866 9.6134 12.7 10 12.7H11.5C11.8866 12.7 12.2 12.3866 12.2 12L12.2 4C12.2 3.81435 12.1263 3.6363 11.995 3.50503C11.8637 3.37375 11.6857 3.3 11.5 3.3H10Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Render an SVG icon for a primitive node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the primitive icon.
 */
export function PrimitiveIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34315 0 0 1.34315 0 3V13C0 14.6569 1.34315 16 3 16H13C14.6569 16 16 14.6569 16 13V3C16 1.34315 14.6569 0 13 0H3ZM5.16692 3.42882C5.30262 3.41105 5.48271 3.38963 5.69572 3.36941C5.78773 3.32493 5.89095 3.3 6 3.3C6.07009 3.3 6.13777 3.3103 6.20161 3.32947C6.73898 3.29565 7.39491 3.28215 8.05813 3.33742C8.84649 3.40311 9.71929 3.57128 10.4152 3.97723C11.1523 4.40722 11.7 5.11753 11.7 6.16C11.7 7.13856 11.278 7.86528 10.656 8.36285C10.063 8.83728 9.31374 9.08611 8.63728 9.2214C7.95138 9.35858 7.27672 9.39125 6.78125 9.39125L6.7 9.39095V12C6.7 12.3866 6.3866 12.7 6 12.7C5.6134 12.7 5.3 12.3866 5.3 12V8.66941V8.65226V4.82345C5.24574 4.8308 5.20235 4.83709 5.17122 4.84176L5.12686 4.84859L5.11676 4.85021L5.11482 4.85052C4.73358 4.91392 4.37307 4.65634 4.30952 4.27508C4.24597 3.89374 4.50451 3.53293 4.88585 3.46937C4.88564 3.46941 4.88492 3.46953 5 4.16L4.88585 3.46937L4.88734 3.46913L4.89194 3.46838L4.90756 3.46587L4.96354 3.45725C5.01149 3.45006 5.08026 3.44017 5.16692 3.42882ZM6.7 4.70694V7.99091C6.72646 7.99113 6.75356 7.99125 6.78125 7.99125C7.22328 7.99125 7.79862 7.96141 8.36272 7.84859C8.93626 7.73388 9.437 7.54521 9.78146 7.26964C10.097 7.01721 10.3 6.68144 10.3 6.16C10.3 5.70246 10.0977 5.41277 9.70979 5.18652C9.28071 4.93622 8.65351 4.79188 7.94187 4.73258C7.5186 4.69731 7.09139 4.69401 6.7 4.70694Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Render an SVG icon for a text node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the text icon.
 */
export function TextIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34315 0 0 1.34315 0 3V13C0 14.6569 1.34315 16 3 16H13C14.6569 16 16 14.6569 16 13V3C16 1.34315 14.6569 0 13 0H3ZM4 3.3C3.6134 3.3 3.3 3.6134 3.3 4V6C3.3 6.3866 3.6134 6.7 4 6.7C4.3866 6.7 4.7 6.3866 4.7 6V4.7H7.3V12C7.3 12.3866 7.6134 12.7 8 12.7C8.3866 12.7 8.7 12.3866 8.7 12V4.7H11.3V6C11.3 6.3866 11.6134 6.7 12 6.7C12.3866 6.7 12.7 6.3866 12.7 6V4C12.7 3.6134 12.3866 3.3 12 3.3H4Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Render an SVG icon for a tree node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the tree icon.
 */
export function TreeIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34315 0 0 1.34315 0 3V13C0 14.6569 1.34315 16 3 16H13C14.6569 16 16 14.6569 16 13V3C16 1.34315 14.6569 0 13 0H3ZM7.1998 5.49999C7.1998 5.05816 7.55798 4.69999 7.9998 4.69999C8.44163 4.69999 8.7998 5.05816 8.7998 5.49999C8.7998 5.94182 8.44163 6.29999 7.9998 6.29999C7.55798 6.29999 7.1998 5.94182 7.1998 5.49999ZM7.9998 3.29999C6.78478 3.29999 5.7998 4.28496 5.7998 5.49999C5.7998 5.98248 5.95512 6.42869 6.21849 6.79135L4.7008 8.30905C4.6346 8.30305 4.56756 8.29999 4.4998 8.29999C3.28478 8.29999 2.2998 9.28496 2.2998 10.5C2.2998 11.715 3.28478 12.7 4.4998 12.7C5.71483 12.7 6.6998 11.715 6.6998 10.5C6.6998 9.88992 6.45148 9.33785 6.05041 8.93933L7.37866 7.61108C7.57564 7.66894 7.7841 7.69999 7.9998 7.69999C8.21551 7.69999 8.42397 7.66894 8.62095 7.61108L9.9492 8.93933C9.54812 9.33785 9.2998 9.88992 9.2998 10.5C9.2998 11.715 10.2848 12.7 11.4998 12.7C12.7148 12.7 13.6998 11.715 13.6998 10.5C13.6998 9.28496 12.7148 8.29999 11.4998 8.29999C11.432 8.29999 11.365 8.30305 11.2988 8.30905L9.78112 6.79135C10.0445 6.42869 10.1998 5.98248 10.1998 5.49999C10.1998 4.28496 9.21483 3.29999 7.9998 3.29999ZM3.6998 10.5C3.6998 10.0582 4.05798 9.69999 4.4998 9.69999C4.94163 9.69999 5.2998 10.0582 5.2998 10.5C5.2998 10.9418 4.94163 11.3 4.4998 11.3C4.05798 11.3 3.6998 10.9418 3.6998 10.5ZM10.6998 10.5C10.6998 10.0582 11.058 9.69999 11.4998 9.69999C11.9416 9.69999 12.2998 10.0582 12.2998 10.5C12.2998 10.9418 11.9416 11.3 11.4998 11.3C11.058 11.3 10.6998 10.9418 10.6998 10.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Render an SVG icon for a counter node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the counter icon.
 */
export function CounterIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34315 0 0 1.34315 0 3V13C0 14.6569 1.34315 16 3 16H13C14.6569 16 16 14.6569 16 13V3C16 1.34315 14.6569 0 13 0H3ZM11.7 6C11.7 5.6134 11.3866 5.3 11 5.3C10.6134 5.3 10.3 5.6134 10.3 6V7.3H9C8.6134 7.3 8.3 7.6134 8.3 8C8.3 8.3866 8.6134 8.7 9 8.7H10.3V10C10.3 10.3866 10.6134 10.7 11 10.7C11.3866 10.7 11.7 10.3866 11.7 10V8.7H13C13.3866 8.7 13.7 8.3866 13.7 8C13.7 7.6134 13.3866 7.3 13 7.3H11.7V6ZM3 7.3C2.6134 7.3 2.3 7.6134 2.3 8C2.3 8.3866 2.6134 8.7 3 8.7H7C7.3866 8.7 7.7 8.3866 7.7 8C7.7 7.6134 7.3866 7.3 7 7.3H3Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Render an SVG icon for a user node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the user icon.
 */
export function UserIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34315 0 0 1.34315 0 3V13C0 14.6569 1.34315 16 3 16H13C14.6569 16 16 14.6569 16 13V3C16 1.34315 14.6569 0 13 0H3ZM6.69999 5.99999C6.69999 5.28202 7.28202 4.69999 7.99999 4.69999C8.71796 4.69999 9.29999 5.28202 9.29999 5.99999C9.29999 6.71796 8.71796 7.29999 7.99999 7.29999C7.28202 7.29999 6.69999 6.71796 6.69999 5.99999ZM7.99999 3.29999C6.50882 3.29999 5.29999 4.50882 5.29999 5.99999C5.29999 7.49116 6.50882 8.69999 7.99999 8.69999C9.49116 8.69999 10.7 7.49116 10.7 5.99999C10.7 4.50882 9.49116 3.29999 7.99999 3.29999ZM3.78862 13.1673C4.15553 13.2835 4.54708 13.0817 4.66574 12.7163L4.66843 12.7086C4.67185 12.6991 4.67839 12.6815 4.6884 12.657C4.70847 12.6078 4.74219 12.5314 4.79222 12.4369C4.89275 12.247 5.05582 11.9902 5.30106 11.7334C5.77806 11.2339 6.59568 10.7 7.98298 10.7C9.37055 10.7 10.1934 11.2342 10.6754 11.7353C10.923 11.9927 11.0882 12.25 11.1903 12.4403C11.2411 12.535 11.2754 12.6115 11.2959 12.6608C11.3061 12.6855 11.3128 12.7031 11.3163 12.7127L11.3191 12.7204C11.44 13.0852 11.8329 13.2845 12.1991 13.166C12.5669 13.0469 12.7685 12.6522 12.6494 12.2844L11.9849 12.4995C12.6494 12.2844 12.6493 12.284 12.6492 12.2836L12.6489 12.2828L12.6483 12.2809L12.6468 12.2765L12.6429 12.2649C12.6398 12.256 12.6358 12.2447 12.6309 12.2311C12.621 12.2041 12.6072 12.168 12.589 12.1243C12.5528 12.0369 12.4989 11.9181 12.424 11.7784C12.2746 11.5 12.038 11.1323 11.6844 10.7647C10.9639 10.0158 9.78653 9.29999 7.98299 9.29999C6.17917 9.29998 5.00529 10.016 4.28858 10.7665C3.93696 11.1347 3.70261 11.5029 3.55495 11.7818C3.48088 11.9217 3.4278 12.0407 3.3921 12.1282C3.37423 12.172 3.36064 12.2081 3.3509 12.2352C3.34602 12.2488 3.3421 12.2601 3.33908 12.2691L3.33522 12.2807L3.33379 12.2851L3.33319 12.287L3.33292 12.2878C3.33279 12.2882 3.33267 12.2886 3.99964 12.4999L3.33267 12.2886C3.21593 12.6572 3.42007 13.0506 3.78862 13.1673Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Render an SVG icon for a close button.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the close icon.
 */
export function CloseIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      width="16"
      height="16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12.03 5.03a.75.75 0 0 0-1.06-1.06L8 6.94 5.03 3.97a.75.75 0 0 0-1.06 1.06L6.94 8l-2.97 2.97a.75.75 0 1 0 1.06 1.06L8 9.06l2.97 2.97a.75.75 0 1 0 1.06-1.06L9.06 8l2.97-2.97Z"
        fill="currentColor"
      ></path>
    </svg>
  );
}

/**
 * Render an SVG icon for a code node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the code icon.
 */
export function CodeIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      width="16"
      height="16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M5.80476 3.52851C6.06511 3.78886 6.06511 4.21097 5.80476 4.47132L2.27616 7.99992L5.80476 11.5285C6.06511 11.7889 6.06511 12.211 5.80476 12.4713C5.54441 12.7317 5.1223 12.7317 4.86195 12.4713L0.861949 8.47132C0.6016 8.21097 0.6016 7.78886 0.861949 7.52851L4.86195 3.52851C5.1223 3.26816 5.54441 3.26816 5.80476 3.52851ZM10.1953 3.52851C10.4556 3.26816 10.8777 3.26816 11.1381 3.52851L15.1381 7.52851C15.3984 7.78886 15.3984 8.21097 15.1381 8.47132L11.1381 12.4713C10.8777 12.7317 10.4556 12.7317 10.1953 12.4713C9.93493 12.211 9.93493 11.7889 10.1953 11.5285L13.7239 7.99992L10.1953 4.47132C9.93493 4.21097 9.93493 3.78886 10.1953 3.52851Z"
        fill="currentColor"
      ></path>
    </svg>
  );
}

/**
 * Render an SVG icon for a graph node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the graph icon.
 */
export function GraphIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      width="16"
      height="16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M2.00001 1.33325C2.3682 1.33325 2.66668 1.63173 2.66668 1.99992V4.66659L9.41736 4.66659C9.71338 3.51643 10.7574 2.66659 12 2.66659C13.4728 2.66659 14.6667 3.86049 14.6667 5.33325C14.6667 6.80601 13.4728 7.99992 12 7.99992C10.7575 7.99992 9.71338 7.15007 9.41736 5.99992L2.66668 5.99992V8.79992C2.66668 9.37097 2.6672 9.75917 2.69171 10.0592C2.71559 10.3515 2.75888 10.501 2.812 10.6052C2.93983 10.8561 3.14381 11.0601 3.39469 11.1879C3.49896 11.2411 3.64843 11.2843 3.9407 11.3082C4.24076 11.3327 4.62896 11.3333 5.20001 11.3333H9.41736C9.71338 10.1831 10.7575 9.33325 12 9.33325C13.4728 9.33325 14.6667 10.5272 14.6667 11.9999C14.6667 13.4727 13.4728 14.6666 12 14.6666C10.7575 14.6666 9.71338 13.8167 9.41736 12.6666H5.17246C4.63582 12.6666 4.19292 12.6666 3.83213 12.6371C3.4574 12.6065 3.11293 12.5408 2.78937 12.3759C2.2876 12.1203 1.87966 11.7123 1.62399 11.2106C1.45913 10.887 1.39342 10.5425 1.36281 10.1678C1.33333 9.80701 1.33334 9.3641 1.33334 8.82745L1.33334 1.99992C1.33334 1.63173 1.63182 1.33325 2.00001 1.33325ZM12 3.99992C11.2636 3.99992 10.6667 4.59687 10.6667 5.33325C10.6667 6.06963 11.2636 6.66659 12 6.66659C12.7364 6.66659 13.3333 6.06963 13.3333 5.33325C13.3333 4.59687 12.7364 3.99992 12 3.99992ZM12 10.6666C11.2636 10.6666 10.6667 11.2635 10.6667 11.9999C10.6667 12.7363 11.2636 13.3333 12 13.3333C12.7364 13.3333 13.3333 12.7363 13.3333 11.9999C13.3333 11.2635 12.7364 10.6666 12 10.6666Z"
        fill="currentColor"
      ></path>
    </svg>
  );
}

/**
 * Render an SVG icon for a cursor node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the cursor icon.
 */
export function CursorIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      width="16"
      height="16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34277 0 0 1.34314 0 3V13C0 14.6569 1.34277 16 3 16H13C14.6572 16 16 14.6569 16 13V3C16 1.34314 14.6572 0 13 0H3ZM12.6084 7.61841L12.4736 7.67068L9.17773 8.95251C9.11816 8.97571 9.08789 8.9873 9.0625 9.00522C9.04102 9.02109 9.02148 9.04056 9.00488 9.06281C8.9873 9.08792 8.97559 9.11777 8.95215 9.1774L7.6709 12.4735C7.55273 12.778 7.49316 12.9303 7.40918 12.973C7.33691 13.01 7.25098 13.0089 7.17871 12.97C7.09668 12.925 7.04102 12.7713 6.93066 12.4638L4.11523 4.62054C4.02539 4.36896 3.98047 4.24316 4.00879 4.16092C4.0332 4.08942 4.08984 4.03323 4.16113 4.00848C4.24316 3.98001 4.36914 4.02515 4.62012 4.11548L12.4639 6.931C12.7715 7.04138 12.9248 7.09659 12.9697 7.17914C13.0088 7.25067 13.0098 7.33682 12.9727 7.40933C12.9375 7.47974 12.8242 7.53284 12.6084 7.61841Z"
        fill="currentColor"
      ></path>
    </svg>
  );
}

/**
 * Render an SVG icon for a document node.
 *
 * @param props - SVG props for styling and size.
 * @returns A React component that renders the document icon.
 */
export function DocumentIcon(props: ComponentProps<'svg'>) {
  return (
    <svg
      width="16"
      height="16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 0C1.34277 0 0 1.34314 0 3V13C0 14.6569 1.34277 16 3 16H13C14.6572 16 16 14.6569 16 13V3C16 1.34314 14.6572 0 13 0H3ZM8.9375 5.38553L8.93359 5.24557L9.79199 6.12106C9.70996 6.1196 9.6377 6.11728 9.57227 6.11365L9.49414 6.10822C9.3252 6.09415 9.27148 6.07092 9.25098 6.06033C9.14355 6.00436 9.05371 5.9137 8.99609 5.79907C8.9834 5.77362 8.95996 5.71356 8.94531 5.53848L8.9375 5.38553ZM10.249 7.52353H10.2998V9.91495C10.2998 10.2912 10.2988 10.5321 10.2842 10.7149C10.2764 10.8189 10.2646 10.8823 10.2539 10.922C10.2461 10.9492 10.2393 10.9652 10.2344 10.9756C10.1768 11.0902 10.0869 11.1808 9.97949 11.2368C9.95898 11.2474 9.90527 11.2706 9.73633 11.2847C9.60254 11.2958 9.4375 11.2989 9.20605 11.2997L8.95508 11.3H7.04492C6.6748 11.3 6.44043 11.2994 6.26367 11.2847C6.09473 11.2706 6.04102 11.2474 6.02051 11.2368C5.91309 11.1808 5.82227 11.0902 5.76562 10.9756C5.75293 10.9501 5.72949 10.89 5.71484 10.7149C5.7002 10.5321 5.7002 10.2912 5.7002 9.91495V6.08508C5.7002 5.70883 5.7002 5.46793 5.71484 5.28506C5.72949 5.10999 5.75293 5.04993 5.76562 5.02448C5.82227 4.90985 5.91309 4.81918 6.02051 4.76321C6.04102 4.75262 6.09473 4.7294 6.26367 4.71536C6.44043 4.70056 6.6748 4.70001 7.04492 4.70001H7.53027V4.76465C7.53027 5.10721 7.53027 5.40479 7.5498 5.6503C7.57129 5.90985 7.61719 6.1716 7.74414 6.4249C7.93164 6.80069 8.23242 7.10876 8.60547 7.30267C8.8584 7.43411 9.12012 7.4819 9.37793 7.50336C9.62012 7.52356 9.91406 7.52356 10.249 7.52353ZM8.39062 3.31595C8.2334 3.29959 8.07129 3.29977 7.90039 3.29996L7.84473 3.30002H7.01758C6.68262 3.29999 6.38965 3.29999 6.14746 3.32019C5.88965 3.34164 5.62793 3.38943 5.375 3.52087C5.00195 3.71478 4.70117 4.02286 4.5127 4.39865C4.47852 4.46741 4.4502 4.5368 4.42676 4.6066C4.36328 4.79391 4.33398 4.98416 4.31934 5.17325C4.2998 5.41876 4.2998 5.71634 4.2998 6.0589V9.94113C4.2998 10.2837 4.2998 10.5812 4.31934 10.8268C4.32617 10.9128 4.33594 10.999 4.35059 11.0851C4.37988 11.2588 4.42871 11.432 4.5127 11.6014C4.70117 11.9772 5.00195 12.2852 5.375 12.4792C5.62793 12.6106 5.88965 12.6584 6.14746 12.6798C6.38965 12.7 6.68262 12.7 7.01758 12.7H8.98145C9.18848 12.7 9.37988 12.7 9.55273 12.6953C9.66016 12.6923 9.75977 12.6876 9.85254 12.6798C10.1104 12.6584 10.3721 12.6106 10.625 12.4792C10.998 12.2852 11.2988 11.9772 11.4863 11.6014C11.6133 11.3481 11.6592 11.0863 11.6797 10.8268C11.7002 10.5813 11.7002 10.2837 11.7002 9.94113V7.21661V7.16104C11.7002 6.94818 11.7002 6.75211 11.6719 6.56271C11.665 6.51752 11.6562 6.47269 11.6455 6.4281C11.5977 6.22488 11.5186 6.03021 11.4111 5.85123C11.3311 5.71649 11.2305 5.59689 11.1201 5.47769C11.0625 5.41623 11.002 5.35486 10.9395 5.29156L10.9004 5.25211L9.79102 4.12057L9.75195 4.0806C9.56934 3.89474 9.40332 3.7244 9.20117 3.59839C9.02441 3.48767 8.83008 3.40579 8.62793 3.35608C8.5498 3.33694 8.4707 3.32428 8.39062 3.31595Z"
        fill="currentColor"
      ></path>
    </svg>
  );
}

/**
 * `LineIcon` draws a 16px line icon in `currentColor`. The toolbar and tree
 * icons below share it so they keep one stroke weight.
 *
 * NOTE(hackerwins): Icons are decorative by default (`aria-hidden`). The
 * button that holds one carries the accessible name.
 */
function LineIcon({ children, ...props }: ComponentProps<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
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
      {children}
    </svg>
  );
}

/**
 * Render a chevron pointing right, for a collapsed disclosure.
 */
export function ChevronRightIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M6 4l4 4-4 4" />
    </LineIcon>
  );
}

/**
 * Render a chevron pointing down, for an expanded disclosure.
 */
export function ChevronDownIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M4 6l4 4 4-4" />
    </LineIcon>
  );
}

/**
 * Render a "go to first" icon: a chevron against a bar.
 */
export function FirstIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M11 4L7 8l4 4" />
      <path d="M4.5 4v8" />
    </LineIcon>
  );
}

/**
 * Render a "previous" icon.
 */
export function PrevIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M10 4L6 8l4 4" />
    </LineIcon>
  );
}

/**
 * Render a "next" icon.
 */
export function NextIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M6 4l4 4-4 4" />
    </LineIcon>
  );
}

/**
 * Render a "go to last" icon, used for jumping back to live.
 */
export function LastIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M5 4l4 4-4 4" />
      <path d="M11.5 4v8" />
    </LineIcon>
  );
}

/**
 * Render a copy icon: two overlapping sheets.
 */
export function CopyIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" />
      <path d="M3 10.5V4a1 1 0 0 1 1-1h6.5" />
    </LineIcon>
  );
}

/**
 * Render a search icon.
 */
export function SearchIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <circle cx="7" cy="7" r="4" />
      <path d="M10 10l3.5 3.5" />
    </LineIcon>
  );
}

/**
 * Render a filter icon: a funnel.
 */
export function FilterIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M2.5 3.5h11L9.25 8.5v4l-2.5 1.25V8.5z" />
    </LineIcon>
  );
}

/**
 * Render a warning icon: a triangle with an exclamation mark.
 */
export function WarningIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M8 2.5l6 10.5H2z" />
      <path d="M8 6.5v3" />
      <path d="M8 11.5v.01" />
    </LineIcon>
  );
}

/**
 * Render an error icon: a circle with a cross.
 */
export function ErrorIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M6 6l4 4M10 6l-4 4" />
    </LineIcon>
  );
}

/**
 * Render an info icon: a circle with an "i".
 */
export function InfoIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 7.25V11" />
      <path d="M8 5v.01" />
    </LineIcon>
  );
}

/**
 * Render an external link icon: a box with an arrow leaving it.
 */
export function ExternalLinkIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5L8 8" />
      <path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" />
    </LineIcon>
  );
}

/**
 * Render a clear icon: a circle with a slash, as in the DevTools console.
 */
export function ClearIcon(props: ComponentProps<'svg'>) {
  return (
    <LineIcon {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M3.95 12.05l8.1-8.1" />
    </LineIcon>
  );
}
