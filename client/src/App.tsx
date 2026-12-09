import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import type { User } from '@supabase/supabase-js';
import { Navbar } from './components/Navbar';
import { AuthModal } from './components/AuthModal';
import { Home } from './pages/Home';
import { Watch } from './pages/Watch';
import { Vocab } from './pages/Vocab';
import { Review } from './pages/Review';
import { api } from './lib/api';
import { supabase } from './lib/supabase';

export function App() {
  const [vocabCount, setVocabCount] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);
  const [user, setUser] = useState<User | null>(null);
  const [authOpen, setAuthOpen] = useState(false);

  const refreshVocabCount = useCallback(() => {
    api
      .getVocab()
      .then((res) => setVocabCount(res.items.length))
      .catch(() => {});
    api
      .getReviewQueue()
      .then((res) => setReviewCount(res.readyCount))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!supabase) {
      refreshVocabCount();
      return;
    }

    supabase.auth.getSession().then(({ data }) => {
      setUser(data.session?.user ?? null);
      refreshVocabCount();
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      refreshVocabCount();
    });

    return () => {
      sub.subscription.unsubscribe();
    };
  }, [refreshVocabCount]);

  return (
    <BrowserRouter>
      <div className="min-h-screen flex flex-col">
        <Navbar
          vocabCount={vocabCount}
          reviewCount={reviewCount}
          user={user}
          onOpenAuth={() => setAuthOpen(true)}
        />
        <div className="flex-1">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/watch/:id" element={<Watch onVocabChanged={refreshVocabCount} />} />
            <Route path="/vocab" element={<Vocab onVocabChanged={refreshVocabCount} />} />
            <Route path="/review" element={<Review onVocabChanged={refreshVocabCount} />} />
          </Routes>
        </div>
        <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} />
      </div>
    </BrowserRouter>
  );
}
