/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class"],
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#eef8ff",
          100: "#d9efff",
          500: "#2f8fcb",
          600: "#1f6ea6",
          700: "#1a5a86",
        },
        ink: "#132033",
        surface: "#f6f9fc",
      },
      boxShadow: {
        panel: "0 1px 2px rgba(15,23,42,.04), 0 10px 30px rgba(15,23,42,.04)",
      },
      fontFamily: {
        // Use locally available system fonts; avoid Next.js Google Font downloads at build time.
        sans: ["Arial", "Helvetica", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
