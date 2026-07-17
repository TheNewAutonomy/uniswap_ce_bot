/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#0a0e14',
        panel: '#0f1620',
        panel2: '#131c28',
        border: '#1e2a38',
        accent: '#22d3ee',
        good: '#34d399',
        warn: '#fbbf24',
        bad: '#f87171',
        muted: '#64748b',
      },
      fontFamily: {
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [],
};
