import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/manrope";
import "@fontsource-variable/newsreader";
import "./style.css";
import App from "./App";
import { registerServiceWorker } from "./push";
import { NATIVE_APP } from "./endpoint";
// Offline app shell + push display. Not in dev, where it would cache Vite's dev modules.
// The iPhone app has no service workers (its files are already on the device).
if (import.meta.env.PROD && !NATIVE_APP) void registerServiceWorker();
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
