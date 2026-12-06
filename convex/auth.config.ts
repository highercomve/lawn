// The website signs in with Clerk. The desktop app gets short-lived ES256
// tokens from Cutroom itself (desktopHttp.ts), verified against the key it
// publishes at /http/desktop/jwks.json.
const desktopOrigin = process.env.DESKTOP_APP_ORIGIN?.replace(/\/$/, "");

export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN,
      applicationID: "convex",
    },
    ...(desktopOrigin
      ? [
          {
            type: "customJwt" as const,
            issuer: `${desktopOrigin}/http/desktop`,
            jwks: `${desktopOrigin}/http/desktop/jwks.json`,
            algorithm: "ES256" as const,
            applicationID: "cutroom-desktop",
          },
        ]
      : []),
  ],
};
