/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        display: ['Outfit', '"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
      },
      colors: {
        'vet-navy': '#0F172A',
        'vet-turquoise': '#0D9488',
        'vet-amber': '#F59E0B',
        'vet-red': '#EF4444',
        navy: {
          50: '#f2f6fa', 100: '#e1eaf3', 200: '#c3d4e6', 300: '#94b2d0', 400: '#5f88b3',
          500: '#3e6895', 600: '#2f527a', 700: '#264263', 800: '#1b3049', 900: '#12233a', 950: '#0b1727',
        },
        // Fixed values unless a design sets --teal-*; only the design trial does (src/shared/design).
        teal: {
          50: 'rgb(var(--teal-50, 239 252 250) / <alpha-value>)',
          100: 'rgb(var(--teal-100, 200 245 239) / <alpha-value>)',
          200: 'rgb(var(--teal-200, 147 234 223) / <alpha-value>)',
          300: 'rgb(var(--teal-300, 87 215 202) / <alpha-value>)',
          400: 'rgb(var(--teal-400, 41 188 176) / <alpha-value>)',
          500: 'rgb(var(--teal-500, 18 160 150) / <alpha-value>)',
          600: 'rgb(var(--teal-600, 11 128 122) / <alpha-value>)',
          700: 'rgb(var(--teal-700, 13 102 99) / <alpha-value>)',
          800: 'rgb(var(--teal-800, 15 81 80) / <alpha-value>)',
          900: 'rgb(var(--teal-900, 17 68 67) / <alpha-value>)',
        },
        surface: {
          DEFAULT: 'var(--vm-surface)',
          elevated: 'var(--vm-surface-elevated)',
        },
        accent: {
          DEFAULT: 'var(--vm-accent)',
          soft: 'var(--vm-accent-soft)',
          hover: 'var(--vm-accent-hover)',
        },
        danger: 'var(--vm-danger)',
        success: 'var(--vm-success)',
        warning: 'var(--vm-warning)',
        info: 'var(--vm-info)',
      },
      boxShadow: {
        soft: 'var(--vm-shadow)',
      },
      borderRadius: {
        vm: 'var(--vm-radius)',
      },
      keyframes: {
        'slide-in': { from: { transform: 'translateX(100%)' }, to: { transform: 'translateX(0)' } },
        'fade-up': { from: { opacity: '0', transform: 'translateY(6px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        'pay-pop': {
          '0%': { transform: 'scale(0.4)', opacity: '0' },
          '55%': { transform: 'scale(1.12)', opacity: '1' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        'pay-ring': {
          '0%': { transform: 'scale(0.7)', opacity: '0.55' },
          '100%': { transform: 'scale(1.55)', opacity: '0' },
        },
        'pay-check': {
          '0%': { strokeDashoffset: '72' },
          '100%': { strokeDashoffset: '0' },
        },
      },
      animation: {
        'slide-in': 'slide-in .25s ease-out',
        'fade-up': 'fade-up .3s ease-out both',
        'pay-pop': 'pay-pop .55s cubic-bezier(0.22, 1, 0.36, 1) both',
        'pay-ring': 'pay-ring 1.1s ease-out .1s both',
        'pay-check': 'pay-check .5s ease-out .25s both',
      },
    },
  },
  plugins: [],
}
