"use client";

interface StickerArrowProps {
  /** "down" points from above toward Selector 1; "diagonal" points diagonally toward Selector 2 */
  variant: "down" | "diagonal";
  className?: string;
}

/**
 * Decorative red arrow with a paper-cutout & masking-tape sticker aesthetic.
 * Always aria-hidden and pointer-events-none.
 */
export function StickerArrow({ variant, className = "" }: StickerArrowProps) {
  if (variant === "down") {
    return (
      <span
        aria-hidden="true"
        className={`pointer-events-none select-none inline-block drop-shadow-[0_6px_12px_rgba(0,0,0,0.55)] ${className}`}
      >
        <svg
          viewBox="0 0 88 96"
          className="h-12 w-11 sm:h-16 sm:w-14 md:h-20 md:w-[72px]"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Paper cutout backing */}
          <path
            d="M24 10 L64 8 C68 8 71 11 71 16 L69 52 L80 54 C84 55 85 60 82 64 L50 91 C46 94 41 94 37 91 L8 63 C5 60 6 54 11 53 L21 51 L19 16 C19 12 21 10 24 10 Z"
            fill="#f5f0e1"
            stroke="#d6cbb0"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          {/* Semi-transparent masking tape on top-left corner */}
          <rect
            x="6"
            y="6"
            width="28"
            height="11"
            rx="1.5"
            transform="rotate(-24 6 6)"
            fill="#fef3c7"
            fillOpacity="0.62"
            stroke="#fde68a"
            strokeOpacity="0.45"
            strokeWidth="0.8"
          />
          {/* Semi-transparent masking tape on top-right corner */}
          <rect
            x="54"
            y="3"
            width="26"
            height="10"
            rx="1.5"
            transform="rotate(20 54 3)"
            fill="#fef3c7"
            fillOpacity="0.58"
            stroke="#fde68a"
            strokeOpacity="0.45"
            strokeWidth="0.8"
          />
          {/* Bold red arrow */}
          <path
            d="M35 20 L53 20 L53 56 L66 56 L44 80 L22 56 L35 56 Z"
            fill="#ef233c"
            stroke="#9b1124"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          {/* Subtle hand-drawn highlight stroke */}
          <path
            d="M41 25 L41 59"
            stroke="#ff8fa3"
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.6"
          />
        </svg>
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none select-none inline-block drop-shadow-[0_6px_12px_rgba(0,0,0,0.55)] ${className}`}
    >
      <svg
        viewBox="0 0 104 92"
        className="h-12 w-14 sm:h-16 sm:w-[74px] md:h-[74px] md:w-[86px]"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* Paper cutout backing (diagonal pointing up-left toward selector 2 from below) */}
        <path
          d="M16 6 L64 5 C69 5 72 10 69 14 L61 24 L93 50 C97 54 97 59 93 62 L66 83 C63 85 60 85 57 82 L34 58 L25 65 C21 68 16 66 15 61 L9 15 C8 10 11 6 16 6 Z"
          fill="#f5f0e1"
          stroke="#d6cbb0"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        {/* Masking tape bottom-right */}
        <rect
          x="66"
          y="70"
          width="28"
          height="11"
          rx="1.5"
          transform="rotate(-28 66 70)"
          fill="#fef3c7"
          fillOpacity="0.62"
          stroke="#fde68a"
          strokeOpacity="0.45"
          strokeWidth="0.8"
        />
        {/* Masking tape top-right */}
        <rect
          x="52"
          y="9"
          width="24"
          height="10"
          rx="1.5"
          transform="rotate(18 52 9)"
          fill="#fef3c7"
          fillOpacity="0.56"
          stroke="#fde68a"
          strokeOpacity="0.45"
          strokeWidth="0.8"
        />
        {/* Bold red diagonal arrow pointing up-left */}
        <path
          d="M67 70 L80 57 L46 27 L56 17 L20 15 L23 51 L33 41 Z"
          fill="#ef233c"
          stroke="#9b1124"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        {/* Subtle highlight */}
        <path
          d="M67 61 L40 36"
          stroke="#ff8fa3"
          strokeWidth="2"
          strokeLinecap="round"
          opacity="0.6"
        />
      </svg>
    </span>
  );
}
