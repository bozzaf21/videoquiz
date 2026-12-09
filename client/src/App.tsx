import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { Home } from './pages/Home';
import { Watch } from './pages/Watch';
import { Vocab } from './pages/Vocab';
import { Review } from './pages/Review';
import { api } from './lib/api';

export function App() {
  const [vocabCount, setVocabCount] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);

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
    refreshVocabCount();
  }, [refreshVocabCount]);

  return (
    <BrowserRouter>
      <div className="min-h-screen flex flex-col">
        <Navbar vocabCount={vocabCount} reviewCount={reviewCount} />
        <div className="flex-1">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/watch/:id" element={<Watch onVocabChanged={refreshVocabCount} />} />
            <Route path="/vocab" element={<Vocab onVocabChanged={refreshVocabCount} />} />
            <Route path="/review" element={<Review onVocabChanged={refreshVocabCount} />} />
          </Routes>
        </div>
      </div>
    </BrowserRouter>
  );
}
