import React from 'react';

export interface LotusJobSwatch {
  id: string;
  label: string;
  hex: string;
}

export const LOTUS_JOB_SWATCHES: readonly LotusJobSwatch[] = [
  { id: 'petal-rose', label: 'Sacred Rose', hex: '#C82D75' },
  { id: 'pond-jade', label: 'Pond Jade', hex: '#0F766E' },
  { id: 'lotus-orchid', label: 'Orchid Violet', hex: '#7C3AED' },
  { id: 'stamen-amber', label: 'Golden Stamen', hex: '#C26D0A' },
  { id: 'lagoon-teal', label: 'Lagoon Blue', hex: '#0369A1' },
  { id: 'blossom-coral', label: 'Blossom Coral', hex: '#D9485F' },
];

export const LotusLogo: React.FC<{ size?: number; className?: string }> = ({
  size = 36,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    fill="none"
    aria-hidden="true"
    className={className}
  >
    <defs>
      <linearGradient id="lpCenter" x1="32" y1="8" x2="32" y2="50" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#F9A8D4" />
        <stop offset="55%" stopColor="#D63384" />
        <stop offset="100%" stopColor="#9B1B5A" />
      </linearGradient>
      <linearGradient id="lpSide" x1="12" y1="18" x2="32" y2="50" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FBCFE8" />
        <stop offset="60%" stopColor="#E1569A" />
        <stop offset="100%" stopColor="#A61D60" />
      </linearGradient>
      <linearGradient id="lpPad" x1="8" y1="48" x2="56" y2="56" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#2DD4BF" />
        <stop offset="100%" stopColor="#0F766E" />
      </linearGradient>
    </defs>
    <ellipse cx="32" cy="51" rx="23" ry="6.5" fill="url(#lpPad)" opacity="0.9" />
    <path d="M32 48 C18 46 9 38 7 27 C16 28 24 34 32 48 Z" fill="url(#lpSide)" opacity="0.82" />
    <path d="M32 48 C46 46 55 38 57 27 C48 28 40 34 32 48 Z" fill="url(#lpSide)" opacity="0.82" />
    <path d="M32 48 C20 42 15 30 17 17 C25 22 30 34 32 48 Z" fill="url(#lpSide)" />
    <path d="M32 48 C44 42 49 30 47 17 C39 22 34 34 32 48 Z" fill="url(#lpSide)" />
    <path d="M32 49 C23 37 23 21 32 9 C41 21 41 37 32 49 Z" fill="url(#lpCenter)" />
    <circle cx="32" cy="39" r="3.6" fill="#FBBF24" />
    <circle cx="27" cy="42" r="1.7" fill="#FDE68A" />
    <circle cx="37" cy="42" r="1.7" fill="#FDE68A" />
  </svg>
);

export const LotusHeroWatermark: React.FC = () => (
  <svg
    viewBox="0 0 260 180"
    fill="none"
    aria-hidden="true"
    className="pointer-events-none absolute -right-6 -bottom-6 h-44 w-64 opacity-20"
  >
    <ellipse cx="145" cy="146" rx="92" ry="18" stroke="#CCFBF1" strokeWidth="2" />
    <ellipse cx="145" cy="148" rx="64" ry="11" stroke="#FBCFE8" strokeWidth="1.5" />
    <path d="M145 138 C110 130 84 105 78 74 C104 78 126 96 145 138 Z" fill="#FBCFE8" opacity="0.65" />
    <path d="M145 138 C180 130 206 105 212 74 C186 78 164 96 145 138 Z" fill="#FBCFE8" opacity="0.65" />
    <path d="M145 138 C116 118 106 86 112 52 C132 68 140 100 145 138 Z" fill="#F9A8D4" opacity="0.8" />
    <path d="M145 138 C174 118 184 86 178 52 C158 68 150 100 145 138 Z" fill="#F9A8D4" opacity="0.8" />
    <path d="M145 140 C124 106 124 62 145 26 C166 62 166 106 145 140 Z" fill="#FFFFFF" opacity="0.9" />
    <circle cx="145" cy="112" r="8" fill="#FDE68A" />
  </svg>
);

export const LotusEmptyIllustration: React.FC = () => (
  <svg
    width="120"
    height="92"
    viewBox="0 0 120 92"
    fill="none"
    aria-hidden="true"
    className="mx-auto"
  >
    <ellipse cx="60" cy="76" rx="46" ry="10" fill="var(--lotus-secondary)" opacity="0.18" />
    <ellipse cx="60" cy="76" rx="30" ry="6" fill="var(--lotus-secondary)" opacity="0.26" />
    <path d="M60 72 C36 68 20 52 16 34 C32 36 46 46 60 72 Z" fill="var(--lotus-primary)" opacity="0.32" />
    <path d="M60 72 C84 68 100 52 104 34 C88 36 74 46 60 72 Z" fill="var(--lotus-primary)" opacity="0.32" />
    <path d="M60 72 C40 60 32 40 36 20 C48 30 56 48 60 72 Z" fill="var(--lotus-primary)" opacity="0.58" />
    <path d="M60 72 C80 60 88 40 84 20 C72 30 64 48 60 72 Z" fill="var(--lotus-primary)" opacity="0.58" />
    <path d="M60 74 C46 54 46 28 60 10 C74 28 74 54 60 74 Z" fill="var(--lotus-primary)" opacity="0.88" />
    <circle cx="60" cy="57" r="5.5" fill="var(--lotus-gold)" />
  </svg>
);
