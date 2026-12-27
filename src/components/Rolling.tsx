"use client";

import { useEffect, useRef, useState } from "react";

const ROLL_MS = 420;

/** A number that counts from its last value to its new one. It starts from zero. */
export default function Rolling({ value, format = String }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(0);
  const at = useRef(0);

  useEffect(() => {
    const start = at.current;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let began = 0;
    const step = (now: number) => {
      began ||= now;
      const t = still ? 1 : Math.min(1, (now - began) / ROLL_MS);
      at.current = start + (value - start) * (1 - (1 - t) ** 3);
      setShown(at.current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return <span className="bl-roll">{format(shown)}</span>;
}
