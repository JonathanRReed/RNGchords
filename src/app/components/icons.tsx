import type { SVGProps } from 'react'

function Icon({ children, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  )
}

export const PlayIcon = () => (
  <Icon fill="currentColor" stroke="none">
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
  </Icon>
)

export const StopIcon = () => (
  <Icon fill="currentColor" stroke="none">
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </Icon>
)

export const LoopIcon = () => (
  <Icon>
    <path d="M17 2l4 4-4 4" />
    <path d="M3 11V9a3 3 0 0 1 3-3h15" />
    <path d="M7 22l-4-4 4-4" />
    <path d="M21 13v2a3 3 0 0 1-3 3H3" />
  </Icon>
)

export const CloseIcon = () => (
  <Icon width="16" height="16">
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
)

export const SlidersIcon = () => (
  <Icon>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </Icon>
)

export const DiceIcon = () => (
  <Icon width="22" height="22">
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <circle cx="8.5" cy="8.5" r="1" fill="currentColor" />
    <circle cx="15.5" cy="15.5" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
  </Icon>
)

export const DownloadIcon = () => (
  <Icon>
    <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
  </Icon>
)

export const ShuffleIcon = () => (
  <Icon>
    <path d="M3 6h2c5 0 9 12 14 12h2m-3-3 3 3-3 3M3 18h2c2 0 3.5-1.5 5-3.3M14 9c1.6-2 3-3 5-3h2m-3-3 3 3-3 3" />
  </Icon>
)

export const UndoIcon = () => (
  <Icon>
    <path d="M9 5 3 11l6 6M4 11h10c4 0 7 2 7 8" />
  </Icon>
)

export const LockIcon = ({ locked }: { locked: boolean }) => (
  <Icon width="15" height="15">
    <path d={locked ? 'M7 10V7a5 5 0 0 1 10 0v3' : 'M7 10V7a5 5 0 0 1 10 0'} />
    <rect x="4" y="10" width="16" height="12" rx="3" fill={locked ? 'currentColor' : 'none'} />
  </Icon>
)

export const RerollIcon = () => (
  <Icon width="15" height="15">
    <path d="M20 11a8 8 0 1 0-2 7M20 4v7h-7" />
  </Icon>
)
