import { readFileSync } from 'node:fs';

// Source of truth: ../tokens.json (DESIGN.md, Apple dark theme).
const tokens = JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url), 'utf8'));
const values = (group) => Object.fromEntries(Object.entries(group).map(([k, v]) => [k, v.$value]));
const c = values(tokens.color);
const r = values(tokens.radius);

// Remap palette so every existing class picks up the new look without touching component logic.
// Unlabelled steps are interpolations between tokens.
const appleGray = {
  50: c.silk,
  100: '#e8e8ed',
  200: '#d2d2d7',
  300: c.platinum,
  400: c['ash-gray'],
  500: '#6e6e73',
  600: '#515154',
  700: c.graphite,
  800: c.smoke,
  900: c.charcoal,
  950: c['true-black'],
};

// Single rationed accent: Apple Blue (#0071e3) for actions, Link Blue (#2997ff) for text.
const appleBlue = {
  50: '#f0f7ff',
  100: '#dcebfe',
  200: '#b9d8fd',
  300: '#7cc0ff',
  400: c['link-blue'],
  500: '#0077ed',
  600: c['apple-blue'],
  700: c['deep-link'],
  800: '#00519f',
  900: '#003f7f',
  950: '#002a57',
};

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        neutral: appleGray,
        indigo: appleBlue,
        violet: appleBlue,
        // Named tokens, e.g. bg-charcoal, text-link-blue, bg-surface-elevated-surface
        ...c,
        surface: values(tokens.surface),
      },
      fontFamily: {
        sans: [
          '"SF Pro Text"',
          '"SF Pro Display"',
          '-apple-system',
          'BlinkMacSystemFont',
          'Inter',
          'system-ui',
          '"Segoe UI"',
          'sans-serif',
        ],
      },
      // System maxes at weight 600.
      fontWeight: {
        bold: '600',
        extrabold: '600',
        black: '600',
      },
      // Only curves: links 10px, cards 28px, pills 9999px.
      borderRadius: {
        DEFAULT: r.lg,
        md: r.lg,
        lg: r.lg,
        xl: '14px',
        '2xl': r['2xl'],
        '3xl': r['3xl'],
      },
      // No shadow-based elevation; depth comes from tone + radius.
      boxShadow: {
        sm: 'none',
        DEFAULT: 'none',
        md: 'none',
        lg: 'none',
        xl: 'none',
        '2xl': 'none',
      },
      backgroundImage: {
        spectrum:
          'linear-gradient(108deg, rgb(0,144,247), rgb(186,98,252) 33%, rgb(242,65,107) 66%, rgb(245,86,0))',
      },
    },
  },
  plugins: [],
};
