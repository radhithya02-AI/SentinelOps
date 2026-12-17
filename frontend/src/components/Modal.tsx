import { useEffect, useRef, type ReactNode } from "react";

/** A native modal dialog, open while mounted. Without `onClose`, Escape cannot dismiss it. */
export function Modal({ label, onClose, className = "", children }: {
  label: string;
  onClose?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal?.();
    return () => dialog?.close?.();
  }, []);

  return (
    <dialog ref={ref} aria-label={label} className={`sheet panel ${className}`}
      onCancel={(e) => {
        e.preventDefault();
        close.current?.();
      }}
      // Browsers may close a dialog on a second Escape even when cancel was prevented.
      onClose={() => {
        if (!close.current) ref.current?.showModal?.();
      }}>
      {children}
    </dialog>
  );
}
