import { Suspense } from "react";

import AppFrame from "@/components/AppFrame";
import { AuthProvider } from "@/components/AuthContext";
import { RepoProvider } from "@/components/RepoContext";
import { THEME_INIT_SCRIPT, ThemeProvider } from "@/components/theme";

import "./globals.css";

export const metadata = {
  title: "RepoSense AI",
  description: "Ask questions about any GitHub repository, answered from code.",
};

export default function RootLayout({ children }) {
  return (
    // suppressHydrationWarning: the inline script below sets data-theme before
    // React hydrates, so this attribute legitimately differs from the server
    // markup. Scoped to <html> only, so real mismatches elsewhere still warn.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Runs before first paint to avoid a white flash for dark-mode users. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <ThemeProvider>
          {/* RepoProvider reads useSearchParams, which needs a Suspense
              boundary in the App Router. */}
          <Suspense fallback={null}>
            {/* AuthProvider is outermost of the two: RepoProvider only loads
                a repository list once there is an account to load it for. */}
            <AuthProvider>
              <RepoProvider>
                <AppFrame>{children}</AppFrame>
              </RepoProvider>
            </AuthProvider>
          </Suspense>
        </ThemeProvider>
      </body>
    </html>
  );
}
