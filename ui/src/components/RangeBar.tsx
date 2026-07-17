import { fmtPrice } from '../lib/format';

interface Props {
  priceLower: number;
  priceUpper: number;
  currentPrice: number;
  inRange: boolean;
  /** Optional proposed range to overlay (for proposal cards). */
  proposedLower?: number;
  proposedUpper?: number;
}

export default function RangeBar({
  priceLower,
  priceUpper,
  currentPrice,
  inRange,
  proposedLower,
  proposedUpper,
}: Props) {
  // Build a display window that comfortably contains all prices.
  const all = [priceLower, priceUpper, currentPrice];
  if (proposedLower) all.push(proposedLower);
  if (proposedUpper) all.push(proposedUpper);
  const min = Math.min(...all);
  const max = Math.max(...all);
  const pad = (max - min) * 0.12 || max * 0.05;
  const lo = min - pad;
  const hi = max + pad;
  const pct = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;

  return (
    <div className="w-full">
      <div className="relative h-9 rounded-md bg-panel2 border border-border overflow-hidden">
        {/* Active range band */}
        <div
          className={`absolute top-0 bottom-0 ${inRange ? 'bg-good/15' : 'bg-bad/15'}`}
          style={{ left: pct(priceLower), right: `calc(100% - ${pct(priceUpper)})` }}
        />
        {/* Range edges */}
        <div className="absolute top-0 bottom-0 w-px bg-good/50" style={{ left: pct(priceLower) }} />
        <div className="absolute top-0 bottom-0 w-px bg-good/50" style={{ left: pct(priceUpper) }} />

        {/* Proposed range band */}
        {proposedLower && proposedUpper && (
          <>
            <div
              className="absolute top-0 bottom-0 bg-accent/10 border-x border-dashed border-accent/50"
              style={{ left: pct(proposedLower), right: `calc(100% - ${pct(proposedUpper)})` }}
            />
          </>
        )}

        {/* Current price marker */}
        <div
          className="absolute top-0 bottom-0 w-0.5 bg-accent shadow-[0_0_8px_rgba(34,211,238,0.8)]"
          style={{ left: pct(currentPrice) }}
        />
        <div
          className="absolute -top-0.5 -translate-x-1/2 text-[10px] text-accent font-semibold"
          style={{ left: pct(currentPrice) }}
        >
          ▼
        </div>
      </div>
      <div className="flex justify-between mt-1 text-[10px] text-muted">
        <span>{fmtPrice(priceLower)}</span>
        <span className={inRange ? 'text-accent' : 'text-bad'}>{fmtPrice(currentPrice)}</span>
        <span>{fmtPrice(priceUpper)}</span>
      </div>
    </div>
  );
}
