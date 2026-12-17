// Styles first: base.css must come before the feature CSS that the routes import, so features can override it.
// base.css pulls in @rop/tokens (the font faces, bundled locally for the 'self'-only CSP, then the tokens).
import './styles/base.css';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import { RouterProvider, createBrowserHistory, createHashHistory, createRouter } from '@tanstack/react-router';
import { AuthProvider, useAuth } from './lib/auth';
import { LocaleProvider } from './lib/i18n';
import {
  MUTATION_RETRY,
  PERSISTED_PREFIXES,
  PERSIST_MAX_AGE_MS,
  STALE_TIME_MS,
  queryRetry,
  shouldPersistQuery,
} from './lib/queryPolicy';
import { reportRequestError, reportRequestOk, watchBrowserConnection } from './lib/connection';
import { ToastProvider } from './components';
import { routeTree } from './routes';

watchBrowserConnection(window);

// Every read's outcome feeds the offline banner: a transport failure means the server can't be reached.
const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: reportRequestError, onSuccess: reportRequestOk }),
  mutationCache: new MutationCache({ onError: reportRequestError, onSuccess: reportRequestOk }),
  defaultOptions: {
    queries: { staleTime: STALE_TIME_MS, retry: queryRetry },
    mutations: { retry: MUTATION_RETRY },
  },
});

for (const prefix of PERSISTED_PREFIXES) queryClient.setQueryDefaults(prefix, { gcTime: PERSIST_MAX_AGE_MS });

const persister = createSyncStoragePersister({ storage: window.localStorage, key: 'rop.query-cache' });

// The desktop app loads from file://, where only hash history works.
const router = createRouter({
  routeTree,
  history: window.rop ? createHashHistory() : createBrowserHistory(),
  context: { auth: { status: 'loading', role: null } },
});

function App() {
  const { status, staff } = useAuth();
  const role = staff?.role ?? null;
  // Re-run the root guard whenever the signed-in state changes.
  useEffect(() => {
    void router.invalidate();
  }, [status, role]);
  return <RouterProvider router={router} context={{ auth: { status, role } }} />;
}

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('#root missing');

createRoot(rootEl).render(
  <StrictMode>
    <PersistQueryClientProvider client={queryClient} persistOptions={{ persister, maxAge: PERSIST_MAX_AGE_MS, dehydrateOptions: { shouldDehydrateQuery: shouldPersistQuery } }}>
      <LocaleProvider>
        <ToastProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ToastProvider>
      </LocaleProvider>
    </PersistQueryClientProvider>
  </StrictMode>,
);
