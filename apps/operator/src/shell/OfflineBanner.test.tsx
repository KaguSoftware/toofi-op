import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../components';
import { reportConnection, reportRequestError, reportRequestOk } from '../lib/connection';
import { LocaleProvider } from '../lib/i18n';
import { QK } from '../lib/queryKeys';
import { OfflineBanner } from './OfflineBanner';

function setup(qc = new QueryClient()) {
  render(
    <QueryClientProvider client={qc}>
      <LocaleProvider>
        <ToastProvider>
          <OfflineBanner />
        </ToastProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return qc;
}

afterEach(() => {
  cleanup();
  act(() => {
    reportConnection({ type: 'browser', online: true });
    reportRequestOk();
  });
});

describe('OfflineBanner', () => {
  it('shows nothing while the server answers', () => {
    setup();
    expect(screen.queryByText('No internet connection.')).toBeNull();
  });

  it('appears when a read fails for lack of a connection, and dates the saved floor', () => {
    const qc = new QueryClient();
    qc.setQueryData(QK.floorStatus(), [], { updatedAt: Date.now() });
    setup(qc);
    act(() => reportRequestError(new TypeError('Failed to fetch')));
    expect(screen.getByText('No internet connection.')).toBeTruthy();
    expect(screen.getByText(/You are seeing the floor and menu as last loaded at/)).toBeTruthy();
  });

  it('appears when the browser loses its network, even with nothing saved', () => {
    setup();
    act(() => reportConnection({ type: 'browser', online: false }));
    expect(screen.getByText(/Orders and payments can’t be sent until the connection is back/)).toBeTruthy();
    expect(screen.queryByText(/as last loaded/)).toBeNull();
  });

  it('ignores a refusal from the server, which says nothing about the connection', () => {
    setup();
    act(() => reportRequestError({ message: 'TAB_NOT_OPEN', code: 'P0001' }));
    expect(screen.queryByText('No internet connection.')).toBeNull();
  });

  it('leaves and says so once a read gets through again', () => {
    setup();
    act(() => reportRequestError(new TypeError('Failed to fetch')));
    act(() => reportRequestOk());
    expect(screen.queryByText('No internet connection.')).toBeNull();
    expect(screen.getByText('The connection is back.')).toBeTruthy();
  });
});
