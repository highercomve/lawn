import { useState } from "react";

/**
 * For a dialog opened without a Radix trigger: gives the focus back to what opened
 * it or, when that is gone, to the first of these elements still on the page.
 * Goes in `onCloseAutoFocus`.
 */
export function useReturnFocus(...otherwise: string[]) {
  const [opener] = useState(() => document.activeElement);
  return (event: Event) => {
    event.preventDefault();
    const target = [opener, ...otherwise.map((id) => document.getElementById(id))].find(
      (element) => element instanceof HTMLElement && element.isConnected,
    );
    if (!(target instanceof HTMLElement)) return;
    if (target !== opener) target.tabIndex = -1;
    target.focus();
  };
}
