import { motion } from "framer-motion";

const TICKS = 28;
const COLORS = ["bg-live", "bg-warn", "bg-ink"];
const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * A burst from the middle of the screen when a new incident is injected: two rings that expand and
 * thin out, and ticks like those on a chart axis flung outward. Decoration only; the caller skips
 * it for people who ask for less motion.
 */
export function Blast({ onDone }: { onDone: () => void }) {
  return (
    <div data-blast aria-hidden="true" className="pointer-events-none fixed inset-0 z-40 grid place-items-center overflow-hidden">
      <motion.span className="absolute size-24 rounded-full border-2 border-live" initial={{ scale: 0.2, opacity: 1 }}
        animate={{ scale: 8, opacity: 0 }} transition={{ duration: 0.9, ease: EASE }} onAnimationComplete={onDone} />
      <motion.span className="absolute size-24 rounded-full border border-warn" initial={{ scale: 0.1, opacity: 1 }}
        animate={{ scale: 5, opacity: 0 }} transition={{ duration: 0.7, delay: 0.08, ease: EASE }} />
      {Array.from({ length: TICKS }, (_, i) => {
        const angle = (i / TICKS) * 2 * Math.PI + (i % 3) * 0.06;
        const reach = 160 + ((i * 53) % 140);
        return (
          <motion.span key={i} className={`absolute h-1.5 w-5 rounded-full ${COLORS[i % COLORS.length]}`}
            style={{ rotate: (angle * 180) / Math.PI }} initial={{ x: 0, y: 0, opacity: 1, scaleX: 0.3 }}
            animate={{ x: Math.cos(angle) * reach, y: Math.sin(angle) * reach, opacity: 0, scaleX: 1.2 }}
            transition={{ duration: 0.8, ease: EASE }} />
        );
      })}
    </div>
  );
}
