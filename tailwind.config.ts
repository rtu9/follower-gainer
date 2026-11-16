import type { Config } from "tailwindcss";
import daisyui from "daisyui";
export default {
  content: ["./src/app/**/*.{ts,tsx}"],
  theme: { extend: { fontFamily: { sans: ["Inter", "ui-sans-serif", "system-ui"] } } },
  plugins: [daisyui],
  daisyui: { themes: ["business", "light"], darkTheme: "business" }
} satisfies Config;
