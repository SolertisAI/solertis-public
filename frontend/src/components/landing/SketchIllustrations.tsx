"use client";

export type SketchKind =
  | "register"
  | "search-dev"
  | "agents-terminal"
  | "create-rag"
  | "monetize-query"
  | "search-pro"
  | "chat-expert"
  | "search-surveys"
  | "answer-surveys";

/**
 * Hand-drawn pencil-sketch style SVG illustrations for the 3-step landing flows.
 * Strokes animate with stroke-dashoffset (pathLength=1) to simulate pencil drawing,
 * automatically disabled when prefers-reduced-motion: reduce is active.
 */
export function SketchIllustration({
  kind,
  baseDelayMs = 0,
}: {
  kind: SketchKind;
  baseDelayMs?: number;
}) {
  const draw = (step: number) => ({
    pathLength: 1,
    className: "sketch-draw",
    style: { animationDelay: `${baseDelayMs + step * 75}ms` },
  });

  const fade = (step: number) => ({
    className: "sketch-fade",
    style: { animationDelay: `${baseDelayMs + step * 75}ms` },
  });

  const commonProps = {
    viewBox: "0 0 220 132",
    className: "h-auto w-full max-w-[220px] select-none",
    fill: "none",
    xmlns: "http://www.w3.org/2000/svg",
    "aria-hidden": true as const,
  };

  switch (kind) {
    case "register":
      return (
        <svg {...commonProps}>
          {/* Sketchy card frame */}
          <path
            d="M34 16 C85 14, 140 15, 186 17 C188 45, 187 86, 185 116 C135 118, 82 117, 35 115 C33 82, 34 45, 34 16 Z"
            stroke="#e4e4e7"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(0)}
          />
          {/* Small user avatar sketch */}
          <circle cx="62" cy="40" r="8" stroke="#00f2ff" strokeWidth="1.6" {...draw(1)} />
          <path
            d="M51 54 C54 49, 70 49, 73 54"
            stroke="#00f2ff"
            strokeWidth="1.6"
            strokeLinecap="round"
            {...draw(2)}
          />
          {/* USER field */}
          <text x="82" y="36" fill="#a1a1aa" fontSize="9" fontFamily="monospace" {...fade(2)}>
            user
          </text>
          <path
            d="M82 41 L168 40 L167 54 L81 55 Z"
            stroke="#d4d4d8"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(2)}
          />
          <path d="M88 48 L128 47.5" stroke="#e4e4e7" strokeWidth="1.6" strokeLinecap="round" {...draw(3)} />
          {/* PASS field */}
          <text x="82" y="69" fill="#a1a1aa" fontSize="9" fontFamily="monospace" {...fade(3)}>
            pass
          </text>
          <path
            d="M82 74 L168 73 L167 87 L81 88 Z"
            stroke="#d4d4d8"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(3)}
          />
          <g {...fade(4)}>
            <circle cx="92" cy="81" r="2" fill="#e4e4e7" />
            <circle cx="101" cy="81" r="2" fill="#e4e4e7" />
            <circle cx="110" cy="81" r="2" fill="#e4e4e7" />
            <circle cx="119" cy="81" r="2" fill="#e4e4e7" />
            <circle cx="128" cy="81" r="2" fill="#e4e4e7" />
          </g>
          {/* Submit pill */}
          <path
            d="M94 97 L154 96 L153 108 L95 109 Z"
            stroke="#00ff9d"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,255,157,0.08)"
            {...draw(4)}
          />
          <text x="112" y="105" fill="#00ff9d" fontSize="8.5" fontFamily="monospace" fontWeight="700" {...fade(5)}>
            ENTRAR
          </text>
        </svg>
      );

    case "search-dev":
      return (
        <svg {...commonProps}>
          {/* Search bar */}
          <path
            d="M22 26 C78 24, 145 25, 198 27 C199 35, 199 42, 197 48 C140 49, 76 49, 23 47 C21 41, 21 33, 22 26 Z"
            stroke="#e4e4e7"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(0)}
          />
          {/* Magnifying glass */}
          <circle cx="37" cy="36" r="5.5" stroke="#00f2ff" strokeWidth="1.6" {...draw(1)} />
          <path d="M41.5 40.5 L46 45" stroke="#00f2ff" strokeWidth="1.7" strokeLinecap="round" {...draw(1)} />
          <path d="M56 37 L134 36.5" stroke="#71717a" strokeWidth="1.5" strokeLinecap="round" {...draw(2)} />

          {/* Filter chips: Leyes, Comercio */}
          <path
            d="M28 62 L84 61 L83 80 L29 81 Z"
            stroke="#d4d4d8"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(255,255,255,0.03)"
            {...draw(2)}
          />
          <text x="41" y="74" fill="#e4e4e7" fontSize="10" fontFamily="monospace" {...fade(3)}>
            Leyes
          </text>

          <path
            d="M94 62 L164 61 L163 80 L95 81 Z"
            stroke="#d4d4d8"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(255,255,255,0.03)"
            {...draw(3)}
          />
          <text x="104" y="74" fill="#e4e4e7" fontSize="10" fontFamily="monospace" {...fade(4)}>
            Comercio
          </text>

          {/* RAG + MCP toggle/option */}
          <path
            d="M46 93 L174 92 L173 114 L47 115 Z"
            stroke="#00f2ff"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,242,255,0.09)"
            {...draw(4)}
          />
          <circle cx="62" cy="103" r="4" stroke="#00ff9d" strokeWidth="1.5" fill="#00ff9d" fillOpacity="0.35" {...draw(5)} />
          <text x="74" y="106.5" fill="#00f2ff" fontSize="10.5" fontFamily="monospace" fontWeight="700" {...fade(5)}>
            RAG + MCP
          </text>
        </svg>
      );

    case "agents-terminal":
      return (
        <svg {...commonProps}>
          {/* RAG Node box on left */}
          <path
            d="M16 40 L74 39 L73 88 L17 89 Z"
            stroke="#00f2ff"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,242,255,0.08)"
            {...draw(0)}
          />
          <text x="30" y="61" fill="#00f2ff" fontSize="11" fontFamily="monospace" fontWeight="700" {...fade(1)}>
            RAG
          </text>
          <text x="26" y="76" fill="#a1a1aa" fontSize="8" fontFamily="monospace" {...fade(1)}>
            MCP node
          </text>

          {/* Sketchy connector arrow */}
          <path
            d="M78 64 C90 62, 100 66, 112 64"
            stroke="#00ff9d"
            strokeWidth="1.8"
            strokeLinecap="round"
            {...draw(2)}
          />
          <path
            d="M107 59 L114 64 L107 69"
            stroke="#00ff9d"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(2)}
          />

          {/* Terminal window on right */}
          <path
            d="M118 26 L204 25 L203 104 L119 105 Z"
            stroke="#e4e4e7"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(3)}
          />
          <path d="M119 42 L203 41" stroke="#a1a1aa" strokeWidth="1.3" {...draw(3)} />
          <g {...fade(4)}>
            <circle cx="128" cy="34" r="2.2" fill="#ff2a6d" />
            <circle cx="136" cy="34" r="2.2" fill="#ffb800" />
            <circle cx="144" cy="34" r="2.2" fill="#00ff9d" />
          </g>

          <text x="128" y="61" fill="#00ff9d" fontSize="11" fontFamily="monospace" fontWeight="700" {...fade(4)}>
            &gt;_ agent
          </text>
          <path d="M128 73 L188 72.5" stroke="#d4d4d8" strokeWidth="1.5" strokeLinecap="round" {...draw(4)} />
          <path d="M128 84 L174 83.5" stroke="#a1a1aa" strokeWidth="1.4" strokeLinecap="round" {...draw(5)} />
          <path d="M128 94 L162 93.5" stroke="#00f2ff" strokeWidth="1.4" strokeLinecap="round" {...draw(5)} />
        </svg>
      );

    case "create-rag":
      return (
        <svg {...commonProps}>
          {/* Sources column on left */}
          {[
            { label: "PDF", y: 18 },
            { label: "Doc", y: 40 },
            { label: "Libros", y: 62 },
            { label: "JSON", y: 84 },
            { label: "MCP", y: 106 },
          ].map((item, idx) => (
            <g key={item.label}>
              <path
                d={`M18 ${item.y - 6} L74 ${item.y - 7} L73 ${item.y + 10} L19 ${item.y + 11} Z`}
                stroke="#d4d4d8"
                strokeWidth="1.35"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="rgba(255,255,255,0.03)"
                {...draw(idx * 0.6)}
              />
              <text x="27" y={item.y + 5} fill="#e4e4e7" fontSize="9" fontFamily="monospace" {...fade(idx * 0.6 + 1)}>
                {item.label}
              </text>
              {/* Connecting lines to RAG hub */}
              <path
                d={`M76 ${item.y + 2} C96 ${item.y + 2}, 106 66, 126 66`}
                stroke="#00f2ff"
                strokeOpacity="0.65"
                strokeWidth="1.25"
                strokeLinecap="round"
                {...draw(idx * 0.6 + 1.5)}
              />
            </g>
          ))}

          {/* Central RAG cylinder/box on right */}
          <path
            d="M128 40 L198 39 L197 92 L129 93 Z"
            stroke="#00ff9d"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,255,157,0.08)"
            {...draw(4)}
          />
          <text x="148" y="64" fill="#00ff9d" fontSize="13" fontFamily="monospace" fontWeight="700" {...fade(5)}>
            RAG
          </text>
          <text x="141" y="79" fill="#a1a1aa" fontSize="8.5" fontFamily="monospace" {...fade(5)}>
            tu nodo
          </text>
        </svg>
      );

    case "monetize-query":
      return (
        <svg {...commonProps}>
          {/* Incoming query arrow */}
          <path d="M22 66 L64 65" stroke="#00f2ff" strokeWidth="1.8" strokeLinecap="round" {...draw(0)} />
          <path
            d="M58 60 L66 65 L58 70"
            stroke="#00f2ff"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(1)}
          />
          <text x="20" y="54" fill="#a1a1aa" fontSize="9" fontFamily="monospace" {...fade(1)}>
            consulta
          </text>

          {/* Big hand-drawn coin */}
          <circle
            cx="112"
            cy="66"
            r="34"
            stroke="#ffb800"
            strokeWidth="2.2"
            fill="rgba(255,184,0,0.09)"
            {...draw(2)}
          />
          <circle
            cx="112"
            cy="66"
            r="27"
            stroke="#ffb800"
            strokeOpacity="0.55"
            strokeWidth="1.2"
            {...draw(3)}
          />
          <text x="102" y="77" fill="#ffb800" fontSize="30" fontFamily="monospace" fontWeight="700" {...fade(3)}>
            $
          </text>

          {/* Sparkles / payout lines */}
          <path d="M156 54 L182 44" stroke="#00ff9d" strokeWidth="1.7" strokeLinecap="round" {...draw(4)} />
          <path d="M158 67 L192 67" stroke="#00ff9d" strokeWidth="1.7" strokeLinecap="round" {...draw(4.5)} />
          <path d="M156 80 L182 90" stroke="#00ff9d" strokeWidth="1.7" strokeLinecap="round" {...draw(5)} />
          <text x="164" y="36" fill="#00ff9d" fontSize="9" fontFamily="monospace" fontWeight="700" {...fade(5)}>
            +$$$
          </text>
        </svg>
      );

    case "search-pro":
      return (
        <svg {...commonProps}>
          {/* Search bar */}
          <path
            d="M22 32 C78 30, 145 31, 198 33 C199 42, 199 49, 197 56 C140 57, 76 57, 23 55 C21 48, 21 39, 22 32 Z"
            stroke="#e4e4e7"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(0)}
          />
          <circle cx="38" cy="43" r="6" stroke="#00f2ff" strokeWidth="1.7" {...draw(1)} />
          <path d="M43 48 L48 53" stroke="#00f2ff" strokeWidth="1.8" strokeLinecap="round" {...draw(1)} />
          <path d="M58 44 L152 43.5" stroke="#71717a" strokeWidth="1.6" strokeLinecap="round" {...draw(2)} />

          {/* Filter chips: Leyes, Comercio */}
          <path
            d="M34 74 L98 73 L97 96 L35 97 Z"
            stroke="#00f2ff"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,242,255,0.08)"
            {...draw(3)}
          />
          <text x="50" y="88" fill="#00f2ff" fontSize="11" fontFamily="monospace" fontWeight="700" {...fade(4)}>
            Leyes
          </text>

          <path
            d="M110 74 L186 73 L185 96 L111 97 Z"
            stroke="#00ff9d"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,255,157,0.08)"
            {...draw(4)}
          />
          <text x="121" y="88" fill="#00ff9d" fontSize="11" fontFamily="monospace" fontWeight="700" {...fade(5)}>
            Comercio
          </text>
        </svg>
      );

    case "chat-expert":
      return (
        <svg {...commonProps}>
          {/* User bubble top-right */}
          <path
            d="M84 18 L194 17 L193 44 L106 45 L94 52 L96 44 L85 44 Z"
            stroke="#d4d4d8"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(0)}
          />
          <path d="M98 30 L176 29.5" stroke="#a1a1aa" strokeWidth="1.5" strokeLinecap="round" {...draw(1)} />

          {/* Expert AI response bubble */}
          <path
            d="M24 58 L184 57 L183 116 L44 117 L30 124 L34 116 L25 116 Z"
            stroke="#00f2ff"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,242,255,0.07)"
            {...draw(2)}
          />
          {/* Badge 1: Sin alucinaciones */}
          <path
            d="M36 74 L41 79 L49 69"
            stroke="#00ff9d"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(3)}
          />
          <text x="55" y="78" fill="#00ff9d" fontSize="9.5" fontFamily="monospace" fontWeight="700" {...fade(4)}>
            Sin alucinaciones
          </text>
          {/* Badge 2: Conocimiento experto */}
          <path
            d="M36 96 L41 101 L49 91"
            stroke="#00f2ff"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(4)}
          />
          <text x="55" y="100" fill="#e4e4e7" fontSize="9.5" fontFamily="monospace" {...fade(5)}>
            Conocimiento experto
          </text>
        </svg>
      );

    case "search-surveys":
      return (
        <svg {...commonProps}>
          {/* Search input */}
          <path
            d="M24 20 L196 21 L195 42 L25 41 Z"
            stroke="#e4e4e7"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(0)}
          />
          <circle cx="38" cy="31" r="4.8" stroke="#00f2ff" strokeWidth="1.5" {...draw(1)} />
          <path d="M42 35 L46 39" stroke="#00f2ff" strokeWidth="1.6" strokeLinecap="round" {...draw(1)} />
          <text x="54" y="34" fill="#a1a1aa" fontSize="9" fontFamily="monospace" {...fade(2)}>
            encuestas...
          </text>

          {/* Two survey result rows */}
          <path
            d="M28 54 L192 53 L191 79 L29 80 Z"
            stroke="#00f2ff"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="rgba(0,242,255,0.06)"
            {...draw(2)}
          />
          <path d="M40 66 L138 65.5" stroke="#e4e4e7" strokeWidth="1.6" strokeLinecap="round" {...draw(3)} />
          <text x="156" y="70" fill="#ffb800" fontSize="10" fontFamily="monospace" fontWeight="700" {...fade(3)}>
            $$
          </text>

          <path
            d="M28 89 L192 88 L191 114 L29 115 Z"
            stroke="#d4d4d8"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(4)}
          />
          <path d="M40 101 L126 100.5" stroke="#a1a1aa" strokeWidth="1.5" strokeLinecap="round" {...draw(5)} />
          <text x="156" y="105" fill="#00ff9d" fontSize="10" fontFamily="monospace" fontWeight="700" {...fade(5)}>
            $$
          </text>
        </svg>
      );

    case "answer-surveys":
      return (
        <svg {...commonProps}>
          {/* Clipboard / survey form */}
          <path
            d="M36 18 L150 17 L149 115 L37 116 Z"
            stroke="#e4e4e7"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...draw(0)}
          />
          {/* Checked rows */}
          {[38, 64, 90].map((y, idx) => (
            <g key={y}>
              <rect
                x="50"
                y={y - 7}
                width="13"
                height="13"
                rx="2"
                stroke={idx < 2 ? "#00ff9d" : "#00f2ff"}
                strokeWidth="1.5"
                {...draw(idx + 1)}
              />
              <path
                d={`M53 ${y} L56 ${y + 3.5} L61 ${y - 3.5}`}
                stroke={idx < 2 ? "#00ff9d" : "#00f2ff"}
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                {...draw(idx + 1.5)}
              />
              <path
                d={`M72 ${y} L134 ${y - 0.5}`}
                stroke="#d4d4d8"
                strokeWidth="1.5"
                strokeLinecap="round"
                {...draw(idx + 1.8)}
              />
            </g>
          ))}

          {/* Coin reward badge on right */}
          <circle
            cx="176"
            cy="68"
            r="22"
            stroke="#ffb800"
            strokeWidth="2"
            fill="rgba(255,184,0,0.12)"
            {...draw(4.5)}
          />
          <text x="169" y="75" fill="#ffb800" fontSize="20" fontFamily="monospace" fontWeight="700" {...fade(5)}>
            $
          </text>
        </svg>
      );
  }
}
