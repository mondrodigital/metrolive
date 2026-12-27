const base = {
  viewBox: "0 0 20 20",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export const CarIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...base} width={size} height={size}>
    <path d="M3 11.5 4.7 6.6A1.6 1.6 0 0 1 6.2 5.5h7.6a1.6 1.6 0 0 1 1.5 1.1L17 11.5v3.8H3z M3 11.5h14M5 15.3v1.4M15 15.3v1.4" />
  </svg>
);

export const TrainIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...base} width={size} height={size}>
    <rect x="4.5" y="2.8" width="11" height="11.6" rx="2.6" />
    <path d="M4.5 9h11M10 2.8V9M7.5 11.8h.01M12.5 11.8h.01M6.6 14.4 5 17.2M13.4 14.4l1.6 2.8" />
  </svg>
);

export const RouteIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...base} width={size} height={size}>
    <circle cx="5" cy="15.2" r="2.1" />
    <circle cx="15" cy="4.8" r="2.1" />
    <path d="M7.1 15.2h5.4a2.9 2.9 0 0 0 0-5.8h-5a2.3 2.3 0 0 1 0-4.6h5.4" />
  </svg>
);

export const SearchIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...base} width={size} height={size} strokeWidth={2.2}>
    <circle cx="9" cy="9" r="5.8" />
    <path d="M13.4 13.4 17.5 17.5" />
  </svg>
);

export const PlusIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...base} width={size} height={size} strokeWidth={2.2}>
    <path d="M10 4v12M4 10h12" />
  </svg>
);

export const SwapIcon = ({ size = 17 }: { size?: number }) => (
  <svg {...base} width={size} height={size}>
    <path d="M6 16V4L3 7M14 4v12l3-3" />
  </svg>
);

export const EditIcon = ({ size = 15 }: { size?: number }) => (
  <svg {...base} width={size} height={size}>
    <path d="m4 16 .8-3.4L13.2 4.2a1.6 1.6 0 0 1 2.3 0l.3.3a1.6 1.6 0 0 1 0 2.3L7.4 15.2z" />
  </svg>
);

export const MoreIcon = ({ size = 20 }: { size?: number }) => (
  <svg {...base} width={size} height={size} strokeWidth={2.8}>
    <path d="M4 10h.01M10 10h.01M16 10h.01" />
  </svg>
);

/** Points down; rotate it in CSS for the other directions. */
export const Chevron = () => (
  <svg className="bl-chev" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
  </svg>
);
