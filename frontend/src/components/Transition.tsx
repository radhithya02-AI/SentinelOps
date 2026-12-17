import { motion, useReducedMotion } from "framer-motion";
import { useState, type ReactNode } from "react";

/** A change of view: a cover slides down off the page, led by a cobalt scan bar and the threshold line. */
export function Transition({ view, children }: { view: string; children: ReactNode }) {
  const still = useReducedMotion();
  const [first] = useState(view);
  const [moved, setMoved] = useState(false);
  if (!moved && view !== first) setMoved(true);
  return (
    <>
      {children}
      {moved && !still && (
        <motion.div key={`cover-${view}`} aria-hidden="true" className="pointer-events-none fixed inset-0 z-10 bg-canvas lg:left-64"
          initial={{ y: "0%" }} animate={{ y: "100%" }} transition={{ duration: 0.45, ease: [0.65, 0, 0.35, 1] }}>
          <div className="h-1.5 bg-live" />
          <div className="threshold-rule mt-1.5" />
        </motion.div>
      )}
    </>
  );
}
