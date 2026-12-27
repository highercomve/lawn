import { useCallback, useEffect, useState } from "react";

const ERROR_TOAST_MS = 5_000;

/** A message about a failed action, in the corner of a dashboard page. */
export function useErrorToast() {
  // An object, so the same message twice in a row starts the time over.
  const [toast, setToast] = useState<{ message: string } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), ERROR_TOAST_MS);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const showError = useCallback(
    (message: string | null) => setToast(message ? { message } : null),
    [],
  );

  const errorToast = toast ? (
    <div className="fixed top-16 right-4 z-50 max-w-[calc(100vw-2rem)]" role="alert">
      <button
        type="button"
        onClick={() => setToast(null)}
        className="border-2 border-[#dc2626] bg-[#fef2f2] px-3 py-2 text-left text-sm font-bold text-[#dc2626] shadow-[4px_4px_0px_0px_var(--shadow-color)]"
      >
        {toast.message}
      </button>
    </div>
  ) : null;

  return { showError, errorToast };
}
