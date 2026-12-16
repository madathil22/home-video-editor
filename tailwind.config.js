/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#07080d",
        panel: "#0d1018",
        panelAlt: "#141926",
        edge: "#1f273b",
        accent: "#22d3ee",
        accentAlt: "#a855f7",
      },
      boxShadow: {
        "neon-cyan": "0 0 20px -4px rgba(34, 211, 238, 0.55)",
        "neon-violet": "0 0 22px -4px rgba(168, 85, 247, 0.55)",
        "neon-rose": "0 0 12px rgba(244, 63, 94, 0.85)",
        "neon-emerald": "0 0 16px -4px rgba(52, 211, 153, 0.5)",
      },
      keyframes: {
        shimmer: {
          "0%": { transform: "translateX(-100%)" },
          "100%": { transform: "translateX(200%)" },
        },
        fadeInUp: {
          "0%": { opacity: "0", transform: "translateY(8px) scale(0.98)" },
          "100%": { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        glowPulse: {
          "0%, 100%": { opacity: "0.65" },
          "50%": { opacity: "1" },
        },
      },
      animation: {
        shimmer: "shimmer 2.2s linear infinite",
        "fade-in-up": "fadeInUp 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
        "glow-pulse": "glowPulse 2.4s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
