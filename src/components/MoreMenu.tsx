"use client";

import { useEffect, useRef, useState } from "react";
import { MoreIcon } from "./icons";

export interface MenuAction {
  label: string;
  onSelect: () => void;
}

/** The less common actions, behind one button. Opens upward. */
export default function MoreMenu({ actions }: { actions: MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  // A menu of one is just a button
  if (actions.length === 1) {
    return (
      <button type="button" className="bl-action" onClick={actions[0].onSelect}>
        {actions[0].label}
      </button>
    );
  }

  return (
    <div className="bl-more" ref={root}>
      <button
        ref={button}
        type="button"
        className="bl-more-btn"
        aria-label="More for this trip"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MoreIcon />
      </button>
      {open && (
        <div className="bl-more-list">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={() => {
                setOpen(false);
                a.onSelect();
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
