// Clerk styling for the sign-in and sign-up pages. Colours come from the app's
// theme tokens (app/app.css) so the forms follow light and dark mode like the
// rest of the app, instead of hard-coding the light palette.
export const authAppearance = {
  variables: {
    colorPrimary: "var(--accent)",
    colorBackground: "var(--background)",
    colorInput: "var(--background)",
    colorInputForeground: "var(--foreground)",
    colorForeground: "var(--foreground)",
    colorMutedForeground: "var(--foreground-muted)",
    colorPrimaryForeground: "var(--foreground-inverse)",
    colorBorder: "var(--border)",
    colorNeutral: "var(--foreground)",
    colorDanger: "var(--destructive)",
    borderRadius: "0rem",
    fontFamily: '"Geist Mono Variable", ui-monospace, monospace',
  },
  elements: {
    rootBox: "w-full",
    cardBox:
      "w-full rounded-none border-2 border-[var(--border)]! shadow-[8px_8px_0px_0px_var(--shadow-color)]",
    card: "rounded-none bg-[var(--background)] shadow-none",
    headerTitle: "text-[var(--foreground)] font-black uppercase tracking-tighter text-2xl",
    headerSubtitle: "text-[var(--foreground-muted)]",
    socialButtonsBlockButton:
      "rounded-none border-2 border-[var(--border)]! bg-transparent text-[var(--foreground)] shadow-none transition-colors hover:bg-[var(--surface-alt)]",
    socialButtonsBlockButtonText: "font-bold uppercase",
    dividerLine: "bg-[var(--border-subtle)]",
    dividerText: "text-[var(--foreground-muted)] font-bold",
    formFieldLabel: "text-[var(--foreground)] font-bold uppercase",
    formFieldHintText: "text-[var(--foreground-muted)]",
    formFieldInput:
      "rounded-none border-2 border-[var(--border)]! bg-[var(--background)] text-[var(--foreground)] shadow-none placeholder:text-[var(--foreground-subtle)] focus:border-[var(--accent)] focus:ring-0 focus:shadow-[4px_4px_0px_0px_var(--shadow-accent)]",
    formFieldInputShowPasswordButton:
      "text-[var(--foreground-muted)] hover:text-[var(--foreground)]",
    formButtonPrimary:
      "rounded-none border-2 border-[var(--border)]! bg-[var(--foreground)] text-[var(--background)] font-bold uppercase text-sm shadow-none transition-colors hover:bg-[var(--accent)]",
    footer: "rounded-none bg-[var(--surface-alt)] border-t-2 border-[var(--border)]",
    footerActionText: "text-[var(--foreground-muted)]",
    footerActionLink: "text-[var(--accent)] font-bold underline hover:text-[var(--accent-hover)]",
    identityPreviewText: "text-[var(--foreground)]",
    identityPreviewEditButton: "text-[var(--accent)]",
    otpCodeFieldInput: "rounded-none border-2 border-[var(--border)]! text-[var(--foreground)]",
    alertText: "text-[var(--foreground)]",
  },
} as const;
