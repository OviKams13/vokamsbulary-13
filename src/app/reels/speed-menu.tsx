"use client";

import { useEffect, useRef } from "react";

import { REEL_SPEEDS, type ReelSpeed } from "@/lib/reels/data";

/**
 * The speed button of the player and its dropdown menu (16.1, speed menu). The
 * player owns `open`: the reel pauses while the menu is shown, and a layer
 * under the menu takes the taps outside it.
 *
 * Keys, while open: ↑/↓ (Home, End) move between the speeds, Enter or Space
 * selects, Escape or Tab closes. No key reaches the player's own shortcuts.
 */
export function SpeedMenu({
  speed,
  open,
  onOpenChange,
  onSelect,
}: {
  speed: ReelSpeed;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (speed: ReelSpeed) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** Opened with the keyboard: closing gives the focus back to the button. */
  const fromKeyboard = useRef(false);

  useEffect(() => {
    if (!open) return;
    const items = () => [...(menu.current?.querySelectorAll("button") ?? [])];
    menu.current?.querySelector<HTMLButtonElement>("[aria-checked='true']")?.focus();

    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // Capture phase: the player's shortcuts never see a key while the menu is open.
      event.stopPropagation();
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") event.preventDefault();
        // Tab goes on from the button; a menu opened by a tap or a click leaves no focus.
        if (fromKeyboard.current || event.key === "Tab") button.current?.focus();
        else (document.activeElement as HTMLElement | null)?.blur();
        onOpenChange(false);
        return;
      }
      const list = items();
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      const targets: Record<string, number> = {
        ArrowDown: at + 1,
        ArrowUp: at < 0 ? -1 : at - 1,
        Home: 0,
        End: -1,
      };
      const target = targets[event.key];
      if (target === undefined) return;
      event.preventDefault();
      list.at(target % list.length)?.focus();
    }

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onOpenChange]);

  return (
    <div className={`pointer-events-auto relative ${open ? "z-50" : ""}`} data-reel-control="">
      <button
        ref={button}
        type="button"
        data-reel-speed=""
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Speed ${speed}×, change`}
        onClick={(event) => {
          // A click made by Enter or Space has no click count.
          fromKeyboard.current = event.detail === 0;
          // A tap or a click leaves no focus on it: Space keeps pausing the reel.
          if (event.detail > 0) event.currentTarget.blur();
          onOpenChange(!open);
        }}
        className="h-8 min-w-12 rounded-full border border-line-strong bg-surface-2/90 px-2.5 text-xs font-bold text-fg tabular-nums"
      >
        {speed}×
      </button>

      {open ? (
        <div
          ref={menu}
          role="menu"
          aria-label="Speed"
          className="absolute top-full right-0 mt-2 w-28 rounded-2xl border border-line-strong bg-surface-2 p-1.5 shadow-[0_16px_40px_rgb(0_0_0/0.55)]"
        >
          {REEL_SPEEDS.map((value) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              aria-checked={value === speed}
              tabIndex={-1}
              onClick={(event) => {
                if (event.detail === 0) button.current?.focus();
                else event.currentTarget.blur();
                onSelect(value);
                onOpenChange(false);
              }}
              className="flex h-10 w-full items-center justify-between rounded-xl px-3 text-sm font-bold text-fg tabular-nums hover:bg-surface-3 focus-visible:bg-surface-3 aria-checked:text-gold"
            >
              {value}×{value === speed ? <span aria-hidden="true">✓</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
