import type { Dispatch, SetStateAction } from 'react';
import { useToast } from '@/components/ui/Toast';

/** Stars or unstars an IPO at once, and puts the star back with a message when the server did not save it. */
export function useWatchlistToggle(watchlist: string[], setWatchlist: Dispatch<SetStateAction<string[]>>) {
  const toast = useToast();
  return async (symbol: string) => {
    const action = watchlist.includes(symbol) ? 'remove' : 'add';
    const apply = (change: 'add' | 'remove') =>
      setWatchlist((prev) => (change === 'add' ? [...prev.filter((s) => s !== symbol), symbol] : prev.filter((s) => s !== symbol)));
    apply(action);
    try {
      const res = await fetch('/api/market/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, action }),
      });
      if (res.ok) return;
      apply(action === 'add' ? 'remove' : 'add');
      if (res.status === 401) toast.warning('Sign in to keep a watchlist.');
      else toast.error('Could not update your watchlist. Try again.');
    } catch {
      apply(action === 'add' ? 'remove' : 'add');
      toast.error('Could not reach the server. Please try again.');
    }
  };
}
