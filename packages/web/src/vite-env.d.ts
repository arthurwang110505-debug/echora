/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SPOTIFY_CLIENT_ID?: string;
  readonly VITE_YOUTUBE_API_KEY?: string;
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_GIT_COMMIT_SHA?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// lucide's own name -> loader map, imported by utils/lucideIconResolver.ts. The package ships it
// without a declaration file.
declare module 'lucide-react/dist/esm/dynamicIconImports.mjs' {
  const dynamicIconImports: Record<string, () => Promise<unknown>>;
  export default dynamicIconImports;
}
