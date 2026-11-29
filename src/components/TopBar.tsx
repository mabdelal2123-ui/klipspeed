import { Download, Loader2 } from "lucide-react";
import type { RenderProgressState } from "../types.ts";

interface TopBarProps {
  onExport: () => void;
  isBusy: boolean;
  isRendering: boolean;
  renderProgress: RenderProgressState | null;
  canExport: boolean;
}

export function TopBar({
  onExport,
  isBusy,
  isRendering,
  renderProgress,
  canExport,
}: TopBarProps) {
  return (
    <header className="h-14 border-b border-white/[0.08] bg-[#0E1117] px-6 flex items-center justify-between gap-8 shrink-0">
      <a
        href="#studio"
        onClick={(e) => e.preventDefault()}
        className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
      >
        KLIPSPEED Studio
      </a>

      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onExport}
          disabled={!canExport || isBusy || isRendering}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer font-mono tabular-nums"
        >
          {isRendering ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>
                {renderProgress
                  ? `${renderProgress.progressPct}% · ${renderProgress.etaSec}s left`
                  : "Rendering..."}
              </span>
            </>
          ) : isBusy ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span className="font-sans">Processing...</span>
            </>
          ) : (
            <>
              <Download className="w-3.5 h-3.5" />
              <span className="font-sans">Auto-Process &amp; Export</span>
            </>
          )}
        </button>
      </div>
    </header>
  );
}
