// Small line icons, drawn in `currentColor`.
function Icon({ children, size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const PenIcon = () => (
  <Icon size={20}>
    <path d="M11 2.5l2.5 2.5L6 12.5l-3.25.75L3.5 10z" />
    <path d="M9.5 4l2.5 2.5" />
  </Icon>
);

export const EraserIcon = () => (
  <Icon size={20}>
    <path d="M6 13.5h7.5" />
    <path d="M2.8 9.7l6.4-6.4a1.4 1.4 0 012 0l2 2a1.4 1.4 0 010 2L7.4 13.1a1.4 1.4 0 01-2 0l-2.6-2.6a.6.6 0 010-.8z" />
    <path d="M5.5 7l4 4" />
  </Icon>
);

export const PinIcon = () => (
  <Icon>
    <path d="M6 2h4M7 2v4L4.5 9h7L9 6V2M8 9v5" />
  </Icon>
);

export const SendIcon = () => (
  <Icon>
    <path d="M2.5 8L13.5 2.5 11 13.5 8 9z" />
    <path d="M8 9l5.5-6.5" />
  </Icon>
);

export const MinimizeIcon = () => (
  <Icon>
    <path d="M2.5 13.5L7 9M7 9H3.5M7 9v3.5" />
    <path d="M13.5 2.5L9 7M9 7h3.5M9 7V3.5" />
  </Icon>
);

export const PlayIcon = () => (
  <Icon>
    <path d="M5 3l8 5-8 5z" fill="currentColor" />
  </Icon>
);

export const PauseIcon = () => (
  <Icon>
    <path d="M5 3v10M11 3v10" strokeWidth="2.5" />
  </Icon>
);

export const CheckIcon = () => (
  <Icon>
    <path d="M3 8.5l3 3 7-7" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);
