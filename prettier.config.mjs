/** @type {import("prettier").Config} */
const config = {
  printWidth: 100,
  plugins: ["prettier-plugin-tailwindcss"],
  // Tailwind v4: the plugin reads the theme from the CSS entry point to sort classes.
  tailwindStylesheet: "./src/app/globals.css",
};

export default config;
