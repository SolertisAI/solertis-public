"use client";

import { useEffect, useRef, useState } from "react";

interface PlanetConfig {
  id: string;
  rx: number;
  ry: number;
  radius: number;
  color: string;
  glow: string;
  speed: number; // radians per second
  initialAngle: number;
  hasRing?: boolean;
}

const PLANETS: PlanetConfig[] = [
  {
    id: "mercury",
    rx: 42,
    ry: 15,
    radius: 3.4,
    color: "#00f2ff",
    glow: "rgba(0, 242, 255, 0.7)",
    speed: 1.05,
    initialAngle: 0.4,
  },
  {
    id: "venus",
    rx: 66,
    ry: 24,
    radius: 4.8,
    color: "#00ff9d",
    glow: "rgba(0, 255, 157, 0.65)",
    speed: 0.68,
    initialAngle: 2.35,
  },
  {
    id: "saturn",
    rx: 94,
    ry: 34,
    radius: 6.2,
    color: "#8b5cf6",
    glow: "rgba(139, 92, 246, 0.7)",
    speed: 0.42,
    initialAngle: 4.5,
    hasRing: true,
  },
  {
    id: "outer",
    rx: 120,
    ry: 44,
    radius: 4.2,
    color: "#ff2a6d",
    glow: "rgba(255, 42, 109, 0.65)",
    speed: 0.27,
    initialAngle: 1.15,
  },
];

const CX = 140;
const CY = 90;
const TILT_DEG = -16;

function computeOrbitPoint(rx: number, ry: number, angle: number) {
  const x = CX + rx * Math.cos(angle);
  const y = CY + ry * Math.sin(angle);
  // sin(angle) > 0 means "front" half of the ellipse, < 0 means "behind" the sun
  const depth = Math.sin(angle);
  const scale = 0.84 + ((depth + 1) / 2) * 0.32;
  const opacity = 0.55 + ((depth + 1) / 2) * 0.45;
  return { x, y, scale, opacity };
}

export function SolarSystem({ className = "" }: { className?: string }) {
  const [reducedMotion, setReducedMotion] = useState(false);
  const planetRefs = useRef<(SVGGElement | null)[]>([]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const applyPositions = (elapsedSec: number) => {
      PLANETS.forEach((planet, idx) => {
        const el = planetRefs.current[idx];
        if (!el) return;
        const angle = planet.initialAngle + elapsedSec * planet.speed;
        const { x, y, scale, opacity } = computeOrbitPoint(planet.rx, planet.ry, angle);
        el.setAttribute("transform", `translate(${x.toFixed(2)}, ${y.toFixed(2)}) scale(${scale.toFixed(3)})`);
        el.setAttribute("opacity", opacity.toFixed(3));
      });
    };

    // Always set initial positions immediately
    applyPositions(0);

    if (reducedMotion) return;

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsedSec = (now - startTime) / 1000;
      applyPositions(elapsedSec);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  return (
    <div
      className={`relative select-none ${className}`}
      role="img"
      aria-label="Animación de sistema solar de Solertis"
    >
      <svg
        viewBox="0 0 280 180"
        className="h-auto w-full overflow-visible"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <radialGradient id="solertis-sun-core" cx="42%" cy="38%" r="60%">
            <stop offset="0%" stopColor="#fff7cc" />
            <stop offset="40%" stopColor="#ffd166" />
            <stop offset="78%" stopColor="#ffb800" />
            <stop offset="100%" stopColor="#ff6b00" />
          </radialGradient>
          <radialGradient id="solertis-sun-halo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffb800" stopOpacity="0.55" />
            <stop offset="45%" stopColor="#00f2ff" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#00f2ff" stopOpacity="0" />
          </radialGradient>
          <filter id="solertis-soft-glow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Subtle background stars */}
        <g opacity="0.55">
          <circle cx="26" cy="30" r="1" fill="#ffffff" />
          <circle cx="246" cy="24" r="1.2" fill="#00f2ff" />
          <circle cx="258" cy="142" r="1" fill="#ffffff" />
          <circle cx="34" cy="150" r="1.1" fill="#ffb800" />
          <circle cx="212" cy="158" r="0.9" fill="#00ff9d" />
          <circle cx="72" cy="20" r="0.9" fill="#8b5cf6" />
        </g>

        {/* Tilted orbital plane */}
        <g transform={`rotate(${TILT_DEG} ${CX} ${CY})`}>
          {/* Elliptical orbits */}
          {PLANETS.map((planet) => (
            <ellipse
              key={`orbit-${planet.id}`}
              cx={CX}
              cy={CY}
              rx={planet.rx}
              ry={planet.ry}
              stroke={planet.color}
              strokeOpacity="0.24"
              strokeWidth="1"
              strokeDasharray={planet.id === "outer" ? "3 4" : undefined}
            />
          ))}

          {/* Central Sun */}
          <circle cx={CX} cy={CY} r="36" fill="url(#solertis-sun-halo)" />
          <circle
            cx={CX}
            cy={CY}
            r="15.5"
            fill="url(#solertis-sun-core)"
            filter="url(#solertis-soft-glow)"
          />
          <circle
            cx={CX}
            cy={CY}
            r="18.5"
            stroke="#ffb800"
            strokeOpacity="0.35"
            strokeWidth="0.9"
          />

          {/* Orbiting planets */}
          {PLANETS.map((planet, idx) => {
            const initial = computeOrbitPoint(planet.rx, planet.ry, planet.initialAngle);
            return (
              <g
                key={planet.id}
                ref={(el) => {
                  planetRefs.current[idx] = el;
                }}
                transform={`translate(${initial.x.toFixed(2)}, ${initial.y.toFixed(2)}) scale(${initial.scale.toFixed(3)})`}
                opacity={initial.opacity.toFixed(3)}
              >
                {/* Soft planet glow */}
                <circle r={planet.radius * 2.1} fill={planet.glow} opacity="0.22" />

                {/* Optional Saturn-like ring */}
                {planet.hasRing && (
                  <ellipse
                    rx={planet.radius * 2.15}
                    ry={planet.radius * 0.65}
                    transform="rotate(-18)"
                    stroke="#c4b5fd"
                    strokeWidth="1.25"
                    strokeOpacity="0.8"
                    fill="none"
                  />
                )}

                {/* Planet body */}
                <circle r={planet.radius} fill={planet.color} />
                <circle
                  cx={-planet.radius * 0.28}
                  cy={-planet.radius * 0.28}
                  r={planet.radius * 0.32}
                  fill="#ffffff"
                  opacity="0.55"
                />
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
